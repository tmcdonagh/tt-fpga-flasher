import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApiError } from '../../shared/types.ts';
import { Turns } from './turns.ts';

export class FlasherError extends Error {
  constructor(readonly code: ApiError['code'], message: string, readonly retryAt?: string) {
    super(message);
  }
}

const API = 'https://api.github.com';
const TIMEOUT_MS = 15_000;
const MAX_REPLIES = 3000;
const NOT_FOUND_MS = 60_000;
/** Questions about a workflow name a commit, so pushing a new commit asks afresh anyway. */
const NO_WORKFLOW_MS = 10 * 60_000;
const MAX_REPLY_BYTES = 5 * 1024 * 1024;
const MAX_REPLY_CHARS = 20_000_000;

/** GitHub answers us 5000 times an hour; unchanged replies are free. One visitor gets a part of that. */
const QUESTIONS_PER_HOUR = 1500;

/** One visitor's share of GitHub: so many questions an hour, and so many places in the line. */
export class Share {
  spent = 0;
  /** Half of all places, so others always get through. */
  readonly turns = new Turns(5, 200);
  constructor(readonly until: number) {}
}

/** Whose share the current work comes out of. Our own chores have none. */
export const spending = new AsyncLocalStorage<Share>();

/** Reads a body, giving up as soon as it passes the limit. */
async function readLimited(res: Response, maxBytes: number): Promise<Uint8Array> {
  const tooBig = () => new FlasherError('bad_bundle', 'The FPGA file from GitHub is larger than expected.');
  if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
    await res.body?.cancel();
    throw tooBig();
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > maxBytes) throw tooBig();
    parts.push(part);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

export class GitHub {
  private readonly token: string;
  private readonly fetch: typeof fetch;
  /** Past replies. GitHub's "not modified" answers don't count against the hourly limit. */
  private readonly replies = new Map<string, { etag: string; text: string }>();
  private replyChars = 0;
  private readonly turns = new Turns(10, 200);
  /** Paths that didn't exist a moment ago, and until when to believe that. */
  private readonly missing = new Map<string, number>();
  private readonly now: () => number;

  constructor(opts: { token: string; fetch?: typeof fetch; now?: () => number }) {
    this.token = opts.token;
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  /**
   * Reads an API path and keeps what `pick` takes out of the reply, which is
   * far larger. Throws `not_found`, `github_busy`, `github_down` or `slow_down`.
   */
  async json<T>(path: string, pick: (reply: T) => T): Promise<T> {
    return JSON.parse(await this.text(path, (text) => JSON.stringify(pick(JSON.parse(text) as T)))) as T;
  }

  /** The newest commit of a branch, without the list of changes GitHub would add. */
  async newestCommit(owner: string, repo: string, branch: string): Promise<string> {
    const sha = (await this.text(`/repos/${owner}/${repo}/commits/${encodeURIComponent(branch)}`, (text) => text, 'application/vnd.github.sha')).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw down();
    return sha;
  }

  private text(path: string, keep: (text: string) => string, accept?: string): Promise<string> {
    const share = spending.getStore();
    const ask = () => this.turns.take(() => this.read(path, keep, accept, share));
    return share ? share.turns.take(ask) : ask();
  }

  private async read(path: string, keep: (text: string) => string, accept: string | undefined, share: Share | undefined): Promise<string> {
    if ((this.missing.get(path) ?? 0) > this.now()) throw notFound();
    if (share && share.spent >= QUESTIONS_PER_HOUR) {
      throw new FlasherError('github_busy', 'Your connection has checked a lot of projects.', new Date(share.until).toISOString());
    }
    const known = this.replies.get(path);
    const res = await this.ask(path, { ...(accept && { accept }), ...(known && { 'if-none-match': known.etag }) });
    if (res.status === 304 && known) {
      this.remember(path, known);
      return known.text;
    }
    if (share) share.spent++;
    if (res.status === 404) {
      this.missing.delete(path);
      this.missing.set(path, this.now() + (path.includes('/actions/') ? NO_WORKFLOW_MS : NOT_FOUND_MS));
      if (this.missing.size > MAX_REPLIES) this.missing.delete(this.missing.keys().next().value!);
    }
    this.refuse(res);
    let text: string;
    try {
      text = keep(new TextDecoder().decode(await readLimited(res, MAX_REPLY_BYTES)));
    } catch {
      throw down();
    }
    const etag = res.headers.get('etag');
    if (etag) this.remember(path, { etag, text });
    return text;
  }

  /** Downloads an Action's output. The file lives on another host, which must not see the token. */
  async artifactZip(owner: string, repo: string, id: number, maxBytes: number): Promise<Uint8Array> {
    const res = await this.ask(`/repos/${owner}/${repo}/actions/artifacts/${id}/zip`, {}, 'manual');
    if (res.status === 410) throw new FlasherError('not_ready', 'GitHub has deleted this FPGA file. Run the FPGA Action again.');
    if (res.status !== 302) this.refuse(res);
    const location = res.headers.get('location');
    if (!location?.startsWith('https://')) throw down();
    const file = await this.send(location, {});
    if (!file.ok) throw down();
    try {
      return await readLimited(file, maxBytes);
    } catch (e) {
      throw e instanceof FlasherError ? e : down();
    }
  }

  private ask(path: string, headers: Record<string, string>, redirect: 'follow' | 'manual' = 'follow') {
    return this.send(API + path, {
      redirect,
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'tt-fpga-flasher',
        authorization: `Bearer ${this.token}`,
        ...headers,
      },
    });
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw down();
    }
  }

  private refuse(res: Response) {
    if (res.ok) return;
    if (res.status === 404 || res.status === 451) {
      throw notFound();
    }
    if (res.status === 409) throw new FlasherError('not_found', 'That repo is empty. Push your project to it first.');
    const wait = res.headers.get('retry-after');
    const spent = res.headers.get('x-ratelimit-remaining') === '0';
    if (res.status === 429 || (res.status === 403 && (spent || wait))) {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      const at = wait ? Date.now() + Number(wait) * 1000 : reset ? reset * 1000 : Date.now() + 60_000;
      throw new FlasherError('github_busy', 'We have asked GitHub too many questions for now.', new Date(at).toISOString());
    }
    console.error(`GitHub answered ${res.status}`);
    throw down();
  }

  private remember(path: string, reply: { etag: string; text: string }) {
    this.forget(path);
    this.replies.set(path, reply);
    this.replyChars += reply.text.length;
    for (const oldest of this.replies.keys()) {
      if (this.replies.size <= MAX_REPLIES && this.replyChars <= MAX_REPLY_CHARS) break;
      this.forget(oldest);
    }
  }

  private forget(path: string) {
    this.replyChars -= this.replies.get(path)?.text.length ?? 0;
    this.replies.delete(path);
  }
}

function notFound() {
  return new FlasherError('not_found', "GitHub can't find that repo. Check the link, and that the repo is public.");
}

function down() {
  return new FlasherError('github_down', "GitHub isn't answering properly right now. Try again in a minute.");
}
