import type { ClockLimit } from '../../../shared/types.ts';
import type { Sources } from './design.ts';

export type BuildStep = 'fetch' | 'synth' | 'place';

export interface Built {
  bin: Uint8Array;
  sha256: string;
  limit: ClockLimit;
  cells: { used: number; of: number } | null;
  seconds: number;
}

export interface ToWorker { sources: Sources; top: string }
export type FromWorker =
  | { kind: 'step'; step: BuildStep; fraction?: number }
  | { kind: 'done'; built: Built }
  | { kind: 'failed'; step: BuildStep; details: string };

export class BuildProblem extends Error {
  /** `details` is what the tools themselves said. */
  constructor(message: string, readonly details = '') { super(message); }
}

const FAILED: Record<BuildStep, string> = {
  fetch: "The build tools couldn't be downloaded. Check your internet connection and try again.",
  synth: "This Verilog can't be turned into gates.",
  place: "This design doesn't fit on the FPGA, or its parts can't be connected.",
};

/** Builds FPGA files in the background, one at a time, so the page keeps working. */
export class Builder {
  private worker: Worker | null = null;
  private giveUp: ((why: BuildProblem | null) => void) | null = null;

  constructor(private readonly start = () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })) {}

  /** Answers null when it was stopped. */
  build(sources: Sources, top: string, onStep: (step: BuildStep, fraction?: number) => void): Promise<Built | null> {
    this.stop();
    return new Promise((resolve, reject) => {
      const worker = (this.worker ??= this.start());
      const end = (work: () => void) => { this.giveUp = null; work(); };
      this.giveUp = (why) => end(() => {
        // The only way to interrupt the tools, and the safest start after a crash.
        worker.terminate();
        this.worker = null;
        if (why) reject(why); else resolve(null);
      });
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (data.kind === 'step') onStep(data.step, data.fraction);
        else if (data.kind === 'done') end(() => resolve(data.built));
        else {
          const problem = new BuildProblem(FAILED[data.step], data.details);
          // A mistake in a design leaves the tools as they were; a failed download has to start over.
          if (data.step === 'fetch') this.giveUp?.(problem);
          else end(() => reject(problem));
        }
      };
      worker.onerror = (e) => {
        e.preventDefault();
        this.giveUp?.(new BuildProblem('The build tools stopped unexpectedly. Try again.', e.message ?? ''));
      };
      worker.postMessage({ sources, top } satisfies ToWorker);
    });
  }

  stop() { this.giveUp?.(null); }
}
