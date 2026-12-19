import type { BoxState, DesignInfo } from '../../../shared/types.ts';
import { Board } from '../../../web/src/board/board.ts';
import { wsPort } from './wsPort.ts';

class ConnectionProblem extends Error {}
class BoardProblem extends Error {}
class HttpProblem extends Error {}

interface Health {
  board?: { present?: boolean };
  kind?: 'fpga' | 'other' | 'unknown';
}

interface Load {
  bin: Uint8Array;
  sha256: string;
  repo: string;
  sha: string;
  info: DesignInfo;
}

/** The one board on the Pi, shared by everyone watching the box. */
export class Box {
  private current: BoxState = {
    online: false, board: 'missing', loading: null, running: null, pins: null, problem: null,
  };
  private readonly watchers = new Set<(s: BoxState) => void>();
  private readonly now: () => number;
  private board?: Board;
  private timer?: ReturnType<typeof setInterval>;
  private work: Promise<unknown> = Promise.resolve();
  private polling = false;
  private lastHealth = -Infinity;
  private stickyProblem = false;
  private stopped = false;

  constructor(private readonly opts: { piUrl: string; now?: () => number }) {
    this.now = opts.now ?? Date.now;
  }

  get state(): BoxState { return this.current; }

  watch(tell: (s: BoxState) => void): () => void {
    this.watchers.add(tell);
    tell(this.current);
    if (this.watchers.size === 1 && !this.stopped) {
      this.poll();
      this.timer = setInterval(() => this.poll(), 200);
      this.timer.unref();
    }
    return () => {
      this.watchers.delete(tell);
      if (this.watchers.size) return;
      if (this.timer) clearInterval(this.timer);
      this.timer = undefined;
      if (!this.current.loading) void this.enqueue(() => this.disconnect());
    };
  }

  async load(d: Load): Promise<void> {
    if (this.current.loading) throw new Error(`Loading ${this.current.loading.title}. Try again when it's done.`);
    if (this.stopped) throw new Error('The box is stopped.');
    this.stickyProblem = false;
    this.update({ loading: { title: d.info.title }, problem: null });
    return this.enqueue(async () => {
      try {
        await this.ready();
        const board = await this.connect();
        await board.prepareLoad();
        await this.disconnect();

        const form = new FormData();
        form.append('name', 'web_flasher');
        form.append('file', new Blob([d.bin.slice().buffer as ArrayBuffer]), 'web_flasher.bin');
        await this.request('/bitstream', { method: 'POST', body: form });
        await this.request('/designs/web_flasher/enable', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clock_hz: null }),
        });

        const loaded = await this.connect();
        await loaded.setPageInputs(false);
        const clock = await loaded.setClock(d.info.clockHz, d.info.limit);
        await loaded.reset();
        this.stickyProblem = false;
        this.update({
          online: true, board: 'ready', problem: null,
          running: { title: d.info.title, repo: d.repo, sha: d.sha, clock, wantHz: d.info.clockHz, limit: d.info.limit },
        });
      } catch (e) {
        await this.disconnect();
        let message: string;
        if (e instanceof HttpProblem) {
          const running = this.current.running;
          message = running
            ? `The Pi couldn't load the design. ${running.title} is still running.`
            : "The Pi couldn't load the design. Try again.";
          this.update({ online: true, pins: null, problem: message });
        } else if (e instanceof BoardProblem) {
          message = e.message;
          this.update({ pins: null, problem: message });
        } else {
          message = 'The box disconnected while loading. The old design may have stopped. Try again.';
          this.update({ online: false, board: 'missing', running: null, pins: null, problem: message });
        }
        this.stickyProblem = true;
        throw new Error(message);
      } finally {
        if (!this.watchers.size) await this.disconnect();
        this.update({ loading: null });
      }
    });
  }

  async setClock(hz: number): Promise<void> {
    return this.enqueue(async () => {
      try {
        await this.ready();
        const running = this.current.running;
        if (!running) throw new BoardProblem('No design is running.');
        const board = await this.connect();
        const clock = await board.setClock(hz, running.limit);
        this.stickyProblem = false;
        this.update({ running: { ...running, clock, wantHz: hz }, problem: null });
      } catch (e) {
        throw await this.failed(e);
      } finally {
        if (!this.watchers.size) await this.disconnect();
      }
    });
  }

  async reset(): Promise<void> {
    return this.enqueue(async () => {
      try {
        await this.ready();
        if (!this.current.running) throw new BoardProblem('No design is running.');
        const board = await this.connect();
        await board.reset();
        this.stickyProblem = false;
        this.update({ problem: null });
      } catch (e) {
        throw await this.failed(e);
      } finally {
        if (!this.watchers.size) await this.disconnect();
      }
    });
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.watchers.clear();
    void this.enqueue(() => this.disconnect());
  }

  private poll() {
    if (this.polling || this.current.loading || !this.watchers.size || this.stopped) return;
    this.polling = true;
    void this.enqueue(async () => {
      try {
        if (this.now() - this.lastHealth >= 1000) {
          const board = await this.refreshHealth();
          if (!this.stickyProblem) this.update({ problem: null });
          if (board !== 'ready') {
            await this.disconnect();
            this.update({ running: null, pins: null });
            return;
          }
        }
        if (this.current.board !== 'ready') return;
        const board = await this.connect();
        const pins = await board.readPins();
        this.update({ pins });
      } catch (e) {
        await this.lost(e instanceof ConnectionProblem);
      }
    }).finally(() => { this.polling = false; });
  }

  private async ready() {
    const board = await this.refreshHealth();
    if (board === 'ready') return;
    await this.disconnect();
    this.update({ running: null, pins: null });
    throw new BoardProblem(board === 'not_fpga' ? 'This is not an FPGA board.' : 'The FPGA board is not ready.');
  }

  private async refreshHealth(): Promise<BoxState['board']> {
    const health = await this.health();
    const board = health.kind === 'other' ? 'not_fpga' : health.board?.present && health.kind === 'fpga' ? 'ready' : 'missing';
    this.lastHealth = this.now();
    this.update({ online: true, board });
    return board;
  }

  private async health(): Promise<Health> {
    const res = await this.ask('/health');
    if (!res.ok) throw new ConnectionProblem();
    try {
      return await res.json() as Health;
    } catch {
      throw new ConnectionProblem();
    }
  }

  private async request(path: string, init: RequestInit) {
    const res = await this.ask(path, init);
    if (!res.ok) throw new HttpProblem();
    return res;
  }

  private async ask(path: string, init?: RequestInit) {
    try {
      return await fetch(new URL(path, this.opts.piUrl), { ...init, signal: AbortSignal.timeout(3000) });
    } catch {
      throw new ConnectionProblem();
    }
  }

  private async connect() {
    if (this.board) return this.board;
    const address = new URL('/serial', this.opts.piUrl);
    address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
    const board = await Board.connect(wsPort(address.toString()));
    if (board.kind !== 'fpga') {
      await board.disconnect();
      this.update({ board: 'not_fpga' });
      throw new BoardProblem('This is not an FPGA board.');
    }
    board.onLost(() => {
      if (this.board !== board) return;
      this.board = undefined;
      this.update({ running: null, pins: null });
    });
    this.board = board;
    return board;
  }

  private async disconnect() {
    const board = this.board;
    this.board = undefined;
    if (board) await board.disconnect().catch(() => {});
  }

  private async failed(e: unknown) {
    if (e instanceof BoardProblem) {
      this.update({ problem: e.message });
      return e;
    }
    await this.lost(!(e instanceof HttpProblem));
    return new Error(this.current.problem ?? 'The box could not do that. Try again.');
  }

  private async lost(offline: boolean) {
    await this.disconnect();
    this.stickyProblem = false;
    this.update({
      online: offline ? false : this.current.online,
      board: 'missing', running: null, pins: null,
      problem: offline ? 'The box is not answering. Trying again.' : 'The board disconnected. Reconnecting.',
    });
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = this.work.then(work);
    this.work = result.catch(() => {});
    return result;
  }

  private update(part: Partial<BoxState>) {
    this.current = { ...this.current, ...part };
    for (const tell of this.watchers) tell(this.current);
  }
}
