import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { BoxState } from '../../shared/types.ts';
import { createApp } from '../src/app.ts';
import { Access, type Role } from '../src/box/access.ts';
import type { BoxController } from '../src/box/routes.ts';
import { Video } from '../src/box/video.ts';
import { BundleCache } from '../src/cache.ts';
import { GitHub } from '../src/github.ts';
import { Wokwi } from '../src/wokwi.ts';
import { FakeGitHub, SHA_A, type FakeRepo } from './fakeGitHub.ts';

const OWNER_CODE = 'owner route test code';
const GUEST_CODE = 'guest route test code';
const VIDEO_URL = 'http://video.internal/whep';
const SECRET_TITLE = 'A design name that must stay private';
const BIN = new Uint8Array(12 * 1024);
BIN.set([0x7e, 0xaa, 0x99, 0x7e]);
const ZIP = zipSync({
  'info.yaml': strToU8('project:\n  title: Route design\n  language: Verilog\n  clock_hz: 1000\n  top_module: tt_um_route\n'),
  'build/tt_um_route.bin': BIN,
  'build/02-nextpnr.log': strToU8("Info: Max frequency for clock 'clk': 10.00 MHz (PASS at 12.00 MHz)"),
});
const LOAD = { owner: 'example', repo: 'design', sha: SHA_A };

class FakeBox implements BoxController {
  state: BoxState = {
    online: true, board: 'ready', loading: null, pins: null, problem: null,
    running: { title: SECRET_TITLE, repo: 'example/private', sha: SHA_A, clock: { setHz: 10, actualHz: 10 }, wantHz: 10, designHz: 10, clockFrom: 'info', limit: { kind: 'none' } },
  };
  loaded: unknown;
  clocks: number[] = [];
  resets = 0;
  refreshes = 0;
  private readonly watchers = new Set<(s: BoxState) => void>();

  watch(tell: (s: BoxState) => void) {
    this.watchers.add(tell);
    tell(this.state);
    return () => { this.watchers.delete(tell); };
  }
  async load(d: Parameters<BoxController['load']>[0]) {
    this.loaded = d;
    this.state = { ...this.state, running: { title: d.info.title, repo: d.repo, sha: d.sha, clock: { setHz: d.info.clockHz, actualHz: d.info.clockHz }, wantHz: d.info.clockHz, designHz: d.info.clockHz, clockFrom: d.info.clockFrom, limit: d.info.limit } };
  }
  async setClock(hz: number) { this.clocks.push(hz); }
  async reset() { this.resets++; }
  steps = 0;
  async step() { this.steps++; }
  async refreshOnline() { this.refreshes++; }
  stop() { this.watchers.clear(); }
  emit() { for (const tell of this.watchers) tell(this.state); }
}

let dir: string;
let app: ReturnType<typeof createApp>;
let cache: BundleCache;
let access: Access;
let box: FakeBox;
let repo: FakeRepo;
let github: FakeGitHub;
let mediaFetch: ReturnType<typeof vi.fn<typeof fetch>>;
let mediaAnswers: number;
const readers: ReadableStreamDefaultReader<Uint8Array>[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'box-routes-'));
  repo = {
    fullName: 'example/design', branch: 'main', head: SHA_A,
    workflows: {
      'gds.yaml': [{ id: 1, sha: SHA_A, jobs: { gds: 'success' } }],
      'fpga.yaml': [{ id: 2, sha: SHA_A, artifacts: [{ id: 77, name: 'fpga_bitstream' }] }],
    },
  };
  github = new FakeGitHub({ 'example/design': repo });
  github.zips.set(77, ZIP);
  mediaAnswers = 0;
  mediaFetch = vi.fn<typeof fetch>(async (input, init) => {
    if (init?.method === 'DELETE') return new Response(null, { status: 200 });
    const session = ++mediaAnswers;
    return new Response('answer sdp', { status: 201, headers: { location: `/hidden/whep/session-${session}` } });
  });
});

afterEach(async () => {
  for (const reader of readers) await reader.cancel().catch(() => {});
  readers.length = 0;
  box?.stop();
  await cache?.get({ owner: 'cleanup', repo: 'cleanup', sha: SHA_A });
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function start(withBox = true, isPublic = false) {
  let generated = 0;
  access = new Access({ file: join(dir, 'access.json'), ownerCode: OWNER_CODE, random: () => generated++ === 0 ? GUEST_CODE : 'replacement guest code' });
  box = new FakeBox();
  cache = new BundleCache({ dir: join(dir, 'cache'), maxBytes: 10_000_000, minFreeBytes: 0 });
  app = createApp({
    github: new GitHub({ token: 'test token', fetch: github.fetch }),
    cache,
    wokwi: new Wokwi({ fetch: vi.fn(async () => Response.json({ parts: [] })) }),
    examples: [], now: () => 1_000_000,
    ...(withBox && { box: { name: 'Workshop box', box, access, video: new Video({ url: VIDEO_URL, fetch: mediaFetch }), public: isPublic } }),
  });
}

function cookie(role: Role = 'guest') {
  return `box_access=${access.enter(role === 'owner' ? OWNER_CODE : access.guestCode)!.cookie}`;
}

function post(path: string, body: unknown, role: Role | null = 'guest', extra: Record<string, string> = {}) {
  return app.request(path, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', ...(role && { cookie: cookie(role) }), ...extra },
  });
}

async function openStream(role: Role | null = 'guest') {
  const res = await app.request('/api/box/events', { headers: role ? { cookie: cookie(role) } : {} });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  readers.push(reader);
  const first = await reader.read();
  const text = new TextDecoder().decode(first.value);
  expect(text).toContain('event: box');
  expect(text).toContain('"online":true');
  const id = /^id: (.+)$/m.exec(text)?.[1];
  expect(id).toBeTruthy();
  return { reader, id: id!, first: text };
}

async function offer(stream: string, role: Role | null = 'guest') {
  return app.request('/api/box/video', {
    method: 'POST', body: 'offer sdp',
    headers: { 'content-type': 'application/sdp', 'x-box-stream': stream, ...(role && { cookie: cookie(role) }) },
  });
}

describe('access and information', () => {
  test('entry sets a strict secure cookie, and an old QR code has a clear private refusal', async () => {
    start();
    const info = await app.request('/api/box');
    expect(info.status).toBe(200);
    const infoText = await info.text();
    expect(JSON.parse(infoText)).toEqual({ name: 'Workshop box', online: true, role: null, public: false, locked: false });
    expect(infoText).not.toContain(SECRET_TITLE);

    const entered = await post('/api/box/enter', { code: GUEST_CODE }, null);
    expect(entered.status).toBe(200);
    expect(entered.headers.get('set-cookie')).toContain('HttpOnly');
    expect(entered.headers.get('set-cookie')).toContain('Secure');
    expect(entered.headers.get('set-cookie')).toContain('SameSite=Strict');
    expect(entered.headers.get('set-cookie')).toContain('Max-Age=2592000');
    access.renewGuestCode();
    const old = await post('/api/box/enter', { code: GUEST_CODE }, null);
    expect(old.status).toBe(401);
    const oldText = await old.text();
    expect(JSON.parse(oldText)).toEqual({ message: 'This code has been replaced. Scan the new one on the box.' });
    expect(oldText).not.toContain(SECRET_TITLE);
    expect(mediaFetch).not.toHaveBeenCalled();
  });

  test('public information refreshes a stale health answer', async () => {
    start();
    const info = await app.request('/api/box');
    expect(info.status).toBe(200);
    expect(box.refreshes).toBe(1);
  });

  test('every protected route without a cookie is 401 and leaks no design name', async () => {
    start();
    const requests = [
      () => app.request('/api/box/events'),
      () => post('/api/box/video', 'offer', null),
      () => post('/api/box/load', LOAD, null),
      () => post('/api/box/clock', { hz: 10 }, null),
      () => post('/api/box/reset', {}, null),
      () => app.request('/api/box/code'),
      () => post('/api/box/code/renew', {}, null),
      () => post('/api/box/lock', { on: true }, null),
    ];
    for (const ask of requests) {
      const res = await ask();
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain(SECRET_TITLE);
    }
  });

  test('owner-only answers and changes refuse guests without showing the code', async () => {
    start();
    for (const res of [
      await app.request('/api/box/code', { headers: { cookie: cookie() } }),
      await post('/api/box/code/renew', {}),
      await post('/api/box/lock', { on: true }),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain(GUEST_CODE);
    }
    const code = await app.request('/api/box/code', { headers: { cookie: cookie('owner') } });
    expect(code.status).toBe(200);
    expect(await code.json()).toEqual({ code: GUEST_CODE });
  });
});

describe('events and video', () => {
  test('an offer is passed to WHEP but its internal address is never returned', async () => {
    start();
    const stream = await openStream();
    const res = await offer(stream.id);
    expect(res.status).toBe(201);
    expect(res.headers.get('content-type')).toContain('application/sdp');
    expect(res.headers.get('location')).toMatch(/^\/api\/box\/video\//);
    expect(res.headers.get('location')).not.toContain('video.internal');
    expect(await res.text()).toBe('answer sdp');
    const [, init] = mediaFetch.mock.calls[0]!;
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/sdp');
    expect(init?.body).toBe('offer sdp');
  });

  test('the public session address ends video at mediamtx', async () => {
    start();
    const stream = await openStream();
    const res = await offer(stream.id);
    const location = res.headers.get('location')!;
    const ended = await app.request(location, { method: 'DELETE', headers: { cookie: cookie(), 'x-box-stream': stream.id } });
    expect(ended.status).toBe(204);
    await vi.waitFor(() => {
      expect(mediaFetch.mock.calls.some(([url, init]) => String(url) === 'http://video.internal/hidden/whep/session-1' && init?.method === 'DELETE')).toBe(true);
    });
  });

  test('renewal closes guests and deletes their sessions, but the owner keeps watching', async () => {
    start();
    const guest = await openStream();
    const owner = await openStream('owner');
    expect((await offer(guest.id)).status).toBe(201);
    expect((await offer(owner.id, 'owner')).status).toBe(201);
    const renewed = await post('/api/box/code/renew', {}, 'owner');
    expect(renewed.status).toBe(200);
    expect((await guest.reader.read()).done).toBe(true);
    box.emit();
    const next = await owner.reader.read();
    expect(next.done).toBe(false);
    await vi.waitFor(() => {
      const deleted = mediaFetch.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([url]) => String(url));
      expect(deleted).toEqual(['http://video.internal/hidden/whep/session-1']);
    });
  });

  test('viewer 21 gets a plain 503', async () => {
    start();
    for (let i = 0; i < 20; i++) expect((await offer((await openStream()).id)).status).toBe(201);
    const res = await offer((await openStream()).id);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ message: 'All 20 video places are in use. Try again when someone leaves.' });
  });

  test('one phone asking again and again holds one place', async () => {
    start();
    const stream = await openStream();
    for (let i = 0; i < 25; i++) expect((await offer(stream.id)).status).toBe(201);
    await vi.waitFor(() => expect(mediaFetch.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(24));
  });

  test('viewers from before a restart are cut off, even if the video server is slow to answer', async () => {
    const file = join(dir, 'video.json');
    const first = new Video({ url: VIDEO_URL, file, fetch: mediaFetch });
    await first.offer(first.openStream('guest', () => {}), 'offer sdp');
    vi.useFakeTimers();
    const deleted: string[] = [];
    let down = true;
    new Video({ url: VIDEO_URL, file, fetch: vi.fn<typeof fetch>(async (url) => {
      if (down) throw new Error('not up yet');
      deleted.push(String(url));
      return new Response(null, { status: 200 });
    }) });
    await vi.advanceTimersByTimeAsync(5000);
    down = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(deleted).toEqual(['http://video.internal/hidden/whep/session-1']);
  });

  test('closing a stream frees its video places and a returning phone can watch again', async () => {
    start();
    const first = await openStream();
    for (let i = 0; i < 20; i++) expect((await offer(first.id)).status).toBe(201);
    await first.reader.cancel();
    const second = await openStream();
    expect((await offer(second.id)).status).toBe(201);
  });

  test('events send immediate retry details and keepalive comments without buffering', async () => {
    start();
    const stream = await openStream();
    vi.useFakeTimers();
    const res = await app.request('/api/box/events', { headers: { cookie: cookie() } });
    expect(res.headers.get('cache-control')).toContain('no-transform');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(stream.first).toContain('retry: 2000');
    const reader = res.body!.getReader();
    readers.push(reader);
    await reader.read();
    await vi.advanceTimersByTimeAsync(15_000);
    const comment = await reader.read();
    expect(new TextDecoder().decode(comment.value)).toBe(': keep-alive\n\n');
  });

  test('events include the lock and tell open pages as soon as it changes', async () => {
    start();
    const stream = await openStream();
    expect(stream.first).toContain('"locked":false');
    const changed = await post('/api/box/lock', { on: true }, 'owner');
    expect(changed.status).toBe(200);
    const next = await stream.reader.read();
    expect(next.done).toBe(false);
    expect(new TextDecoder().decode(next.value)).toContain('"locked":true');
  });

  test('public watching needs no code, but loading still does', async () => {
    start(true, true);
    const stream = await openStream(null);
    expect((await offer(stream.id, null)).status).toBe(201);
    expect((await post('/api/box/load', LOAD, null)).status).toBe(401);
  });
});

describe('controls and safety', () => {
  test('a huge request is refused before it is read', async () => {
    start();
    expect((await post('/api/box/enter', { code: 'x'.repeat(200_000) }, null)).status).toBe(413);
  });

  test('the owner scanning the guests\' code stays the owner', async () => {
    start();
    const res = await post('/api/box/enter', { code: access.guestCode }, 'owner');
    expect(await res.json()).toEqual({ role: 'owner' });
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test('step is passed on', async () => {
    start();
    expect((await post('/api/box/step', {})).status).toBe(200);
    expect(box.steps).toBe(1);
  });

  test('locked guests cannot load, clock or reset', async () => {
    start();
    access.locked = true;
    expect((await post('/api/box/load', LOAD)).status).toBe(403);
    expect((await post('/api/box/clock', { hz: 10 })).status).toBe(403);
    expect((await post('/api/box/reset', {})).status).toBe(403);
  });

  test('a commit without passing GDS is 409 and the Pi is never called', async () => {
    start();
    repo.workflows['gds.yaml']![0]!.jobs!.gds = 'failure';
    const res = await post('/api/box/load', LOAD);
    expect(res.status).toBe(409);
    expect(box.loaded).toBeUndefined();
    expect(github.paths().some((path) => path.endsWith('/zip'))).toBe(false);
  });

  test('a checked bundle is passed to the box', async () => {
    start();
    const res = await post('/api/box/load', LOAD);
    expect(res.status).toBe(200);
    expect(box.loaded).toMatchObject({ repo: 'example/design', sha: SHA_A, info: { title: 'Route design' } });
  });

  test('changing requests from another site are 403', async () => {
    start();
    for (const path of ['/api/box/enter', '/api/box/load', '/api/box/code/renew', '/api/box/lock', '/api/box/reset']) {
      const res = await post(path, path === '/api/box/enter' ? { code: GUEST_CODE } : path === '/api/box/lock' ? { on: true } : LOAD, 'owner', { origin: 'https://other.example' });
      expect(res.status).toBe(403);
    }
    expect(mediaFetch).not.toHaveBeenCalled();
  });

  test('without a box the address is 404', async () => {
    start(false);
    expect((await app.request('/api/box')).status).toBe(404);
  });
});
