import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface FakeOptions {
  kind?: 'fpga' | 'asic'; noTT?: boolean; interruptedOnce?: boolean; silent?: boolean;
  clock?: 'steps'; corrupt?: boolean; corruptConfig?: boolean; full?: boolean; switches?: number;
}

/** A pretend board that keeps its files between power cycles, seen through Web Serial. */
export class FakeBoard {
  readonly dir = mkdtempSync(join(tmpdir(), 'board-'));
  port!: SerialPort;
  private child?: ChildProcessWithoutNullStreams;
  private lost: () => void = () => {};
  /** Pull the cable after this many more bytes have been sent to the board. */
  unplugAfter = Infinity;
  /** The cable is fine but the board takes no more data. */
  stall = false;

  constructor(public options: FakeOptions = {}) {
    mkdirSync(join(this.dir, 'bitstreams'));
    this.powerOn();
  }

  path(name: string) { return join(this.dir, name); }
  read(name: string) { return readFileSync(this.path(name)); }
  write(name: string, data: string | Uint8Array) { writeFileSync(this.path(name), data); }
  has(name: string) { return existsSync(this.path(name)); }
  log(): unknown[][] { return this.has('log.txt') ? this.read('log.txt').toString().trim().split('\n').map((l) => JSON.parse(l)) : []; }
  lastBoot() { return this.log().filter((l) => l[0] === 'boot').at(-1); }

  powerOn() {
    const child = spawn('python3', [join(import.meta.dirname, 'fake_board.py'), this.dir, JSON.stringify(this.options)]);
    this.child = child;
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.stdin.on('error', () => {});
    const fake = this;
    this.unplugAfter = Infinity;
    let readable: ReadableStream<Uint8Array> | null = null;
    let writable: WritableStream<Uint8Array> | null = null;
    let onData: ((d: Buffer) => void) | null = null;
    let stop: (() => void) | null = null;
    child.stdout.on('data', (d: Buffer) => onData?.(d));
    this.lost = () => stop?.();
    this.port = {
      async open() {
        if (readable) throw new DOMException('The port is already open.', 'InvalidStateError');
        readable = new ReadableStream({
          start(c) {
            onData = (d) => c.enqueue(new Uint8Array(d));
            stop = () => { onData = null; c.error(new DOMException('The device has been lost.', 'NetworkError')); };
          },
          cancel() { onData = null; },
        });
        writable = new WritableStream({
          write(chunk) {
            if (fake.stall) return new Promise<void>(() => {});
            if (child.killed) throw new DOMException('The device has been lost.', 'NetworkError');
            fake.unplugAfter -= chunk.length;
            if (fake.unplugAfter <= 0) { fake.unplug(); throw new DOMException('The device has been lost.', 'NetworkError'); }
            child.stdin.write(chunk);
          },
        });
      },
      async close() {
        if (readable?.locked || writable?.locked) throw new TypeError('Cannot cancel a locked stream');
        readable = writable = null;
      },
      get readable() { return readable; },
      get writable() { return writable; },
    } as unknown as SerialPort;
  }

  unplug() { this.child?.kill(); this.lost(); }
  async powerCycle() {
    this.unplug();
    this.powerOn();
    await new Promise((r) => setTimeout(r, 250));
  }
  destroy() { this.child?.kill(); rmSync(this.dir, { recursive: true, force: true }); }
}
