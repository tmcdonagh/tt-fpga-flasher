import type { ClockLimit } from '../../../shared/types.ts';
import boardCode from './board.py?raw';
import { makeStartupDesign } from './configIni.ts';
import { BoardError, RawRepl } from './rawRepl.ts';

export type BoardKind = 'fpga' | 'asic' | 'unknown';
/** `setHz` is what we ask the board for; `actualHz` is what comes out. */
export interface Clock { setHz: number; actualHz: number }

const DESIGN_PART = '/bitstreams/tt_um_web_flasher.part';
const CONFIG_PART = '/config.ini.part';
const PIECE = 1536;

export class Board {
  private readonly lostListeners: (() => void)[] = [];
  private job: Promise<unknown> = Promise.resolve();

  private constructor(private readonly repl: RawRepl, readonly kind: BoardKind) {
    repl.onLost = () => this.lostListeners.forEach((tell) => tell());
  }

  static async connect(port: SerialPort, { patienceMs = 3000 } = {}): Promise<Board> {
    const repl = new RawRepl(port);
    await repl.open(patienceMs);
    try {
      const ready = async () => (await repl.run("print('tt' in globals())")).includes('True');
      // Without `tt` the board's startup was cut short, by us or by someone before us.
      if (!(await ready())) await repl.restart();
      if (!(await ready())) return new Board(repl, 'unknown');
      const shuttle = await repl.run('print(type(tt.shuttle).__name__)');
      if (!shuttle.includes('FPGAMux')) return new Board(repl, 'asic');
      await repl.run(boardCode);
      return new Board(repl, 'fpga');
    } catch (e) {
      await repl.close();
      throw e;
    }
  }

  onLost(tell: () => void) { this.lostListeners.push(tell); }

  /** Copies a design to the board, checks the copy, and starts it. It is gone after a restart unless kept. */
  load(bin: Uint8Array, sha256: string, clock: { wantHz: number; limit: ClockLimit }, onProgress: (done: number) => void): Promise<Clock> {
    return this.oneJob(async () => {
      await this.copy(DESIGN_PART, bin, sha256, onProgress);
      return this.askClock(`_ff_load(${clockArgs(clock.wantHz, clock.limit)})`);
    });
  }

  /** Makes the loaded design the one the board starts with, at this clock. */
  keepAfterPowerOff(setHz: number): Promise<void> {
    return this.oneJob(async () => {
      const saved = await this.ask<string | null>('_ff_read_config()');
      const before = saved === null ? '' : new TextDecoder().decode(fromBase64(saved));
      const after = new TextEncoder().encode(makeStartupDesign(before, setHz));
      await this.copy(CONFIG_PART, after, await sha256Of(after));
      await this.repl.run('_ff_keep()');
    });
  }

  /** Keeps settings saved for an earlier design off the next temporary load. */
  async prepareLoad() { await this.repl.run('tt.apply_configs = False'); }

  /** Lets the page set the inputs, or gives them back to the board's switches. */
  async setPageInputs(on: boolean) { await this.repl.run(`_ff_inputs(${on ? 'True' : 'False'})`); }
  async writeInputs(value: number) { await this.repl.run(`tt.ui_in.value = ${value & 255}`); }

  async readPins(): Promise<{ inputs: number; outputs: number }> {
    const [inputs, outputs] = await this.ask<[number, number]>('_ff_pins()');
    return { inputs, outputs };
  }

  async reset() { await this.repl.run('_ff_reset()'); }
  setClock(wantHz: number, limit: ClockLimit): Promise<Clock> { return this.askClock(`_ff_clock(${clockArgs(wantHz, limit)})`); }
  async stepClock() { await this.repl.run('_ff_step()'); }

  disconnect() { return this.repl.close(); }

  /** Copying uses one open file on the board, so whole jobs wait for each other. */
  private oneJob<T>(work: () => Promise<T>): Promise<T> {
    const result = this.job.then(work);
    this.job = result.catch(() => {});
    return result;
  }

  private async copy(path: string, data: Uint8Array, sha256: string, onProgress: (done: number) => void = () => {}) {
    try {
      await this.repl.run(`_ff_begin('${path}')`);
      for (let at = 0; at < data.length; at += PIECE) {
        await this.repl.run(`_ff_add('${toBase64(data.subarray(at, at + PIECE))}')`);
        onProgress(Math.min(1, (at + PIECE) / data.length));
      }
    } catch (e) {
      if (e instanceof BoardError && /ENOSPC|\b28\b/.test(e.message)) throw new BoardError("The board's storage is full.");
      throw e;
    }
    if (await this.ask<string>(`_ff_end('${path}')`) !== sha256) {
      throw new BoardError('The copy on the board is damaged, so it was not used. Try again.');
    }
  }

  private async askClock(code: string): Promise<Clock> {
    const [setHz, actualHz] = await this.ask<[number, number]>(code);
    return { setHz, actualHz };
  }

  /** The firmware prints messages of its own; our answer is the last line starting with @@. */
  private async ask<T>(code: string): Promise<T> {
    const line = (await this.repl.run(code)).split(/\r?\n/).findLast((l) => l.startsWith('@@'));
    if (!line) throw new BoardError('The board gave an answer we did not understand.');
    return JSON.parse(line.slice(2)) as T;
  }
}

function clockArgs(wantHz: number, limit: ClockLimit) {
  const most = limit.kind === 'none' ? 0 : limit.hz;
  const want = Math.max(0, Math.round(wantHz));
  return `${most ? Math.min(want, most) : want}, ${most}`;
}

function toBase64(bytes: Uint8Array) { return btoa(String.fromCharCode(...bytes)); }
function fromBase64(text: string) { return Uint8Array.from(atob(text), (c) => c.charCodeAt(0)); }
async function sha256Of(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
