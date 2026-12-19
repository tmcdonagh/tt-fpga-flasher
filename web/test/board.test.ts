// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { Board } from '../src/board/board';
import { FakeBoard, type FakeOptions } from './fakeBoard';

const design = (n: number) => new Uint8Array(104_090).map((_, i) => (i * 7 + n) & 255);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const CONFIG = '[DEFAULT]\n# my board\nproject = tt_um_old\nmode = ASIC_MANUAL_INPUTS\n\n[tt_um_old]\nclock_frequency = 12500000\n';
const OLD = design(99);
const SLOT = 'bitstreams/tt_um_web_flasher.bin';
const LIMIT = { kind: 'hz', hz: 16_820_000 } as const;

let fake: FakeBoard;
let board: Board | undefined;
function plugIn(options: FakeOptions = {}) {
  fake = new FakeBoard(options);
  fake.write('config.ini', CONFIG);
  fake.write('bitstreams/tt_um_old.bin', OLD);
  return fake;
}
async function connect(options?: FakeOptions) {
  plugIn(options);
  return (board = await Board.connect(fake.port));
}
const load = (b: Board, n = 1, wantHz = 1000) => b.load(design(n), sha(design(n)), { wantHz, limit: LIMIT }, () => {});
afterEach(async () => { await board?.disconnect().catch(() => {}); board = undefined; fake.destroy(); });

describe('connecting', () => {
  test('recognises an FPGA board whatever its version says', async () => {
    expect((await connect()).kind).toBe('fpga');
  });
  test('recognises a real chip', async () => {
    expect((await connect({ kind: 'asic' })).kind).toBe('asic');
  });
  test('restarts a board whose startup was interrupted', async () => {
    expect((await connect({ interruptedOnce: true })).kind).toBe('fpga');
  });
  test('something else entirely is unknown', async () => {
    expect((await connect({ noTT: true })).kind).toBe('unknown');
  });
  test('gives up on a device that never answers, and frees the port', async () => {
    plugIn({ silent: true });
    await expect(Board.connect(fake.port, { patienceMs: 200 })).rejects.toThrow(/answer/);
    await expect(fake.port.open({ baudRate: 115200 })).resolves.toBeUndefined();
  });
  test('can connect again after disconnecting', async () => {
    await (await connect()).disconnect();
    board = await Board.connect(fake.port);
    expect(board.kind).toBe('fpga');
  });
});

describe('loading', () => {
  test('copies, checks and starts the design', async () => {
    const b = await connect();
    const progress: number[] = [];
    await b.load(design(1), sha(design(1)), { wantHz: 1000, limit: LIMIT }, (f) => progress.push(f));
    expect(fake.log()).toContainEqual(['load', 'tt_um_web_flasher', sha(design(1))]);
    expect(fake.log()).not.toContainEqual(['applied stale settings']);
    expect(progress.at(-1)).toBe(1);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });
  test('a damaged copy is never loaded', async () => {
    const b = await connect({ corrupt: true });
    await expect(load(b)).rejects.toThrow(/damaged/);
    expect(fake.log().filter((l) => l[0] === 'load')).toEqual([]);
    expect(await b.readPins()).toBeTruthy();
  });
  test('a full board says so', async () => {
    await expect(load(await connect({ full: true }))).rejects.toThrow(/storage is full/);
  });
  test('trying a design does not change what starts next time', async () => {
    await load(await connect());
    await fake.powerCycle();
    expect(fake.lastBoot()).toEqual(['boot', 'tt_um_old', sha(OLD), '12500000']);
    expect(fake.read('config.ini').toString()).toBe(CONFIG);
  });
  test('trying a design leaves an earlier kept one in place', async () => {
    const b = await connect();
    await b.keepAfterPowerOff((await load(b, 1)).setHz);
    await load(b, 2);
    await fake.powerCycle();
    expect(fake.lastBoot()).toEqual(['boot', 'tt_um_web_flasher', sha(design(1)), '1000']);
  });
});

describe('keeping', () => {
  test('a kept design and its clock come back after a power cycle', async () => {
    const b = await connect();
    await b.keepAfterPowerOff((await load(b)).setHz);
    await fake.powerCycle();
    expect(fake.lastBoot()).toEqual(['boot', 'tt_um_web_flasher', sha(design(1)), '1000']);
    expect(fake.read('bitstreams/tt_um_old.bin').equals(OLD)).toBe(true);
  });
  test('saves the original settings once', async () => {
    const b = await connect();
    await b.keepAfterPowerOff((await load(b, 1)).setHz);
    await b.keepAfterPowerOff((await load(b, 2, 50)).setHz);
    expect(fake.read('config.ini.flasher-bak').toString()).toBe(CONFIG);
    expect(fake.read('config.ini').toString()).toContain('clock_frequency = 50\n');
  });
  test('a kept design can have its clock changed later', async () => {
    const b = await connect();
    await b.keepAfterPowerOff((await load(b, 1, 0)).setHz);
    await b.keepAfterPowerOff((await b.setClock(10, LIMIT)).setHz);
    await fake.powerCycle();
    expect(fake.lastBoot()).toEqual(['boot', 'tt_um_web_flasher', sha(design(1)), '10']);
  });
  test('works on a board without a config file', async () => {
    const b = await connect();
    (await import('node:fs')).rmSync(fake.path('config.ini'));
    await b.keepAfterPowerOff((await load(b)).setHz);
    await fake.powerCycle();
    expect(fake.lastBoot()?.[1]).toBe('tt_um_web_flasher');
  });
  test('a failed save changes nothing that starts next time', async () => {
    const b = await connect({ corruptConfig: true });
    const { setHz } = await load(b);
    await expect(b.keepAfterPowerOff(setHz)).rejects.toThrow(/damaged/);
    expect(fake.read('config.ini').toString()).toBe(CONFIG);
    expect(fake.has(SLOT)).toBe(false);
  });
});

describe('two jobs at once', () => {
  test('a design still being copied never becomes the startup design', async () => {
    const b = await connect();
    const { setHz } = await load(b, 1);
    await b.keepAfterPowerOff(setHz);
    const saving = b.keepAfterPowerOff((await b.setClock(50, LIMIT)).setHz);
    const loading = load(b, 2);
    await Promise.all([saving, loading]);
    await fake.powerCycle();
    expect(fake.lastBoot()).toEqual(['boot', 'tt_um_web_flasher', sha(design(1)), '50']);
  });
  test('a cut-off copy is not kept by a later save', async () => {
    const b = await connect();
    await b.keepAfterPowerOff((await load(b, 1)).setHz);
    await expect(b.load(design(2), 'f'.repeat(64), { wantHz: 1000, limit: LIMIT }, () => {})).rejects.toThrow(/damaged/);
    await b.keepAfterPowerOff(1000);
    expect(sha(fake.read(SLOT))).toBe(sha(design(1)));
  });
});

describe('losing the board', () => {
  test('a board that stops taking data counts as lost', async () => {
    const b = await connect();
    const lost = new Promise<void>((r) => b.onLost(r));
    fake.stall = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const asked = expect(b.readPins()).rejects.toThrow(/disconnected|answer/);
    await vi.advanceTimersByTimeAsync(11_000);
    await asked; await lost;
    vi.useRealTimers();
  });
  test('pulling the cable mid-copy keeps the old design, and reconnecting works', async () => {
    let b = await connect();
    await b.keepAfterPowerOff((await load(b, 1)).setHz);
    let lost = 0;
    b.onLost(() => lost++);
    fake.unplugAfter = 60_000;
    await expect(load(b, 2)).rejects.toThrow(/disconnected/);
    expect(lost).toBe(1);
    await fake.powerCycle();
    expect(fake.lastBoot()).toEqual(['boot', 'tt_um_web_flasher', sha(design(1)), '1000']);
    board = b = await Board.connect(fake.port);
    await load(b, 2);
  });
  test('notices a cable pulled while nothing is happening', async () => {
    const b = await connect();
    const lost = new Promise<void>((r) => b.onLost(r));
    fake.unplug();
    await lost;
    await expect(b.readPins()).rejects.toThrow(/disconnected/);
  });
  test('disconnecting on purpose is not losing it', async () => {
    const b = await connect();
    let lost = 0;
    b.onLost(() => lost++);
    await b.disconnect();
    expect(lost).toBe(0);
  });
});

describe('clock', () => {
  test('never ends up above the limit, even if the board rounds up', async () => {
    const b = await connect({ clock: 'steps' });
    const { actualHz, setHz } = await load(b, 1, 24_576_000);
    expect(actualHz).toBeLessThanOrEqual(16_820_000);
    expect(actualHz).toBeGreaterThan(14_000_000);
    const last = fake.log().filter((l) => l[0] === 'clock').at(-1);
    expect(last).toEqual(['clock', setHz, actualHz]);
  });
  test('a design without a limit gets the clock it wants', async () => {
    expect(await (await connect()).setClock(40_000_000, { kind: 'none' })).toEqual({ setHz: 40_000_000, actualHz: 40_000_000 });
  });
  test('an unknown limit counts as 12 MHz', async () => {
    expect((await (await connect()).setClock(40_000_000, { kind: 'unknown', hz: 12_000_000 })).actualHz).toBe(12_000_000);
  });
  test('zero stops it, and then it can be stepped', async () => {
    const b = await connect();
    expect(await b.setClock(0, LIMIT)).toEqual({ setHz: 0, actualHz: 0 });
    await b.reset();
    const before = (await b.readPins()).outputs;
    await b.stepClock();
    expect((await b.readPins()).outputs).toBe(before + 1);
  });
  test('very slow clocks work', async () => {
    expect(await (await connect()).setClock(1, LIMIT)).toEqual({ setHz: 1, actualHz: 1 });
  });
  test('keeps running when the inputs change hands', async () => {
    const b = await connect();
    await b.setClock(1000, LIMIT);
    const n = fake.log().filter((l) => l[0] === 'clock').length;
    await b.setPageInputs(true);
    expect(fake.log().filter((l) => l[0] === 'clock').slice(n)).toEqual([['clock', 1000, 1000]]);
  });
});

describe('inputs and reset', () => {
  test('switches first, then the page, then back', async () => {
    const b = await connect({ switches: 5 });
    await load(b, 1, 0);
    await b.reset();
    const idle = (await b.readPins()).outputs - 5;
    expect(await b.readPins()).toEqual({ inputs: 5, outputs: 5 + idle });
    await b.setPageInputs(true);
    await b.writeInputs(0x81);
    expect((await b.readPins()).inputs).toBe(0x81);
    await b.setPageInputs(false);
    expect((await b.readPins()).inputs).toBe(5);
  });
  test('taking over the inputs starts from where the switches are', async () => {
    const b = await connect({ switches: 5 });
    await b.setPageInputs(true);
    expect((await b.readPins()).inputs).toBe(5);
  });
  test('reset holds, clocks and releases', async () => {
    const b = await connect();
    await b.setClock(1000, LIMIT);
    await b.reset();
    expect(fake.log().filter((l) => l[0] === 'reset')).toEqual([['reset', true], ['reset', false]]);
    expect(fake.log().at(-1)).toEqual(['clock', 1000, 1000]);
  });
  test("passes on the board's own complaint", async () => {
    await expect((await connect()).writeInputs(1)).rejects.toThrow(/switches are in control/);
  });
  test('requests sent together are answered in order', async () => {
    const b = await connect();
    await b.setPageInputs(true);
    const [, one, , two] = await Promise.all([b.writeInputs(1), b.readPins(), b.writeInputs(2), b.readPins()]);
    expect([one.inputs, two.inputs]).toEqual([1, 2]);
  });
});
