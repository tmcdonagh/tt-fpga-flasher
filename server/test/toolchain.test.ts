import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { addToolchain } from '../src/toolchain.ts';

let dir: string;
const app = new Hono();
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'tools-'));
  await mkdir(join(dir, 'v1'));
  await writeFile(join(dir, 'v1', 'yosys.core.wasm.br'), 'small');
  await writeFile(join(dir, 'secret.js.br'), 'no');
  addToolchain(app, dir);
});
afterAll(() => rm(dir, { recursive: true }));

test('hands out a compressed tool that browsers may keep', async () => {
  const res = await app.request('/toolchain/v1/yosys.core.wasm');
  expect(res.status).toBe(200);
  expect(await res.text()).toBe('small');
  expect(Object.fromEntries(res.headers)).toMatchObject({ 'content-type': 'application/wasm', 'content-encoding': 'br', 'content-length': '5' });
  expect(res.headers.get('cache-control')).toContain('immutable');
});
test.each(['/toolchain/v1/other.wasm', '/toolchain/v2/yosys.core.wasm', '/toolchain/v1/..%2fsecret.js', '/toolchain/%2e%2e/secret.js', '/toolchain/v1/yosys.core.wasm.br'])('%s is not there', async (path) => {
  expect((await app.request(path)).status).toBe(404);
});
