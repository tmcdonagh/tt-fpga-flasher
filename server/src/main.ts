import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp } from './app.ts';
import { BundleCache } from './cache.ts';
import { GitHub } from './github.ts';
import { parseRepoRef } from './repoRef.ts';
import { Wokwi } from './wokwi.ts';
import { Access } from './box/access.ts';
import { Box } from './box/box.ts';
import { Video } from './box/video.ts';

const { env } = process;
const MB = 1024 * 1024;

function number(name: string, otherwise: number) {
  const value = env[name] ? Number(env[name]) : otherwise;
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be a number`);
  return value;
}

const token = (env.GITHUB_TOKEN_FILE ? readFileSync(env.GITHUB_TOKEN_FILE, 'utf8') : env.GITHUB_TOKEN ?? '').trim();
if (!token) {
  console.error('Set GITHUB_TOKEN or GITHUB_TOKEN_FILE. GitHub does not hand out FPGA files without a login.');
  process.exit(1);
}

const examples = (JSON.parse(readFileSync(env.EXAMPLES_FILE ?? 'server/examples.json', 'utf8')) as string[])
  .filter((e) => !('error' in parseRepoRef(e)));
const box = env.BOX_PI_URL ? (() => {
  if (!env.BOX_OWNER_CODE_FILE || !env.BOX_VIDEO_URL) throw new Error('Set BOX_OWNER_CODE_FILE and BOX_VIDEO_URL with BOX_PI_URL.');
  const ownerCode = readFileSync(env.BOX_OWNER_CODE_FILE, 'utf8').trim();
  if (!ownerCode) throw new Error('The box owner code file is empty.');
  const dir = env.BOX_DATA_DIR ?? '.cache/box';
  const access = new Access({ file: join(dir, 'access.json'), ownerCode });
  return {
    name: env.BOX_NAME ?? 'FPGA box',
    box: new Box({ piUrl: env.BOX_PI_URL }),
    access,
    video: new Video({ url: env.BOX_VIDEO_URL, file: join(dir, 'video.json') }),
    public: env.BOX_PUBLIC === '1',
  };
})() : undefined;
const app = createApp({
  github: new GitHub({ token }),
  cache: new BundleCache({
    dir: env.CACHE_DIR ?? '.cache/designs',
    maxBytes: number('CACHE_MB', 200) * MB,
    minFreeBytes: number('MIN_FREE_MB', 500) * MB,
  }),
  wokwi: new Wokwi(),
  examples,
  trustProxy: env.TRUST_PROXY === '1',
  ...(box && { box }),
});

const webDir = env.WEB_DIR ?? 'web/dist';
// /testing/ was the front page's address while it was being tried out.
for (const page of ['/box', '/testing', '/testing/']) {
  app.get(page, serveStatic({ root: webDir, rewriteRequestPath: () => '/index.html' }));
}
app.use('*', serveStatic({ root: webDir }));

const port = number('PORT', 8080);
serve({ fetch: app.fetch, port }, () => console.log(`Listening on port ${port}`));

/** Keeps the examples in our own store, so they work even if GitHub doesn't. */
async function refreshExamples() {
  for (const example of examples) {
    const res = await app.request(`/api/repo?link=${encodeURIComponent(example)}`);
    if (!res.ok) console.error(`Example ${example} can't be used right now (${res.status})`);
  }
}
void refreshExamples();
setInterval(refreshExamples, 6 * 3600_000).unref();
