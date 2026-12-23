import { createMemo, createResource, createSignal, For, onCleanup, Show, type JSX } from 'solid-js';
import type { CommitStatus, RepoStatus } from '../../../shared/types.ts';
import type { Api } from './api.ts';
import { Examples, type ExampleGroup } from './Examples.tsx';
import { fpgaMessage, gdsMessage, type Message } from './messages.ts';

const LOOK_AGAIN_MS = 20_000;
const short = (sha: string) => sha.slice(0, 7);
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface RepoCheckValue {
  chosen: () => CommitStatus | null;
  status: () => RepoStatus | null;
}

/** The repo form and readiness checks shared by the USB flasher and the box. */
export function RepoCheck(props: {
  api: Pick<Api, 'repo' | 'examples'>;
  ref: (value: RepoCheckValue) => void;
  /** Shown as a menu instead of the server's plain list of examples. */
  exampleGroups?: ExampleGroup[] | undefined;
  children?: JSX.Element;
}) {
  const [link, setLink] = createSignal('');
  const [checking, setChecking] = createSignal(false);
  const [status, setStatus] = createSignal<RepoStatus | null>(null);
  const [repoProblem, setRepoProblem] = createSignal('');
  const [olderChosen, setOlderChosen] = createSignal('');
  const [examples] = createResource(() => props.exampleGroups ? [] : props.api.examples().catch(() => []));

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
  const pick = (example: string) => { setLink(example); void check(example); };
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
  props.ref({ chosen, status });

  return (
    <>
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
              <>{i() > 0 && ', '}<button type="button" class="plain" onClick={() => pick(example)}>{example}</button></>
            )}</For>
          </p>
        </Show>
      </form>
      <Show when={props.exampleGroups}>{(groups) => <Examples groups={groups()} onPick={pick} />}</Show>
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
        {props.children}
      </section>
    </>
  );
}

const MARKS = { ok: 'M3 9l4 4 8-9', bad: 'M4 4l10 10M14 4L4 14', wait: 'M4 9h10' };

export function Step(props: { message: Message; children?: JSX.Element }) {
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
