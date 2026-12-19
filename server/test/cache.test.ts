import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { BundleCache } from '../src/cache.ts';
import type { CommitStatus } from '../../shared/types.ts';
import type { Bundle } from '../src/bundle.ts';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'cache-')); vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => rm(dir, { recursive: true, force: true }));

const bundle = (n: number, size = 100_000): Bundle => {
  const bin = new Uint8Array(size).fill(n);
  return { bin, sha256: createHash('sha256').update(bin).digest('hex'),
    info: { title: `Design ${n}`, topModule: 'tt_um_x', clockHz: 0, clockFrom: 'none', limit: { kind: 'none' } } };
};
const commit = (n: number): CommitStatus => ({
  sha: n.toString(16).padStart(40, '0'), ready: true,
  gds: { state: 'passed', failedJobs: [], runUrl: null, viewerUrl: null }, fpga: { state: 'passed', runUrl: null, workflowUrl: '' } });
const key = (n: number) => ({ owner: 'a', repo: 'b', sha: n.toString(16).padStart(40, '0') });
const open = (o: Partial<ConstructorParameters<typeof BundleCache>[0]> = {}) =>
  new BundleCache({ dir, maxBytes: 1_000_000, minFreeBytes: 0, ...o });
async function onDisk() {
  let total = 0;
  for (const f of await readdir(dir)) total += (await readFile(join(dir, f))).length;
  return total;
}

test.each([[0, 'none'], [1000, 'info']])('loads a card from before clockFrom was stored (%s Hz)', async (clockHz, clockFrom) => {
  await open().put(key(1), bundle(1), commit(1));
  const json = (await readdir(dir)).find((f) => f.endsWith('.json'))!;
  const card = JSON.parse(await readFile(join(dir, json), 'utf8'));
  card.info.clockHz = clockHz;
  delete card.info.clockFrom;
  await writeFile(join(dir, json), JSON.stringify(card));
  const c = open();
  expect((await c.get(key(1)))?.info).toMatchObject({ clockHz, clockFrom });
  expect((await c.newestOf('a', 'b'))?.info).toMatchObject({ clockHz, clockFrom });
});
test('gives back what was stored, whatever the case of the repo name', async () => {
  const c = open();
  await c.put(key(1), bundle(1), commit(1));
  expect(await c.get({ ...key(1), owner: 'A' })).toEqual(bundle(1));
  expect(await c.get(key(2))).toBeNull();
});
test('a clock learned later does not make an older commit the newest', async () => {
  let t = 1000;
  vi.spyOn(Date, 'now').mockImplementation(() => t++);
  const c = open();
  await c.put(key(1), bundle(1), commit(1));
  await c.put(key(2), bundle(2), commit(2));
  await c.updateInfo(key(1), { ...bundle(1).info, clockHz: 10, clockFrom: 'wokwi' });
  expect((await c.get(key(1)))?.info.clockHz).toBe(10);
  expect((await c.newestOf('a', 'b'))?.commit.sha).toBe(commit(2).sha);
  expect((await open().newestOf('a', 'b'))?.commit.sha).toBe(commit(2).sha);
  vi.mocked(Date.now).mockRestore();
});
test('never goes over its limit', async () => {
  const c = open();
  for (let i = 0; i < 50; i++) {
    await c.put(key(i), bundle(i), commit(i));
    expect(await onDisk()).toBeLessThanOrEqual(1_000_000);
  }
  expect(c.totalBytes()).toBeGreaterThanOrEqual(await onDisk());
  expect(await c.get(key(49))).not.toBeNull();
  expect(await c.get(key(0))).toBeNull();
});
test('drops the least recently used first, also after a restart', async () => {
  let c = open({ maxBytes: 330_000 });
  await c.put(key(1), bundle(1), commit(1));
  await new Promise((r) => setTimeout(r, 15));
  await c.put(key(2), bundle(2), commit(2));
  await new Promise((r) => setTimeout(r, 15));
  await c.get(key(1));
  c = open({ maxBytes: 330_000 });
  await c.put(key(3), bundle(3), commit(3));
  await c.put(key(4), bundle(4), commit(4));
  expect(await c.get(key(2))).toBeNull();
  expect(await c.get(key(3))).not.toBeNull();
  expect(await c.get(key(4))).not.toBeNull();
});
test('writes nothing when the disk is nearly full', async () => {
  const c = open({ minFreeBytes: 500, freeBytes: async () => 499 });
  await c.put(key(1), bundle(1), commit(1));
  expect(await readdir(dir)).toEqual([]);
});
test('a design larger than the whole cache is not stored', async () => {
  const c = open({ maxBytes: 50_000 });
  await c.put(key(1), bundle(1), commit(1));
  expect(await readdir(dir)).toEqual([]);
});
test('a failed write is swallowed and leaves nothing behind', async () => {
  const c = open({ write: async (file, data) => {
    await writeFile(file, String(data).slice(0, 10));
    throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
  } });
  await expect(c.put(key(1), bundle(1), commit(1))).resolves.toBeUndefined();
  expect(await readdir(dir)).toEqual([]);
  expect(c.totalBytes()).toBe(0);
});
test('recounts and tidies on start', async () => {
  await open().put(key(1), bundle(1), commit(1));
  await writeFile(join(dir, 'left.tmp'), 'x');
  await writeFile(join(dir, `${'f'.repeat(64)}.bin`), 'no partner');
  const c = open();
  expect(await c.get(key(1))).not.toBeNull();
  expect(await readdir(dir)).toHaveLength(2);
  expect(c.totalBytes()).toBeGreaterThan(100_000);
});
test('a damaged entry is dropped', async () => {
  await open().put(key(1), bundle(1), commit(1));
  const bin = (await readdir(dir)).find((f) => f.endsWith('.bin'))!;
  await writeFile(join(dir, bin), 'damaged');
  const c = open();
  expect(await c.get(key(1))).toBeNull();
  expect(await readdir(dir)).toEqual([]);
  expect(c.totalBytes()).toBe(0);
});
test('many puts at once stay within the limit', async () => {
  const c = open();
  await Promise.all(Array.from({ length: 30 }, (_, i) => c.put(key(i), bundle(i), commit(i))));
  expect(await onDisk()).toBeLessThanOrEqual(1_000_000);
});
test('storing the same design twice counts it once', async () => {
  const c = open();
  await c.put(key(1), bundle(1), commit(1));
  const once = c.totalBytes();
  await c.put(key(1), bundle(1), commit(1));
  expect(c.totalBytes()).toBe(once);
});
test('finds the newest stored design of a repo, also after a restart', async () => {
  let c = open();
  await c.put(key(1), bundle(1), commit(1));
  await new Promise((r) => setTimeout(r, 5));
  await c.put(key(2), bundle(2), commit(2));
  await c.get(key(1));
  await c.put({ ...key(3), repo: 'other' }, bundle(3), commit(3));
  for (const cache of [c, open()]) {
    expect(await cache.newestOf('A', 'B')).toEqual({ owner: 'a', repo: 'b', commit: commit(2), info: bundle(2).info });
    expect(await cache.newestOf('no', 'body')).toBeNull();
  }
});
