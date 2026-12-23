import { createSignal, onCleanup, Show } from 'solid-js';
import type { Board } from '../board/board.ts';
import type { Api } from './api.ts';
import { Controls, type Running } from './Controls.tsx';
import type { ExampleGroup } from './Examples.tsx';
import { RepoCheck, Step, type RepoCheckValue } from './RepoCheck.tsx';

export interface AppProps {
  api: Api;
  /** Asks the person for a board and connects to it; null in browsers without Web Serial. */
  connect: (() => Promise<Board>) | null;
  exampleGroups?: ExampleGroup[];
}

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function App(props: AppProps) {
  let repository!: RepoCheckValue;
  const [board, setBoard] = createSignal<Board | null>(null);
  const [connecting, setConnecting] = createSignal(false);
  const [isChip, setIsChip] = createSignal(false);
  const [boardProblem, setBoardProblem] = createSignal('');

  const [keep, setKeep] = createSignal(true);
  const [progress, setProgress] = createSignal<number | null>(null);
  const [settingClock, setSettingClock] = createSignal(false);
  const [running, setRunning] = createSignal<Running | null>(null);

  const connect = async () => {
    setBoardProblem('');
    setIsChip(false);
    setConnecting(true);
    try {
      const found = await props.connect!();
      if (found.kind !== 'fpga') {
        await found.disconnect();
        if (found.kind === 'asic') setIsChip(true);
        else setBoardProblem("This doesn't look like a Tiny Tapeout board.");
        return;
      }
      found.onLost(() => {
        setBoard(null);
        setRunning(null);
        setProgress(null);
        setBoardProblem('The board was disconnected. Check the cable, then connect again.');
      });
      setBoard(found);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') return; // They closed the chooser.
      setBoardProblem(e instanceof DOMException ? "Can't open the board. Is it in use by another tab or program?" : text(e));
    } finally {
      setConnecting(false);
    }
  };

  const load = async () => {
    const commit = repository.chosen()!;
    const { owner, repo, design } = repository.status()!;
    const target = board()!;
    const willKeep = keep();
    setBoardProblem('');
    setRunning(null);
    setProgress(0);
    try {
      const { bin, sha256 } = await props.api.bitstream(owner, repo, commit.sha);
      const { title, clockHz: wantHz, clockFrom, limit } = design!;
      const clock = await target.load(bin, sha256, { wantHz, limit }, setProgress);
      const kept = willKeep && await save(target, clock.setHz);
      if (board() === target) setRunning({ title, repo: `${owner}/${repo}`, sha: commit.sha, kept, designHz: wantHz, clockFrom, wantHz, limit, clock });
    } catch (e) {
      if (board() === target) setBoardProblem(text(e));
    } finally {
      setProgress(null);
    }
  };
  const save = async (target: Board, setHz: number, problem = "The design is running, but saving it failed. It won't survive a power cycle.") => {
    try {
      await target.keepAfterPowerOff(setHz);
      return true;
    } catch {
      if (board() === target) setBoardProblem(problem);
      return false;
    }
  };
  const changeClock = async (wantHz: number) => {
    const target = board()!;
    const now = running()!;
    setSettingClock(true);
    try {
      const clock = await target.setClock(wantHz, now.limit);
      // The design itself is already saved; only its clock could stay behind.
      if (now.kept) await save(target, clock.setHz, "The new clock is running, but it couldn't be saved. After a power cycle the design starts with its earlier clock.");
      if (board() === target) setRunning({ ...now, wantHz, clock });
    } finally {
      setSettingClock(false);
    }
  };

  return (
    <main>
      <header>
        <h1>Tiny Tapeout FPGA flasher</h1>
        <p>Run your Tiny Tapeout project on a real FPGA board, straight from your GitHub repo.</p>
      </header>

      <RepoCheck api={props.api} exampleGroups={props.exampleGroups} ref={(value) => { repository = value; }}>
        <Show when={props.connect} fallback={
          <Step message={{ tone: 'bad', text: 'This browser can\'t talk to the board. Use Chrome or Edge on a computer' }} />
        }>
          <Step message={board() ? { tone: 'ok', text: 'Board connected' } : { tone: 'wait', text: connecting() ? 'Connecting to the board…' : 'Plug in your FPGA board over USB' }}>
            <Show when={!board()}><button type="button" disabled={connecting()} onClick={connect}>Connect</button></Show>
          </Step>
        </Show>
        <Show when={isChip()}>
          <p class="note">This board has a real Tiny Tapeout chip, not an FPGA. Use{' '}
            <a href="https://commander.tinytapeout.com/" target="_blank" rel="noreferrer">Tiny Tapeout Commander</a> for it.</p>
        </Show>

        <div class="load">
          <p class="quiet">Unplug anything wired to the board that isn't meant for this design. A new design can drive those pins.</p>
          <label class="check">
            <input type="checkbox" checked={keep()} onChange={(e) => setKeep(e.currentTarget.checked)} />
            Keep after power-off
          </label>
          <button type="button" class="primary" disabled={!repository.chosen() || !repository.status()?.design || !board() || progress() !== null || settingClock()} onClick={load}>
            Load onto board
          </button>
          <Show when={progress() !== null}><progress max="1" value={progress()!} aria-label="Copying to the board" /></Show>
        </div>
      </RepoCheck>
      <Show when={boardProblem()}><p class="problem" role="alert">{boardProblem()}</p></Show>

      <Show when={board() && running()}>
        <Controls board={board()!} running={running()!} busy={settingClock()} onClock={changeClock} onProblem={setBoardProblem} />
      </Show>
    </main>
  );
}
