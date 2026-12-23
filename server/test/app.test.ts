import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ApiError, RepoStatus } from '../../shared/types.ts';
import { createApp } from '../src/app.ts';
import { BundleCache } from '../src/cache.ts';
import { GitHub } from '../src/github.ts';
import { Wokwi } from '../src/wokwi.ts';
import { FakeGitHub, pedalRepo, SHA_A, SHA_B, type FakeRepo } from './fakeGitHub.ts';

const TOKEN = 'ghp_secretTestToken';
const BIN = new Uint8Array(104_090);
BIN.set([0xff, 0, 0, 0xff, 0x7e, 0xaa, 0x99, 0x7e]);
const ZIP = zipSync({
  'info.yaml': strToU8('project:\n  title: Pedal\n  language: Verilog\n  clock_hz: 24576000\n  top_module: tt_um_pedal\n'),
  'build/tt_um_pedal.bin': BIN,
  'build/02-nextpnr.log': strToU8("Info: Max frequency for clock 'clk': 16.82 MHz (PASS at 12.00 MHz)"),
});
const WOKWI_ID = '477138947851131905';
const wokwiZip = (clockHz = 0, id = WOKWI_ID) => zipSync({
  'info.yaml': strToU8(`project:\n  title: LED loop\n  language: Wokwi\n  wokwi_id: ${id}\n  clock_hz: ${clockHz}\n`),
  [`build/tt_um_wokwi_${id}.bin`]: BIN,
  'build/02-nextpnr.log': strToU8("Info: Max frequency for clock 'clk': 16.82 MHz (PASS at 12.00 MHz)"),
});
const DIAGRAM = { parts: [{ type: 'wokwi-clock-generator', id: 'clock1', attrs: { frequency: '10k' } }] };

let dir: string, repo: FakeRepo, fake: FakeGitHub, now: number, logs: string[];
let wokwiFetch: ReturnType<typeof vi.fn<typeof fetch>>;
let app: ReturnType<typeof createApp>;
const start = () => createApp({
  github: new GitHub({ token: TOKEN, fetch: fake.fetch, now: () => now }),
  cache: new BundleCache({ dir, maxBytes: 10_000_000, minFreeBytes: 0 }),
  wokwi: new Wokwi({ fetch: wokwiFetch }),
  examples: ['tmcdonagh/tt26d-guitar-pedal'], trustProxy: true, now: () => now,
});
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'app-'));
  now = 1_000_000;
  logs = [];
  for (const m of ['error', 'log', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a) => { logs.push(a.map(String).join(' ')); });
  repo = pedalRepo();
  fake = new FakeGitHub({ 'tmcdonagh/tt26d-guitar-pedal': repo });
  fake.zips.set(77, ZIP);
  wokwiFetch = vi.fn(async () => Response.json({ parts: [] }));
  app = start();
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const PEDAL = 'tmcdonagh/tt26d-guitar-pedal';
const status = (link = PEDAL, ip = '1.1.1.1') => app.request(`/api/repo?link=${encodeURIComponent(link)}`, { headers: { 'x-forwarded-for': ip } });
const file = (sha = SHA_A) => app.request(`/api/repos/${PEDAL}/${sha}/bitstream`);
const down = () => { fake.override = () => { throw new TypeError('fetch failed'); }; };
const downloads = () => fake.paths().filter((p) => p.endsWith('/zip')).length;

test('healthz answers', async () => {
  const res = await app.request('/healthz');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});

describe('repo status', () => {
  test('describes a ready design', async () => {
    const res = await status('https://github.com/tmcdonagh/tt26d-guitar-pedal');
    expect(res.status).toBe(200);
    const body = await res.json() as RepoStatus;
    expect(body).toMatchObject({ owner: 'tmcdonagh', latest: { sha: SHA_A, ready: true }, olderReady: null, saved: false,
      design: { title: 'Pedal', clockHz: 24_576_000, clockFrom: 'info', limit: { kind: 'hz', hz: 16_820_000 } } });
    expect(JSON.stringify(body)).not.toContain('artifactId');
  });
  test('a design that is not ready has no details', async () => {
    repo.workflows['gds.yaml']![0]!.jobs!.gds = 'failure';
    expect(await (await status()).json()).toMatchObject({ latest: { ready: false }, design: null });
    expect(downloads()).toBe(0);
  });
  test('describes the older commit when that is the ready one', async () => {
    repo.head = SHA_B;
    expect(await (await status()).json()).toMatchObject({ latest: { ready: false }, olderReady: { sha: SHA_A }, design: { title: 'Pedal' } });
  });
  test('an older commit counts even if publishing its web page failed', async () => {
    Object.assign(repo.workflows['gds.yaml']![0]!, { conclusion: 'failure' });
    repo.workflows['gds.yaml']![0]!.jobs!.viewer = 'failure';
    repo.head = SHA_B;
    expect(await (await status()).json()).toMatchObject({ latest: { ready: false }, olderReady: { sha: SHA_A } });
  });
  test('looks past several newer failures for the older ready commit', async () => {
    repo.head = SHA_B;
    for (let i = 0; i < 8; i++) {
      const sha = String(i).repeat(40);
      repo.workflows['gds.yaml']!.unshift({ id: 100 + i, sha, conclusion: 'failure', jobs: { gds: 'failure' } });
      repo.workflows['fpga.yaml']!.unshift({ id: 200 + i, sha, artifacts: [{ id: 300 + i, name: 'fpga_bitstream' }] });
    }
    expect(await (await status()).json()).toMatchObject({ olderReady: { sha: SHA_A } });
  });
  test('an older commit with a bad file does not hide the newest one', async () => {
    repo.workflows['gds.yaml']!.unshift({ id: 9, sha: SHA_B, conclusion: 'failure', jobs: { gds: 'failure' } });
    repo.head = SHA_B;
    fake.zips.set(77, strToU8('not a zip'));
    expect(await (await status()).json()).toMatchObject({ latest: { sha: SHA_B, gds: { state: 'failed' } }, olderReady: null, design: null });
  });
  test('reuses an answer for 15 seconds', async () => {
    await status();
    const n = fake.requests.length;
    now += 14_000;
    await status();
    expect(fake.requests.length).toBe(n);
    now += 2_000;
    await status();
    expect(fake.requests.length).toBeGreaterThan(n);
  });
  test('keeps working from its own copy when GitHub is down', async () => {
    await status();
    app = start();
    down();
    expect(await (await status()).json()).toMatchObject({ saved: true, latest: { sha: SHA_A, ready: true }, design: { title: 'Pedal' } });
    expect((await file()).status).toBe(200);
  });
  test('keeps working when GitHub has deleted the file', async () => {
    await status();
    repo.workflows['fpga.yaml']![0]!.artifacts![0]!.expired = true;
    now += 60_000;
    expect(await (await status()).json()).toMatchObject({ latest: { sha: SHA_A, ready: true }, design: { title: 'Pedal' } });
    repo.head = SHA_B;
    now += 60_000;
    expect(await (await status()).json()).toMatchObject({ latest: { sha: SHA_B, ready: false }, olderReady: { sha: SHA_A, ready: true }, design: { title: 'Pedal' } });
  });
  test('does not use its copy when the GDS has since failed', async () => {
    await status();
    repo.workflows['gds.yaml']!.unshift({ id: 8, sha: SHA_A, conclusion: 'failure', jobs: { gds: 'failure' } });
    now += 60_000;
    expect(await (await status()).json()).toMatchObject({ latest: { ready: false, gds: { state: 'failed' } }, olderReady: null, design: null });
  });
});

describe('Wokwi clocks', () => {
  test('reads the diagram without giving Wokwi the GitHub token', async () => {
    fake.zips.set(77, wokwiZip());
    wokwiFetch.mockResolvedValue(Response.json(DIAGRAM));
    const res = await status();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ design: { clockHz: 10_000, clockFrom: 'wokwi' } });
    expect(wokwiFetch).toHaveBeenCalledTimes(1);
    const [url, init] = wokwiFetch.mock.calls[0]!;
    expect(String(url)).toBe(`https://wokwi.com/api/projects/${WOKWI_ID}/diagram.json`);
    expect(new Headers(init?.headers).get('authorization')).toBeNull();
    expect(JSON.stringify(init?.headers ?? {})).not.toContain(TOKEN);
  });
  test('a positive info.yaml clock wins and no Wokwi request is made', async () => {
    fake.zips.set(77, wokwiZip(20_000));
    expect(await (await status()).json()).toMatchObject({ design: { clockHz: 20_000, clockFrom: 'info' } });
    expect(wokwiFetch).not.toHaveBeenCalled();
  });
  test('a non-Wokwi project without a clock is not sent to Wokwi', async () => {
    fake.zips.set(77, zipSync({
      'info.yaml': strToU8('project:\n  title: Pedal\n  language: Verilog\n  clock_hz: 0\n  top_module: tt_um_pedal\n'),
      'build/tt_um_pedal.bin': BIN,
    }));
    expect(await (await status()).json()).toMatchObject({ design: { clockHz: 0, clockFrom: 'none' } });
    expect(wokwiFetch).not.toHaveBeenCalled();
  });
  test('Wokwi trouble leaves a stopped clock and still delivers the design', async () => {
    fake.zips.set(77, wokwiZip());
    wokwiFetch.mockRejectedValue(new TypeError('fetch failed'));
    const res = await status();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ design: { clockHz: 0, clockFrom: 'unreachable' } });
  });
  test('a cached design is served without asking Wokwi again', async () => {
    fake.zips.set(77, wokwiZip());
    wokwiFetch.mockResolvedValue(Response.json(DIAGRAM));
    await status();
    expect(wokwiFetch).toHaveBeenCalledTimes(1);
    app = start();
    down();
    now += 60_000;
    expect(await (await status()).json()).toMatchObject({ saved: true, design: { clockHz: 10_000, clockFrom: 'wokwi' } });
    expect((await file()).status).toBe(200);
    expect(wokwiFetch).toHaveBeenCalledTimes(1);
  });
  test('an unreachable cached design retries once used again and stores a recovered clock', async () => {
    fake.zips.set(77, wokwiZip());
    wokwiFetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await (await status()).json()).toMatchObject({ design: { clockFrom: 'unreachable' } });
    wokwiFetch.mockResolvedValue(Response.json(DIAGRAM));
    app = start();
    down();
    now += 60_000;
    expect(await (await status()).json()).toMatchObject({ design: { clockHz: 10_000, clockFrom: 'wokwi' } });
    expect(wokwiFetch).toHaveBeenCalledTimes(2);
    app = start();
    now += 60_000;
    expect(await (await status()).json()).toMatchObject({ design: { clockHz: 10_000, clockFrom: 'wokwi' } });
    expect(wokwiFetch).toHaveBeenCalledTimes(2);
  });
  test('while Wokwi is down it is asked once a minute, not by every visitor', async () => {
    fake.zips.set(77, wokwiZip());
    wokwiFetch.mockRejectedValue(new TypeError('fetch failed'));
    await status();
    for (let i = 0; i < 5; i++) expect((await file()).status).toBe(200);
    expect(wokwiFetch).toHaveBeenCalledTimes(1);
    now += 60_000;
    await file();
    expect(wokwiFetch).toHaveBeenCalledTimes(2);
  });
  test("somebody else's deleted project does not stop this one's clock", async () => {
    const other = pedalRepo();
    other.fullName = 'x/gone';
    other.workflows['fpga.yaml']![0]!.artifacts![0]!.id = 78;
    fake.repos['x/gone'] = other;
    fake.zips.set(78, wokwiZip(0, '111'));
    fake.zips.set(77, wokwiZip());
    wokwiFetch.mockImplementation(async (url) => String(url).includes('/111/') ? new Response('') : Response.json(DIAGRAM));
    expect(await (await status('x/gone')).json()).toMatchObject({ design: { clockFrom: 'unreachable' } });
    expect(await (await status()).json()).toMatchObject({ design: { clockHz: 10_000, clockFrom: 'wokwi' } });
  });
});

describe('bitstream', () => {
  test('hands over the file and its checksum', async () => {
    const res = await file();
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(BIN);
    expect(res.headers.get('x-content-sha256')).toMatch(/^[0-9a-f]{64}$/);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
  });
  test('refuses a commit without a passing GDS, even when asked directly', async () => {
    repo.workflows['gds.yaml']![0]!.jobs!.precheck = 'failure';
    const res = await file();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'not_ready' });
    expect(downloads()).toBe(0);
    expect((await file(SHA_B)).status).toBe(409);
  });
  test('refuses private repos and nonsense commits', async () => {
    expect((await file('main')).status).toBe(400);
    repo.private = true;
    expect((await file()).status).toBe(404);
  });
  test('a broken file is refused and not stored', async () => {
    fake.zips.set(77, strToU8('not a zip'));
    expect((await file()).status).toBe(422);
    fake.zips.set(77, ZIP);
    now += 60_000;
    down();
    expect((await file()).status).toBe(502);
  });
  test('a broken file is not downloaded again and again', async () => {
    fake.zips.set(77, strToU8('not a zip'));
    for (let i = 0; i < 4; i++) expect((await file()).status).toBe(422);
    expect(downloads()).toBe(1);
    now += 11 * 60_000;
    await file();
    expect(downloads()).toBe(2);
  });
  test('downloads once for people asking at the same time', async () => {
    await Promise.all([file(), file(), status(), file()]);
    expect(downloads()).toBe(1);
  });
  test('downloads at most two files at a time', async () => {
    for (const n of ['c', 'd', 'e']) {
      const sha = n.repeat(40);
      repo.workflows['gds.yaml']!.push({ id: n.charCodeAt(0), sha, jobs: { gds: 'success' } });
      repo.workflows['fpga.yaml']!.push({ id: 900 + n.charCodeAt(0), sha, artifacts: [{ id: 77, name: 'fpga_bitstream' }] });
    }
    let open = 0, most = 0;
    fake.override = async (url) => {
      if (url.hostname !== 'blob.example') return null;
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 20));
      open--;
      return null;
    };
    const all = await Promise.all(['c', 'd', 'e'].map((n) => file(n.repeat(40))));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(most).toBe(2);
  });
});

describe('saying no', () => {
  const code = async (r: Response) => [r.status, ((await r.json()) as ApiError).code];
  test('explains links it cannot use', async () => {
    expect(await code(await status('hello'))).toEqual([400, 'bad_link']);
    expect(await code(await status(''))).toEqual([400, 'bad_link']);
    const wokwi = await status('https://wokwi.com/projects/1');
    expect(((await wokwi.json()) as ApiError).message).toContain('template');
    expect(await code(await status('no/body'))).toEqual([404, 'not_found']);
  });
  test('passes on GitHub trouble', async () => {
    down();
    expect(await code(await status())).toEqual([502, 'github_down']);
    fake.override = () => new Response('{}', { status: 429 });
    now += 16_000; // failures are remembered for 15 s too
    const res = await status();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ code: 'github_busy', retryAt: expect.any(String) });
  });
  test('a classroom on one connection is fine; a flood is not', async () => {
    for (let t = 0; t < 180; t += 20) {
      for (let i = 0; i < 30; i++) expect((await status()).status).toBe(200);
      now += 20_000;
    }
    let refused: Response | undefined;
    for (let i = 0; i < 1000 && !refused; i++) { const r = await status(); if (r.status === 429) refused = r; }
    expect(await code(refused!)).toEqual([429, 'slow_down']);
    expect((await status(PEDAL, '2.2.2.2')).status).toBe(200);
    now += 61_000;
    expect((await status()).status).toBe(200);
  });
  test("one visitor can't spend everybody's GitHub questions", async () => {
    const before = fake.requests.length;
    let last = 200;
    for (let i = 0; i < 2000 && last !== 503; i++) {
      if (i % 400 === 399) now += 60_000;
      last = (await status(`made/up${i}`)).status;
    }
    expect(last).toBe(503);
    expect(fake.requests.length - before).toBeLessThanOrEqual(1510);
    now += 60_000;
    const refused = await status('made/up-again');
    expect(await refused.json()).toMatchObject({ code: 'github_busy', retryAt: expect.any(String) });
    expect((await status(PEDAL, '2.2.2.2')).status).toBe(200);
    now += 60 * 60_000;
    expect((await status('made/up-later')).status).toBe(404);
  });
  test('a connection that used up its share still gets stored designs, and spoils nothing for others', async () => {
    await status();
    for (let i = 0; i < 1600; i++) { if (i % 400 === 399) now += 60_000; await status(`made/up${i}`); }
    now += 60_000;
    expect(await (await status()).json()).toMatchObject({ saved: true, design: { title: 'Pedal' } });
    expect((await file()).status).toBe(200);
    expect((await app.request('/api/examples', { headers: { 'x-forwarded-for': '1.1.1.1' } })).status).toBe(200);
    expect(await (await status(PEDAL, '2.2.2.2')).json()).toMatchObject({ saved: false });
  });
  test('a class of 40 waiting on repos without an FPGA Action is not refused', async () => {
    for (let i = 0; i < 40; i++) {
      const r = pedalRepo();
      r.fullName = `class/s${i}`;
      delete r.workflows['fpga.yaml'];
      Object.assign(r.workflows['gds.yaml']![0]!, { status: 'in_progress', conclusion: null });
      fake.repos[r.fullName] = r;
    }
    for (let t = 0; t < 60 * 60; t += 20) {
      now += 20_000;
      const all = await Promise.all(Array.from({ length: 40 }, (_, i) => status(`class/s${i}`)));
      expect(new Set(all.map((r) => r.status))).toEqual(new Set([200]));
    }
  });
  test('one busy visitor leaves room for others, and asking again for an unready file is cheap', async () => {
    repo.workflows['gds.yaml']![0]!.jobs!.gds = 'failure';
    await file();
    const n = fake.requests.length;
    for (let i = 0; i < 20; i++) expect((await file()).status).toBe(409);
    expect(fake.requests.length).toBe(n);
    let open = 0, most = 0;
    fake.override = async () => { most = Math.max(most, ++open); await new Promise((r) => setTimeout(r, 1)); open--; return null; };
    await Promise.all(Array.from({ length: 100 }, (_, i) => status(`made/up${i}`)));
    expect(most).toBe(5);
  });
  test('addresses of one IPv6 network count as one visitor', async () => {
    for (let i = 0; i < 600; i++) await status('hello', `2001:db8:1:2::${i.toString(16)}`);
    expect((await status('hello', '2001:db8:1:2:ffff::1')).status).toBe(429);
    expect((await status('hello', '2001:db8:1:3::1')).status).toBe(400);
  });
  test('asks GitHub at most ten things at once, and turns people away when the line is long', async () => {
    let open = 0, most = 0;
    fake.override = async () => { most = Math.max(most, ++open); await new Promise((r) => setTimeout(r, 1)); open--; return null; };
    const all = await Promise.all(Array.from({ length: 500 }, (_, i) => status(`made/up${i}`, `9.9.${i % 250}.1`)));
    expect(most).toBe(10);
    expect(new Set(all.map((r) => r.status))).toEqual(new Set([404, 429]));
  });
  test('answers carry the security headers', async () => {
    for (const r of [await status(), await file(), await status('hello')]) {
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      expect(r.headers.get('content-security-policy')).toContain("default-src 'self'");
    }
  });
  test('never shows the token', async () => {
    const seen: string[] = [];
    const note = async (r: Response) => seen.push(await r.text(), JSON.stringify([...r.headers]));
    await note(await status()); await note(await file());
    for (const s of [401, 403, 500]) { fake.override = () => new Response(TOKEN, { status: s }); now += 60_000; await note(await status('a/b')); await note(await file(SHA_B)); }
    fake.override = () => { throw new Error(`bad ${TOKEN}`); };
    await note(await status('a/c'));
    expect([...seen, ...logs].join('\n')).not.toContain(TOKEN);
  });
});

test('lists examples', async () => {
  expect(await (await app.request('/api/examples')).json()).toEqual([PEDAL]);
});
test('an unknown API address is a 404, not the page', async () => {
  expect((await app.request('/api/nope')).status).toBe(404);
});

test('a Wokwi project comes as Verilog with its clock', async () => {
  const verilog = `module tt_um_wokwi_${WOKWI_ID}(); endmodule`;
  wokwiFetch.mockImplementation(async (url) => String(url).endsWith('/verilog') ? new Response(verilog) : Response.json(DIAGRAM));
  const res = await app.request(`/api/wokwi?link=${encodeURIComponent(`https://wokwi.com/projects/${WOKWI_ID}`)}`);
  expect(await res.json()).toEqual({ id: WOKWI_ID, verilog, clockHz: 10_000, clockFrom: 'wokwi' });
  const bad = await app.request('/api/wokwi?link=hello');
  expect(bad.status).toBe(400);
});
