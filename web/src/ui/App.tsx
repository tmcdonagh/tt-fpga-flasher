import { createMemo, createResource, createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import type { CommitStatus, RepoStatus } from '../../../shared/types.ts';
import type { Board } from '../board/board.ts';
import type { Api } from './api.ts';
import { Controls, type Running } from './Controls.tsx';
import { fpgaMessage, gdsMessage, type Message } from './messages.ts';

export interface AppProps {
  api: Api;
  /** Asks the person for a board and connects to it; null in browsers without Web Serial. */
  connect: (() => Promise<Board>) | null;
}

const LOOK_AGAIN_MS = 20_000;
const short = (sha: string) => sha.slice(0, 7);
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function App(props: AppProps) {
  const [link, setLink] = createSignal('');
  const [checking, setChecking] = createSignal(false);
  const [status, setStatus] = createSignal<RepoStatus | null>(null);
  const [repoProblem, setRepoProblem] = createSignal('');
  const [olderChosen, setOlderChosen] = createSignal('');

  const [board, setBoard] = createSignal<Board | null>(null);
  const [connecting, setConnecting] = createSignal(false);
  const [isChip, setIsChip] = createSignal(false);
  const [boardProblem, setBoardProblem] = createSignal('');

  const [keep, setKeep] = createSignal(true);
  const [progress, setProgress] = createSignal<number | null>(null);
  const [settingClock, setSettingClock] = createSignal(false);
  const [running, setRunning] = createSignal<Running | null>(null);
  const [examples] = createResource(() => props.api.examples().catch(() => []));

  // --- The repo ---
  let asked = '';
  let question = 0;
  const check = async (wanted: string) => {
    const mine = ++question;
    asked = wanted;
    setChecking(true);
    setRepoProblem('');
    setOlderChosen('');
    setStatus(null);
    try {
      const answer = await props.api.repo(wanted);
      if (mine === question) setStatus(answer);
    } catch (e) {
      if (mine === question) setRepoProblem(text(e));
    } finally {
      if (mine === question) setChecking(false);
    }
  };
  const waiting = () => {
    const now = status()?.latest;
    return now?.gds.state === 'running' || now?.fpga.state === 'running';
  };
  const timer = setInterval(async () => {
    if (!waiting() || checking() || document.hidden) return;
    const mine = question;
    const answer = await props.api.repo(asked).catch(() => null); // A hiccup; the next round will do.
    if (answer && mine === question) setStatus(answer);
  }, LOOK_AGAIN_MS);
  onCleanup(() => clearInterval(timer));

  const repoUrl = () => `https://github.com/${status()!.owner}/${status()!.repo}`;
  /** The commit "Load" would use. An older one only after somebody chose it. */
  const chosen = createMemo<CommitStatus | null>(() => {
    const now = status();
    if (now?.latest.ready) return now.latest;
    return now?.olderReady && now.olderReady.sha === olderChosen() ? now.olderReady : null;
  });

  // --- The board ---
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
    const commit = chosen()!;
    const { owner, repo, design } = status()!;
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

      <form class="repo" onSubmit={(e) => { e.preventDefault(); void check(link()); }}>
        <label for="link">GitHub link of your project</label>
        <div class="row">
          <input id="link" value={link()} onInput={(e) => setLink(e.currentTarget.value)} autocomplete="off" spellcheck={false}
            placeholder="https://github.com/you/your-project" />
          <button type="submit">Check</button>
        </div>
        <Show when={examples()?.length}>
          <p class="quiet">Nothing of your own yet? Try{' '}
            <For each={examples()}>{(example, i) => (
              <>{i() > 0 && ', '}<button type="button" class="plain" onClick={() => { setLink(example); void check(example); }}>{example}</button></>
            )}</For>
          </p>
        </Show>
      </form>
      <Show when={repoProblem()}><p class="problem" role="alert">{repoProblem()}</p></Show>

      <section class="steps" aria-label="Ready to load?" aria-live="polite">
        <Show when={checking()}><p>Checking with GitHub…</p></Show>
        <Show when={status()}>{(now) => (
          <>
            <p class="about">
              <a href={repoUrl()} target="_blank" rel="noreferrer">{now().owner}/{now().repo}</a>
              <Show when={now().design}>{(design) => <strong>{design().title}</strong>}</Show>
            </p>
            <Show when={now().saved}><p class="note">GitHub isn't answering, so this is our own copy of the last commit that was ready.</p></Show>
            <Step message={gdsMessage(now().latest.gds, repoUrl())}>
              <span class="quiet">commit <code>{short(now().latest.sha)}</code></span>
              <Show when={now().latest.gds.viewerUrl}>{(url) => <a href={url()} target="_blank" rel="noreferrer">See the chip in 3D</a>}</Show>
            </Step>
            <Show when={now().latest.gds.state === 'passed'}>
              <p class="quiet aside">Working here is a good sign, not a guarantee. FPGA registers normally start at 0, but real silicon
                starts out random, so a design that forgets its reset can run on this board and still fail as a chip.</p>
            </Show>
            <Step message={fpgaMessage(now().latest.fpga, repoUrl())} />
            <Show when={now().olderReady}>{(older) => (
              <p class="note">
                <Show when={olderChosen() === older().sha} fallback={
                  <>An older commit is ready. <button type="button" onClick={() => setOlderChosen(older().sha)}>Use commit {short(older().sha)} instead</button></>
                }>Using the older commit <code>{short(older().sha)}</code>, not your newest one.</Show>
              </p>
            )}</Show>
          </>
        )}</Show>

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
          <button type="button" class="primary" disabled={!chosen() || !status()?.design || !board() || progress() !== null || settingClock()} onClick={load}>
            Load onto board
          </button>
          <Show when={progress() !== null}><progress max="1" value={progress()!} aria-label="Copying to the board" /></Show>
        </div>
      </section>
      <Show when={boardProblem()}><p class="problem" role="alert">{boardProblem()}</p></Show>

      <Show when={board() && running()}>
        <Controls board={board()!} running={running()!} busy={settingClock()} onClock={changeClock} onProblem={setBoardProblem} />
      </Show>
    </main>
  );
}

const MARKS = { ok: 'M3 9l4 4 8-9', bad: 'M4 4l10 10M14 4L4 14', wait: 'M4 9h10' };

function Step(props: { message: Message; children?: JSX.Element }) {
  return (
    <div class={`step ${props.message.tone}`}>
      <svg class="mark" viewBox="0 0 18 18" aria-hidden="true"><path d={MARKS[props.message.tone]} /></svg>
      <div class="step-body">
        <span>{props.message.text}</span>
        <Show when={props.message.link}>{(to) => <a href={to().url} target="_blank" rel="noreferrer">{to().text}</a>}</Show>
        {props.children}
      </div>
    </div>
  );
}
