import { Hono, type Context } from 'hono';
import type { ApiError } from '../../shared/types.ts';
import type { BundleCache } from './cache.ts';
import { Flasher } from './flasher.ts';
import { FlasherError, spending, type GitHub } from './github.ts';
import { parseRepoRef } from './repoRef.ts';
import type { Wokwi } from './wokwi.ts';

export interface AppDeps {
  github: GitHub;
  cache: BundleCache;
  wokwi: Wokwi;
  /** "owner/repo" of designs to offer as a first try. */
  examples: string[];
  /** Set when a proxy of ours sits in front and adds the visitor's address. */
  trustProxy?: boolean;
  now?: () => number;
}

const HTTP_STATUS = {
  bad_link: 400, wokwi_link: 400, not_found: 404, not_ready: 409, bad_bundle: 422,
  slow_down: 429, github_down: 502, github_busy: 503,
} as const satisfies Record<ApiError['code'], number>;

/** Enough for a full classroom behind one internet connection. */
const REQUESTS_PER_MINUTE = 600;
/** GitHub answers us 5000 times an hour; unchanged replies are free. One visitor gets a part of that. */
const QUESTIONS_PER_HOUR = 1200;
const MAX_VISITORS = 10_000;

export function createApp({ github, cache, wokwi, examples, trustProxy = false, now = Date.now }: AppDeps) {
  const app = new Hono();
  const flasher = new Flasher(github, cache, wokwi, now);

  app.use('*', async (c, next) => {
    await next();
    c.header('content-security-policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    c.header('permissions-policy', 'serial=(self)');
    c.header('x-content-type-options', 'nosniff');
    c.header('referrer-policy', 'no-referrer');
  });

  let minute = 0;
  const seen = new Map<string, number>();
  const tabs = new Map<string, { spent: number; until: number }>();
  app.use('/api/*', async (c, next) => {
    const thisMinute = Math.floor(now() / 60_000);
    if (thisMinute !== minute || seen.size > MAX_VISITORS) {
      seen.clear();
      minute = thisMinute;
    }
    const visitor = visitorOf(c, trustProxy);
    const count = (seen.get(visitor) ?? 0) + 1;
    seen.set(visitor, count);
    if (count > REQUESTS_PER_MINUTE) throw new FlasherError('slow_down', 'Too many requests from your connection. Wait a minute and try again.');

    let tab = tabs.get(visitor);
    if (!tab || tab.until <= now()) {
      tab = { spent: 0, until: now() + 3600_000 };
      tabs.delete(visitor);
      tabs.set(visitor, tab);
      if (tabs.size > MAX_VISITORS) tabs.delete(tabs.keys().next().value!);
    }
    if (tab.spent >= QUESTIONS_PER_HOUR) {
      throw new FlasherError('slow_down', 'Your connection has checked a lot of projects. Try again later.', new Date(tab.until).toISOString());
    }
    await spending.run(tab, next);
  });

  app.get('/healthz', (c) => c.json({ ok: true }));

  app.get('/api/examples', (c) => c.json(examples));

  app.get('/api/repo', async (c) => {
    const ref = parseRepoRef(c.req.query('link') ?? '');
    if ('error' in ref) {
      throw new FlasherError(ref.error, ref.error === 'wokwi_link'
        ? "That's a Wokwi link. Put your Wokwi project in a GitHub repo made from Tiny Tapeout's Wokwi template, then paste the GitHub link here."
        : 'Paste the link to a GitHub repo, like https://github.com/you/your-project.');
    }
    return c.json(await flasher.status(ref.owner, ref.repo));
  });

  app.get('/api/repos/:owner/:repo/:sha/bitstream', async (c) => {
    const { owner, repo, sha } = c.req.param();
    const ref = parseRepoRef(`${owner}/${repo}`);
    if ('error' in ref || !/^[0-9a-f]{40}$/.test(sha)) throw new FlasherError('bad_link', "That isn't a commit of a GitHub repo.");
    const { bin, sha256 } = await flasher.bundle(ref.owner, ref.repo, sha);
    return c.body(bin.slice().buffer, 200, { 'content-type': 'application/octet-stream', 'x-content-sha256': sha256 });
  });

  app.all('/api/*', (c) => c.json({ code: 'not_found', message: 'No such address.' } satisfies ApiError, 404));

  app.onError((e, c) => {
    if (e instanceof FlasherError) {
      const body: ApiError = { code: e.code, message: e.message, ...(e.retryAt && { retryAt: e.retryAt }) };
      return c.json(body, HTTP_STATUS[e.code]);
    }
    console.error('Unexpected problem:', e);
    return c.json({ code: 'github_down', message: 'Something went wrong on our side. Try again in a minute.' } satisfies ApiError, 500);
  });
  return app;
}

function visitorOf(c: Context, trustProxy: boolean): string {
  // The last address is the one our own proxy added; earlier ones can be made up.
  const forwarded = trustProxy && c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim();
  const direct = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return network(forwarded || direct || 'unknown');
}

/** One home or school gets a whole /64 of IPv6 addresses, so that counts as one visitor. */
function network(address: string): string {
  if (!address.includes(':') || address.includes('.')) return address;
  const [before, after] = address.split('::') as [string, string?];
  const head = before ? before.split(':') : [];
  const tail = after ? after.split(':') : [];
  const groups = after === undefined ? head : [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':');
}
