import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { Readable } from 'node:stream';
import type { Hono } from 'hono';

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.wasm': 'application/wasm', '.tar': 'application/x-tar' };
const NAME = /^[a-z0-9][a-z0-9.-]*$/i;

/** Hands out the build tools. They are only stored compressed; every browser that can use them reads Brotli. */
export function addToolchain(app: Hono, dir: string) {
  app.get('/toolchain/:version/:file', async (c, next) => {
    const { version, file } = c.req.param();
    const type = TYPES[extname(file)];
    if (!type || !NAME.test(version) || !NAME.test(file)) return next();
    const path = join(dir, version, `${file}.br`);
    const found = await stat(path).catch(() => null);
    if (!found) return next();
    return c.body(Readable.toWeb(createReadStream(path)) as ReadableStream, 200, {
      'content-type': type,
      'content-encoding': 'br',
      'content-length': String(found.size),
      // A changed tool gets a new folder name, so a browser never has to ask twice.
      'cache-control': 'public, max-age=31536000, immutable',
    });
  });
}
