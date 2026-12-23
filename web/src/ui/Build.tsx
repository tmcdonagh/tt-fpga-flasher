import { createSignal, For, onCleanup, Show } from 'solid-js';
import type { DesignInfo } from '../../../shared/types.ts';
import { BuildProblem, type Builder, type BuildStep, type Built } from '../build/builder.ts';
import { findTop } from '../build/design.ts';
import cells from '../build/tt/cells.v?raw';
import starter from '../build/starter.v?raw';
import type { Api } from './api.ts';
import { BoardLoad, BoardRunning } from './BoardPanel.tsx';
import { createBoardSession, type Connect } from './boardSession.ts';
import { UNITS } from './ClockForm.tsx';
import type { Message } from './messages.ts';
import { Step } from './RepoCheck.tsx';

interface Ready extends Built {
  title: string;
  from: string;
  clockHz: number;
  clockFrom: DesignInfo['clockFrom'];
}

const percent = (fraction: number) => `${Math.floor(fraction * 100)}%`;

function stepMessage(step: 'ask' | BuildStep, fraction?: number): Message {
  switch (step) {
    case 'ask': return { tone: 'wait', text: 'Getting the project from Wokwi…' };
    case 'fetch': return { tone: 'wait', text: `Getting the build tools ready… ${fraction ? percent(fraction) : ''}` };
    case 'synth': return { tone: 'wait', text: 'Turning the design into gates…' };
    case 'place': return { tone: 'wait', text: 'Placing the gates on the FPGA and connecting them…' };
  }
}

function builtMessage({ seconds, cells }: Built): Message {
  const time = seconds < 1.5 ? 'a second' : `${Math.round(seconds)} seconds`;
  const size = cells ? `. It uses ${cells.used} of the FPGA's ${cells.of} logic cells` : '';
  return { tone: 'ok', text: `Built in ${time}${size}` };
}

/** Builds a Wokwi project or Verilog inside the browser, then loads it over USB. */
export function Build(props: { api: Pick<Api, 'wokwi'>; builder: Pick<Builder, 'build' | 'stop'>; connect: Connect }) {
  const session = createBoardSession(() => props.connect);
  const [source, setSource] = createSignal<'wokwi' | 'verilog'>('wokwi');
  const [link, setLink] = createSignal('');
  const [verilog, setVerilog] = createSignal(starter);
  const [amount, setAmount] = createSignal('10');
  const [unit, setUnit] = createSignal(1e6);
  const [message, setMessage] = createSignal<Message | null>(null);
  const [building, setBuilding] = createSignal(false);
  const [ready, setReady] = createSignal<Ready | null>(null);
  const [problem, setProblem] = createSignal<{ text: string; details: string } | null>(null);

  let attempt = 0;
  const stop = () => {
    attempt++;
    props.builder.stop();
    setBuilding(false);
    setMessage(null);
  };
  onCleanup(stop);
  /** What was built no longer matches what is on the page. */
  const changed = () => {
    if (building()) stop();
    setReady(null);
    setMessage(null);
    setProblem(null);
  };

  const fromWokwi = async () => {
    setMessage(stepMessage('ask'));
    const { id, verilog, clockHz, clockFrom } = await props.api.wokwi(link());
    const top = `tt_um_wokwi_${id}`;
    return { top, sources: { [`${top}.v`]: verilog, 'cells.v': cells }, title: `Wokwi project ${id}`, from: `wokwi.com/projects/${id}`, clockHz, clockFrom };
  };
  const fromVerilog = async () => {
    const found = findTop(verilog());
    if ('problem' in found) throw new BuildProblem(found.problem);
    const clockHz = Math.round(Number(amount()) * unit());
    if (!Number.isFinite(clockHz) || clockHz < 0) throw new BuildProblem('Type a clock speed, like 10.');
    return { top: found.top, sources: { 'design.v': verilog() }, title: found.top, from: 'Your Verilog',
      clockHz, clockFrom: clockHz > 0 ? 'info' as const : 'none' as const };
  };
  const build = async (e: Event) => {
    e.preventDefault();
    changed();
    const mine = ++attempt;
    const current = () => mine === attempt;
    setBuilding(true);
    try {
      const { top, sources, ...about } = await (source() === 'wokwi' ? fromWokwi() : fromVerilog());
      if (!current()) return;
      const built = await props.builder.build(sources, top, (step, fraction) => { if (current()) setMessage(stepMessage(step, fraction)); });
      if (!built || !current()) return;
      setReady({ ...built, ...about });
      setMessage(builtMessage(built));
    } catch (e) {
      if (!current()) return;
      setMessage(null);
      setProblem({ text: e instanceof Error ? e.message : String(e), details: e instanceof BuildProblem ? e.details : '' });
    } finally {
      if (current()) setBuilding(false);
    }
  };

  return (
    <main>
      <header>
        <h1>Build in your browser</h1>
        <p>Run a Wokwi project or Verilog on the Tiny Tapeout FPGA board, without GitHub. This page is still being tested;{' '}
          <a href="/">the flasher for GitHub projects is here</a>.</p>
      </header>

      <form class="repo" onSubmit={build}>
        <div class="sources" role="radiogroup" aria-label="What to build">
          <For each={[['wokwi', 'Wokwi project'], ['verilog', 'Verilog']] as const}>{([value, name]) => (
            <label class="check"><input type="radio" name="source" checked={source() === value} onChange={() => { setSource(value); changed(); }} />{name}</label>
          )}</For>
        </div>
        <Show when={source() === 'wokwi'} fallback={
          <>
            <label for="verilog">Your Verilog</label>
            <textarea id="verilog" rows="18" spellcheck={false} autocomplete="off" value={verilog()}
              onInput={(e) => { setVerilog(e.currentTarget.value); changed(); }} />
            <p class="quiet">Put all modules here together. The main one needs Tiny Tapeout's inputs and outputs, and a name that starts with tt_um_.</p>
            <div class="clock">
              <label for="design-clock">Clock</label>
              <span class="clock-speed">
                <input id="design-clock" type="number" inputMode="decimal" min="0" step="any" autocomplete="off" value={amount()}
                  onInput={(e) => { setAmount(e.currentTarget.value); changed(); }} />
                <select aria-label="Clock unit" onChange={(e) => { setUnit(Number(e.currentTarget.value)); changed(); }}>
                  <For each={UNITS}>{([name, size]) => <option value={size} selected={unit() === size}>{name}</option>}</For>
                </select>
              </span>
            </div>
          </>
        }>
          <label for="link">Link of your Wokwi project</label>
          <div class="row">
            <input id="link" value={link()} autocomplete="off" spellcheck={false} placeholder="https://wokwi.com/projects/478982932458958849"
              onInput={(e) => { setLink(e.currentTarget.value); changed(); }} />
          </div>
          <p class="quiet">Save it in Wokwi first. After a change, save again and press Build again.</p>
        </Show>
        <div class="build">
          <button type="submit" class="primary" disabled={building()}>Build</button>
          <Show when={building()}><button type="button" onClick={stop}>Stop</button></Show>
          <span class="quiet">The first build downloads 24 MB of tools, which your browser keeps.</span>
        </div>
      </form>

      <section class="steps" aria-label="Ready to load?">
        <div aria-live="polite">
          <Step message={message() ?? { tone: 'wait', text: 'Nothing built yet' }} />
          <Show when={ready()}>
            <p class="quiet aside">This shows how the design behaves on an FPGA. Before it can become a chip, Tiny Tapeout's GDS action has to check it too.</p>
          </Show>
        </div>
        <Show when={problem()}>{(p) => (
          <div class="problem" role="alert">
            <p>{p().text}</p>
            <Show when={p().details}><pre>{p().details}</pre></Show>
          </div>
        )}</Show>
        <BoardLoad session={session} ready={!!ready()} keepAtFirst={false} design={async () => ({ ...ready()!, sha: null })} />
      </section>
      <BoardRunning session={session} />
      <p class="quiet">Built with Yosys, nextpnr and IceStorm. <a href="/licenses.txt">Licenses</a></p>
    </main>
  );
}
