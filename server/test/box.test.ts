import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { DesignInfo } from '../../shared/types.ts';
import { Box } from '../src/box/box.ts';
import { FakePi } from './fakePi.ts';

const INFO: DesignInfo = {
  title: 'First design', topModule: 'tt_um_test', clockHz: 24_576_000, clockFrom: 'info',
  limit: { kind: 'hz', hz: 16_820_000 },
};
const BIN = new Uint8Array(12 * 1024).map((_, i) => i & 255);
const SHA = 'a'.repeat(40);

function design(title = INFO.title, clockHz = INFO.clockHz): { bin: Uint8Array; sha256: string; repo: string; sha: string; info: DesignInfo } {
  return { bin: BIN, sha256: (title === INFO.title ? 'b' : 'c').repeat(64), repo: 'example/design', sha: SHA, info: { ...INFO, title, clockHz } };
}

let pi: FakePi;
let box: Box | undefined;

beforeEach(async () => {
  pi = new FakePi();
  await pi.start();
  box = new Box({ piUrl: pi.url });
});

afterEach(async () => {
  box?.stop();
  box = undefined;
  await pi.stop();
  vi.restoreAllMocks();
});

describe('loading through the Pi', () => {
  test('a load ends running within the clock limit, with the switches in control', async () => {
    const unwatch = box!.watch(() => {});
    await vi.waitFor(() => expect(box!.state.board).toBe('ready'));
    await box!.load(design());
    expect(box!.state.loading).toBeNull();
    expect(box!.state.running).toMatchObject({ title: 'First design', repo: 'example/design', sha: SHA, wantHz: INFO.clockHz });
    expect(box!.state.running!.clock.actualHz).toBeLessThanOrEqual(16_820_000);
    expect(box!.state.running!.clock.actualHz).toBeGreaterThan(14_000_000);
    expect(pi.uploads).toEqual([{ name: 'box_bbbbbbbbbbbb', file: BIN }]);
    expect(pi.enableBodies).toEqual([{ clock_hz: null }]);
    expect(pi.commands.slice(0, 3)).toEqual(['prepare', 'upload', 'enable']);
    expect(pi.loadHadSerial).toBe(false);
    await vi.waitFor(() => expect(box!.state.pins?.inputs).toBe(5));
    unwatch();
  });

  test('a second load says which design is already loading', async () => {
    let release!: () => void;
    pi.enableGate = new Promise<void>((resolve) => { release = resolve; });
    const first = box!.load(design());
    await vi.waitFor(() => expect(pi.commands).toContain('enable'));
    await expect(box!.load(design('Second design'))).rejects.toThrow("Loading First design. Try again when it's done.");
    release();
    await first;
    expect(box!.state.running?.title).toBe('First design');
  });

  test('health and design checks are quick, while uploads and enables have time to finish', async () => {
    const timeout = AbortSignal.timeout;
    const delays: number[] = [];
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      delays.push(ms);
      return timeout(ms);
    });
    await box!.load(design());
    expect(delays.slice(0, 4)).toEqual([3000, 3000, 15_000, 30_000]);
  });

  test('a 502 keeps the old design and says it is still running', async () => {
    await box!.load(design());
    const running = box!.state.running;
    pi.failNextEnable = true;
    await expect(box!.load(design('Second design'))).rejects.toThrow(/couldn't load/);
    expect(box!.state.online).toBe(true);
    expect(box!.state.running).toEqual(running);
    expect(box!.state.problem).toContain('First design is still running');
  });

  test('losing the Pi mid-load restores the old design only when the Pi confirms it', async () => {
    const unwatch = box!.watch(() => {});
    await box!.load(design());
    pi.dropOnEnable = true;
    await expect(box!.load(design('Second design'))).rejects.toThrow(/disconnected/);
    expect(box!.state.online).toBe(false);
    expect(box!.state.running).toBeNull();
    expect(box!.state.problem).toContain('The old design may have stopped');
    await pi.start();
    await vi.waitFor(() => expect(box!.state.running?.title).toBe('First design'), { timeout: 3000 });
    expect(box!.state.problem).toContain('First design is still running');
    await box!.load(design('Second design'));
    expect(box!.state.running?.title).toBe('Second design');
    expect(box!.state.online).toBe(true);
    unwatch();
  });

  test('a load whose answer got lost is finished when the Pi returns', async () => {
    const unwatch = box!.watch(() => {});
    await box!.load(design());
    pi.loseEnableAnswer = true;
    await expect(box!.load(design('Second design', 1000))).rejects.toThrow(/disconnected/);
    await pi.start();
    await vi.waitFor(() => expect(box!.state.running?.title).toBe('Second design'), { timeout: 4000 });
    expect(box!.state.running?.clock.setHz).toBe(1000);
    expect(box!.state.problem).toBeNull();
    unwatch();
  });

  test('an interrupted load does not restore a design the Pi no longer has enabled', async () => {
    const unwatch = box!.watch(() => {});
    await box!.load(design());
    pi.dropOnEnable = true;
    await expect(box!.load(design('Second design'))).rejects.toThrow(/disconnected/);
    await pi.restartBoard();
    await pi.start();
    await vi.waitFor(() => expect(box!.state.pins).not.toBeNull(), { timeout: 5000 });
    expect(box!.state.running).toBeNull();
    expect(box!.state.problem).toContain('The old design is not running');
    unwatch();
  });

  test('clock changes use the running design limit and reset works', async () => {
    await box!.load(design());
    await box!.setClock(40_000_000);
    expect(box!.state.running).toMatchObject({ wantHz: 40_000_000 });
    expect(box!.state.running!.clock.actualHz).toBeLessThanOrEqual(16_820_000);
    await expect(box!.reset()).resolves.toBeUndefined();
  });
});

describe('watching and recovery', () => {
  test('a non-FPGA board is not_fpga', async () => {
    pi.kind = 'other';
    const unwatch = box!.watch(() => {});
    await vi.waitFor(() => expect(box!.state.board).toBe('not_fpga'));
    expect(box!.state.online).toBe(true);
    expect(box!.state.pins).toBeNull();
    unwatch();
  });

  test('a Wi-Fi drop hides the design until the Pi confirms it is still enabled', async () => {
    const unwatch = box!.watch(() => {});
    await box!.load(design());
    const checks = pi.designRequests;
    await pi.drop();
    await vi.waitFor(() => expect(box!.state.online).toBe(false));
    expect(box!.state.running).toBeNull();
    await pi.start();
    await vi.waitFor(() => expect(box!.state.running?.title).toBe('First design'), { timeout: 3000 });
    expect(pi.designRequests).toBe(checks + 1);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(pi.designRequests).toBe(checks + 1);
    unwatch();
  });

  test('a board restart brings pins back but forgets a temporary design', async () => {
    const unwatch = box!.watch(() => {});
    await box!.load(design());
    await vi.waitFor(() => expect(box!.state.pins).not.toBeNull());
    await pi.restartBoard();
    await vi.waitFor(() => expect(box!.state.pins).toBeNull(), { timeout: 2000 });
    expect(box!.state.running).toBeNull();
    await vi.waitFor(() => expect(box!.state.pins).not.toBeNull(), { timeout: 5000 });
    expect(box!.state.pins?.inputs).toBe(5);
    expect(box!.state.running).toBeNull();
    unwatch();
  });

  test('an unwatched status check shares fresh health answers and never opens serial', async () => {
    box!.stop();
    let now = 1000;
    box = new Box({ piUrl: pi.url, now: () => now });
    await Promise.all([box.refreshOnline(), box.refreshOnline(), box.refreshOnline()]);
    expect(box.state.online).toBe(true);
    expect(pi.healthRequests).toBe(1);
    expect(pi.designRequests).toBe(0);
    expect(pi.pinRequests).toBe(0);
    now += 4999;
    await box.refreshOnline();
    expect(pi.healthRequests).toBe(1);
    now += 1;
    await Promise.all([box.refreshOnline(), box.refreshOnline()]);
    expect(pi.healthRequests).toBe(2);
    expect(pi.designRequests).toBe(0);
    expect(pi.pinRequests).toBe(0);
  });

  test('nothing polls the Pi or the pins without watchers', async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(pi.healthRequests).toBe(0);
    expect(pi.pinRequests).toBe(0);
    const unwatch = box!.watch(() => {});
    await vi.waitFor(() => expect(pi.pinRequests).toBeGreaterThan(0));
    unwatch();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const health = pi.healthRequests;
    const pins = pi.pinRequests;
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(pi.healthRequests).toBe(health);
    expect(pi.pinRequests).toBe(pins);
  });
});
