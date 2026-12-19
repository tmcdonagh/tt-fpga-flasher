import type { ApiError } from '../../shared/types.ts';

export class FlasherError extends Error {
  constructor(readonly code: ApiError['code'], message: string, readonly retryAt?: string) {
    super(message);
  }
}

const API = 'https://api.github.com';
const TIMEOUT_MS = 15_000;
const MAX_REPLIES = 500;
const MAX_REPLY_CHARS = 20_000_000;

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

  constructor(opts: { token: string; fetch?: typeof fetch }) {
    this.token = opts.token;
    this.fetch = opts.fetch ?? fetch;
  }

  /** Reads an API path. Throws `not_found`, `github_busy` or `github_down`. */
  async json<T>(path: string): Promise<T> {
    const known = this.replies.get(path);
    const res = await this.ask(path, known ? { 'if-none-match': known.etag } : {});
    if (res.status === 304 && known) {
      this.remember(path, known);
      return JSON.parse(known.text) as T;
    }
    this.refuse(res);
    try {
      const text = await res.text();
      const value = JSON.parse(text) as T;
      const etag = res.headers.get('etag');
      if (etag) this.remember(path, { etag, text });
      return value;
    } catch {
      throw down();
    }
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
