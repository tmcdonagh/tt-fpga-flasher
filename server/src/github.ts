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
const MAX_REPLIES = 500;
const MAX_REPLY_BYTES = 5 * 1024 * 1024;
const MAX_REPLY_CHARS = 20_000_000;

/** Counts the questions that use up our hourly limit, for whoever caused them. */
export const spending = new AsyncLocalStorage<{ spent: number }>();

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

  constructor(opts: { token: string; fetch?: typeof fetch }) {
    this.token = opts.token;
    this.fetch = opts.fetch ?? fetch;
  }

  /** Reads an API path. Throws `not_found`, `github_busy`, `github_down` or `slow_down`. */
  async json<T>(path: string): Promise<T> {
    const text = await this.text(path);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw down();
    }
  }

  /** The newest commit of a branch, without the list of changes GitHub would add. */
  async newestCommit(owner: string, repo: string, branch: string): Promise<string> {
    const sha = (await this.text(`/repos/${owner}/${repo}/commits/${encodeURIComponent(branch)}`, 'application/vnd.github.sha')).trim();
    if (!/^[0-9a-f]{40}$/.test(sha)) throw down();
    return sha;
  }

  private text(path: string, accept?: string): Promise<string> {
    return this.turns.take(async () => {
      const known = this.replies.get(path);
      const res = await this.ask(path, { ...(accept && { accept }), ...(known && { 'if-none-match': known.etag }) });
      if (res.status === 304 && known) {
        this.remember(path, known);
        return known.text;
      }
      const spender = spending.getStore();
      if (spender) spender.spent++;
      this.refuse(res);
      let text: string;
      try {
        text = new TextDecoder().decode(await readLimited(res, MAX_REPLY_BYTES));
      } catch {
        throw down();
      }
      const etag = res.headers.get('etag');
      if (etag) this.remember(path, { etag, text });
      return text;
    });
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
      throw new FlasherError('not_found', "GitHub can't find that repo. Check the link, and that the repo is public.");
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

function down() {
  return new FlasherError('github_down', "GitHub isn't answering properly right now. Try again in a minute.");
}
