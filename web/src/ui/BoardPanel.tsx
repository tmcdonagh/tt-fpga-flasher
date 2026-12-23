import { createSignal, Show } from 'solid-js';
import type { BoardSession, ToLoad } from './boardSession.ts';
import { Controls } from './Controls.tsx';
import { Step } from './RepoCheck.tsx';

/** Connecting a board and loading a design onto it. */
export function BoardLoad(props: {
  session: BoardSession;
  /** There is a design to load. */
  ready: boolean;
  keepAtFirst: boolean;
  design: () => Promise<ToLoad>;
}) {
  const s = props.session;
  const [keep, setKeep] = createSignal(props.keepAtFirst);
  return (
    <>
      <Show when={s.canConnect()} fallback={
        <Step message={{ tone: 'bad', text: 'This browser can\'t talk to the board. Use Chrome or Edge on a computer' }} />
      }>
        <Step message={s.board() ? { tone: 'ok', text: 'Board connected' } : { tone: 'wait', text: s.connecting() ? 'Connecting to the board…' : 'Plug in your FPGA board over USB' }}>
          <Show when={!s.board()}><button type="button" disabled={s.connecting()} onClick={s.connect}>Connect</button></Show>
        </Step>
      </Show>
      <Show when={s.isChip()}>
        <p class="note">This board has a real Tiny Tapeout chip, not an FPGA. Use{' '}
          <a href="https://commander.tinytapeout.com/" target="_blank" rel="noreferrer">Tiny Tapeout Commander</a> for it.</p>
      </Show>

      <div class="load">
        <p class="quiet">Unplug anything wired to the board that isn't meant for this design. A new design can drive those pins.</p>
        <label class="check">
          <input type="checkbox" checked={keep()} onChange={(e) => setKeep(e.currentTarget.checked)} />
          Keep after power-off
        </label>
        <button type="button" class="primary" disabled={!props.ready || !s.board() || s.progress() !== null || s.settingClock()}
          onClick={() => void s.load(keep(), props.design)}>
          Load onto board
        </button>
        <Show when={s.progress() !== null}><progress max="1" value={s.progress()!} aria-label="Copying to the board" /></Show>
      </div>
    </>
  );
}

/** Problems with the board, and the controls of the design that runs on it. */
export function BoardRunning(props: { session: BoardSession }) {
  const s = props.session;
  return (
    <>
      <Show when={s.problem()}><p class="problem" role="alert">{s.problem()}</p></Show>
      <Show when={s.board() && s.running()}>
        <Controls board={s.board()!} running={s.running()!} busy={s.settingClock()} onClock={s.changeClock} onProblem={s.setProblem} />
      </Show>
    </>
  );
}
