import { createEffect, createSignal, Index, onCleanup, onMount, Show } from 'solid-js';
import type { ClockLimit, DesignInfo } from '../../../shared/types.ts';
import type { Board, Clock } from '../board/board.ts';
import { clockNote, formatHz, parseHz } from './messages.ts';

const BITS = [0, 1, 2, 3, 4, 5, 6, 7];

export interface Running {
  title: string;
  repo: string;
  sha: string;
  kept: boolean;
  /** The requested speed and source stay fixed when somebody chooses another clock. */
  designHz: number;
  clockFrom: DesignInfo['clockFrom'];
  wantHz: number;
  limit: ClockLimit;
  clock: Clock;
}

/** Everything you can do with the design that is on the board now. */
export function Controls(props: {
  board: Board;
  running: Running;
  /** A new clock is being set or saved. */
  busy: boolean;
  onClock: (wantHz: number) => Promise<void>;
  onProblem: (message: string) => void;
}) {
  const [pins, setPins] = createSignal({ inputs: 0, outputs: 0 });
  const [pageInputs, setPageInputs] = createSignal(false);
  const [clockText, setClockText] = createSignal('');
  createEffect(() => setClockText(props.running.clock.setHz > 0 ? formatHz(props.running.clock.setHz) : '0'));

  let watching = true;
  onCleanup(() => { watching = false; });
  onMount(async () => {
    while (watching) {
      try {
        const now = await props.board.readPins();
        if (watching) setPins(now);
      } catch {
        return; // The board is gone; the page above says so.
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  });

  const act = async (work: () => Promise<unknown>) => {
    props.onProblem('');
    try {
      await work();
    } catch (e) {
      props.onProblem((e as Error).message);
    }
  };
  const takeInputs = (on: boolean) => act(async () => {
    await props.board.setPageInputs(on);
    setPageInputs(on);
  });
  const toggle = (bit: number) => act(async () => {
    const inputs = pins().inputs ^ (1 << bit);
    setPins({ ...pins(), inputs });
    await props.board.writeInputs(inputs);
  });
  const setClock = (e: Event) => {
    e.preventDefault();
    const hz = parseHz(clockText());
    if (hz === null) return props.onProblem('Type a clock speed like 10 Hz, 1.5 kHz or 12 MHz, or 0 to stop it.');
    void act(() => props.onClock(hz));
  };
  const note = () => clockNote(props.running.wantHz, props.running.limit, props.running.clock.actualHz, props.running.clockFrom, props.running.designHz);

  return (
    <section class="controls" aria-label="Controls">
      <h2>Running: {props.running.title}</h2>
      <p class="quiet">
        {props.running.repo}, commit <code>{props.running.sha.slice(0, 7)}</code>.{' '}
        {props.running.kept ? 'It starts again by itself after a power cycle.' : 'It stays until the board loses power.'}
      </p>

      <div class="pins">
        <div role="group" aria-label="Outputs" class="bits">
          <span class="bits-name">Outputs</span>
          <Index each={BITS}>{(bit) => {
            const on = () => !!(pins().outputs & (1 << bit()));
            return <span class="led" classList={{ on: on() }} role="img" aria-label={`Output ${bit()}: ${on() ? 'on' : 'off'}`}>{bit()}</span>;
          }}</Index>
        </div>
        <div role="group" aria-label="Inputs" class="bits">
          <span class="bits-name">Inputs</span>
          <Index each={BITS}>{(bit) => (
            <button type="button" class="switch" role="switch" aria-label={`Input ${bit()}`} disabled={!pageInputs()}
              aria-checked={!!(pins().inputs & (1 << bit()))} onClick={() => toggle(bit())}>{bit()}</button>
          )}</Index>
        </div>
        <label class="check">
          <input type="checkbox" checked={pageInputs()} onChange={(e) => takeInputs(e.currentTarget.checked)} />
          Set inputs from this page
        </label>
        <Show when={!pageInputs()}><p class="quiet">The switches on the board are in control.</p></Show>
      </div>

      <form class="clock" onSubmit={setClock}>
        <label for="clock">Clock</label>
        <input id="clock" value={clockText()} onInput={(e) => setClockText(e.currentTarget.value)} autocomplete="off" />
        <button type="submit" disabled={props.busy}>Set clock</button>
        <button type="button" disabled={props.running.clock.setHz > 0} onClick={() => act(() => props.board.stepClock())}>Step once</button>
        <button type="button" onClick={() => act(() => props.board.reset())}>Reset</button>
      </form>
      <Show when={note()}><p class="note">{note()}</p></Show>
    </section>
  );
}
