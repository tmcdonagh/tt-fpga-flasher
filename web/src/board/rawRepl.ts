/** The board can't be reached any more: unplugged, or it stopped answering. */
export class BoardLost extends Error {}
/** The board answered, but with an error. */
export class BoardError extends Error {}

const CTRL_A = '\x01';
const CTRL_B = '\x02';
const CTRL_C = '\x03';
const CTRL_D = '\x04';
const WRITE_MS = 10_000;
const RAW_BANNER = 'raw REPL; CTRL-B to exit\r\n>';

/**
 * MicroPython's raw REPL as plain questions and answers. Requests are queued, so
 * every answer belongs to the request before it.
 */
export class RawRepl {
  onLost: () => void = () => {};
  private reader?: ReadableStreamDefaultReader<Uint8Array>;
  private writer?: WritableStreamDefaultWriter<Uint8Array>;
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();
  private received = '';
  private arrived: () => void = () => {};
  private queue: Promise<unknown> = Promise.resolve();
  private state: 'new' | 'open' | 'lost' | 'closed' = 'new';

  constructor(private readonly port: SerialPort) {}

  async open(patienceMs = 3000) {
    await this.port.open({ baudRate: 115200 });
    this.reader = this.port.readable!.getReader();
    this.writer = this.port.writable!.getWriter();
    this.state = 'open';
    void this.listen(this.reader);
    for (let tries = 3; ; tries--) {
      // Ctrl-C twice ends whatever is running; Ctrl-A asks for the raw REPL.
      this.received = '';
      await this.write(`\r${CTRL_C}${CTRL_C}${CTRL_A}`);
      try {
        await this.until(RAW_BANNER, patienceMs);
        break;
      } catch (e) {
        if (tries > 1 && this.state === 'open') continue;
        await this.close();
        throw e;
      }
    }
  }

  /** Runs Python on the board and returns what it printed. */
  run(code: string, timeoutMs = 10_000): Promise<string> {
    return this.inOrder(async () => {
      this.received = '';
      await this.write(code + CTRL_D);
      let answer: string;
      try {
        await this.until('OK', timeoutMs);
        const said = await this.until(CTRL_D, timeoutMs);
        const trouble = await this.until(`${CTRL_D}>`, timeoutMs);
        if (trouble) throw new BoardError(lastLine(trouble));
        answer = said;
      } catch (e) {
        // After a missed answer we can't tell which reply belongs to what.
        if (!(e instanceof BoardError)) this.lose();
        throw e;
      }
      return answer;
    });
  }

  /** Restarts the board's software and waits for it, without interrupting its startup. */
  restart(timeoutMs = 12_000): Promise<void> {
    return this.inOrder(async () => {
      this.received = '';
      await this.write(CTRL_B + CTRL_D);
      await this.until('soft reboot', timeoutMs);
      await this.until('>>> ', timeoutMs);
      this.received = '';
      await this.write(CTRL_A);
      await this.until(RAW_BANNER, timeoutMs);
    });
  }

  async close() {
    if (this.state === 'open') {
      this.state = 'closed';
      await within(2000, this.writer!.write(this.encoder.encode(CTRL_C + CTRL_B))).catch(() => {});
    }
    // A write the board never took would keep the port from closing.
    void this.writer?.abort().catch(() => {});
    this.arrived();
    await within(2000, this.reader?.cancel()).catch(() => {});
    this.reader?.releaseLock();
    this.writer?.releaseLock();
    this.reader = this.writer = undefined;
    await within(2000, this.port.close()).catch(() => {});
  }

  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(() => {
      if (this.state !== 'open') throw lost();
      return work();
    });
    this.queue = result.catch(() => {});
    return result;
  }

  private async write(text: string) {
    try {
      await within(WRITE_MS, this.writer!.write(this.encoder.encode(text)));
    } catch {
      this.lose();
      throw lost();
    }
  }

  private async listen(reader: ReadableStreamDefaultReader<Uint8Array>) {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        this.received += this.decoder.decode(value, { stream: true });
        this.arrived();
      }
    } catch {
      // The cable was pulled.
    }
    this.lose();
  }

  private lose() {
    if (this.state !== 'open') return;
    this.state = 'lost';
    this.arrived();
    void this.close();
    this.onLost();
  }

  /** Waits for `mark` and returns what came before it. */
  private async until(mark: string, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const at = this.received.indexOf(mark);
      if (at >= 0) {
        const before = this.received.slice(0, at);
        this.received = this.received.slice(at + mark.length);
        return before;
      }
      if (this.state !== 'open') throw lost();
      const left = deadline - Date.now();
      if (left <= 0) throw new BoardLost("The board didn't answer. Unplug it, plug it back in, and connect again.");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.arrived = () => { clearTimeout(timer); resolve(); };
      });
    }
  }
}

/** Waits for something the board may never finish. */
function within<T>(ms: number, work: Promise<T> | undefined): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout>;
  const tooLong = new Promise<never>((_, no) => { timer = setTimeout(() => no(lost()), ms); });
  return Promise.race([work, tooLong]).finally(() => clearTimeout(timer));
}

function lost() {
  return new BoardLost('The board was disconnected.');
}

function lastLine(traceback: string) {
  return traceback.trim().split(/\r?\n/).at(-1) ?? '';
}
