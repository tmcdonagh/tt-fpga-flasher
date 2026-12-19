import { FlasherError } from './github.ts';

/** Lets a few jobs run at once, keeps a short line, and turns the rest away. */
export class Turns {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(private readonly atOnce: number, private readonly maxWaiting: number) {}

  async take<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.atOnce) {
      if (this.waiting.length >= this.maxWaiting) throw new FlasherError('slow_down', 'Too many people are asking at once. Try again in a minute.');
      await new Promise<void>((go) => this.waiting.push(go));
    } else this.running++;
    try {
      return await work();
    } finally {
      // Hand the place straight to the next in line, or give it up.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}
