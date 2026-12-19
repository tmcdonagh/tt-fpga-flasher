import qrcode from 'qrcode-generator';
import { createEffect, createMemo, createSignal, Index, onCleanup, onMount, Show } from 'solid-js';
import type { BoxEvent } from '../../../shared/types.ts';
import { boxApi, BoxApiProblem, openBoxEvents, type BoxApi, type OpenBoxEvents } from './boxApi.ts';
import { connectCamera, type CameraAttempt, type ConnectCamera } from './boxVideo.ts';
import { clockNote, formatHz, parseHz } from './messages.ts';
import { RepoCheck, type RepoCheckValue } from './RepoCheck.tsx';

const BITS = [0, 1, 2, 3, 4, 5, 6, 7];
const WAITS = [1000, 2000, 4000, 8000];
const REPLACED = 'This code has been replaced. Scan the new one on the box.';
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

export interface BoxProps {
  api?: BoxApi;
  openEvents?: OpenBoxEvents;
  connectCamera?: ConnectCamera;
}

/** The phone page for the one walk-around box. */
export function Box(props: BoxProps) {
  const api = props.api ?? boxApi;
  const openEvents = props.openEvents ?? openBoxEvents;
  const openCamera = props.connectCamera ?? connectCamera;
  let repository!: RepoCheckValue;
  let video!: HTMLVideoElement;
  const [info, setInfo] = createSignal<Awaited<ReturnType<BoxApi['view']>> | null>(null);
  const [current, setCurrent] = createSignal<BoxEvent | null>(null);
  const [entryProblem, setEntryProblem] = createSignal('');
  const [problem, setProblem] = createSignal('');
  const [notConfigured, setNotConfigured] = createSignal(false);
  const [guestCode, setGuestCode] = createSignal('');
  const [loadingHere, setLoadingHere] = createSignal(false);
  const [acting, setActing] = createSignal(false);
  const [clockText, setClockText] = createSignal('');
  const [cameraProblem, setCameraProblem] = createSignal('Connecting to the camera…');

  const role = () => info()?.role ?? null;
  const online = () => current()?.online ?? info()?.online ?? false;
  const locked = () => current()?.locked ?? info()?.locked ?? false;
  const running = () => current()?.running ?? null;
  const canWatch = () => !!role() || !!info()?.public;
  const canControl = () => !!role() && (role() === 'owner' || !locked());
  const guestLink = () => `${window.location.origin}/box#${guestCode()}`;

  let closeEvents: (() => void) | undefined;
  let checkingEvents = false;
  let streamId = '';
  let camera: CameraAttempt | null = null;
  let cameraTimer: ReturnType<typeof setTimeout> | undefined;
  let cameraRetry = 0;
  let cameraGeneration = 0;
  let alive = true;

  const stopCamera = () => {
    cameraGeneration++;
    if (cameraTimer) clearTimeout(cameraTimer);
    cameraTimer = undefined;
    const old = camera;
    camera = null;
    old?.close();
    if (video) video.srcObject = null;
  };

  const beginCamera = async () => {
    if (!alive || camera || document.hidden || !canWatch() || !online() || !streamId || !video) return;
    const generation = cameraGeneration;
    setCameraProblem('Connecting to the camera…');
    const attempt = openCamera({
      api, stream: streamId, video,
      onLost: () => {
        if (camera !== attempt) return;
        stopCamera();
        scheduleCamera();
      },
    });
    camera = attempt;
    try {
      await attempt.finished;
      if (!alive || camera !== attempt || generation !== cameraGeneration) return;
      cameraRetry = 0;
      setCameraProblem('');
    } catch (e) {
      if (!alive || camera !== attempt || generation !== cameraGeneration) return;
      const message = text(e);
      stopCamera();
      setCameraProblem(message || 'Connecting to the camera…');
      scheduleCamera();
    }
  };

  function scheduleCamera() {
    if (!alive || camera || cameraTimer || document.hidden || !canWatch() || !online() || !streamId) return;
    const wait = WAITS[Math.min(cameraRetry, WAITS.length - 1)]!;
    cameraRetry++;
    cameraTimer = setTimeout(() => {
      cameraTimer = undefined;
      void beginCamera();
    }, wait);
  }

  const stopEvents = () => {
    closeEvents?.();
    closeEvents = undefined;
    streamId = '';
    stopCamera();
  };

  const eventsError = async () => {
    if (checkingEvents || !alive) return;
    checkingEvents = true;
    try {
      const answer = await api.view();
      if (!alive) return;
      setInfo(answer);
      if (!answer.role && !answer.public) {
        stopEvents();
        setCurrent(null);
        setEntryProblem(REPLACED);
      }
    } catch {
      // EventSource retries by itself; a short network problem must not wipe the page.
    } finally {
      checkingEvents = false;
    }
  };

  const startEvents = () => {
    if (closeEvents || !canWatch()) return;
    closeEvents = openEvents({
      error: () => { void eventsError(); },
      state: (next, id) => {
        if (!alive) return;
        const previous = current();
        setCurrent(next);
        setInfo((old) => old ? { ...old, online: next.online, locked: next.locked } : old);
        if (!next.online) {
          stopCamera();
          return;
        }
        if (id !== streamId) {
          const first = !streamId;
          streamId = id;
          stopCamera();
          if (first) {
            const generation = cameraGeneration;
            queueMicrotask(() => { if (generation === cameraGeneration) void beginCamera(); });
          } else {
            scheduleCamera();
          }
        } else if (previous && !previous.online) {
          scheduleCamera();
        } else if (!camera && !cameraTimer) {
          scheduleCamera();
        }
      },
    });
  };

  const refresh = async () => {
    try {
      const answer = await api.view();
      if (!alive) return;
      setInfo(answer);
      setNotConfigured(false);
      if (answer.role || answer.public) {
        startEvents();
        if (answer.role === 'owner' && !guestCode()) {
          const code = await api.code().catch(() => '');
          if (alive) setGuestCode(code);
        }
      } else {
        stopEvents();
        setCurrent(null);
      }
    } catch (e) {
      if (!alive) return;
      if (e instanceof BoxApiProblem && e.status === 404 || (e as { status?: number })?.status === 404) setNotConfigured(true);
      else setProblem(text(e));
    }
  };

  const enter = async () => {
    const code = window.location.hash.slice(1);
    if (!code) {
      await refresh();
      return;
    }
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    setEntryProblem('');
    try {
      await api.enter(code);
      await refresh();
    } catch (e) {
      setEntryProblem(text(e));
      if (!info()) await refresh();
    }
  };

  onMount(() => {
    void enter();
    const poll = setInterval(() => {
      if (!document.hidden && !canWatch()) void refresh();
    }, 10_000);
    const visible = () => {
      if (document.hidden) {
        stopCamera();
      } else if (canWatch()) {
        scheduleCamera();
      } else {
        void refresh();
      }
    };
    const hash = () => { void enter(); };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('hashchange', hash);
    onCleanup(() => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('hashchange', hash);
    });
  });
  onCleanup(() => {
    alive = false;
    stopEvents();
  });

  createEffect(() => {
    const hz = running()?.clock.setHz;
    if (hz !== undefined) setClockText(hz > 0 ? formatHz(hz) : '0');
  });

  const act = async (work: () => Promise<unknown>) => {
    setProblem('');
    setActing(true);
    try {
      await work();
    } catch (e) {
      setProblem(text(e));
    } finally {
      setActing(false);
    }
  };
  const load = () => act(async () => {
    const commit = repository.chosen();
    const status = repository.status();
    if (!commit || !status) return;
    setLoadingHere(true);
    try {
      await api.load(status.owner, status.repo, commit.sha);
    } finally {
      setLoadingHere(false);
    }
  });
  const setClock = (e: Event) => {
    e.preventDefault();
    const hz = parseHz(clockText());
    if (hz === null) {
      setProblem('Type a clock speed like 10 Hz, 1.5 kHz or 12 MHz, or 0 to stop it.');
      return;
    }
    void act(() => api.clock(hz));
  };
  const renew = () => act(async () => {
    if (!window.confirm('Everyone using the old code is cut off.')) return;
    setGuestCode(await api.renew());
  });
  const note = () => {
    const now = running();
    return now ? clockNote(now.wantHz, now.limit, now.clock.actualHz) : '';
  };
  const loadingTitle = () => current()?.loading?.title ?? (loadingHere() ? repository?.status()?.design?.title : undefined);

  return (
    <main class="box-page">
      <header class="box-heading">
        <div>
          <h1>{info()?.name ?? 'FPGA box'}</h1>
          <p class="box-online"><span aria-hidden="true">●</span> <span>{online() ? 'online' : 'offline'}</span></p>
        </div>
      </header>
      <Show when={notConfigured()}><p>No box is set up.</p></Show>
      <Show when={problem()}><p class="problem" role="alert">{problem()}</p></Show>
      <Show when={!canWatch() && !notConfigured()}>
        <p>{entryProblem() || 'Scan the code on the box to see it.'}</p>
      </Show>

      <Show when={canWatch() && current()}>
        <Show when={!online() && !current()!.problem}><p class="problem" role="status">The box is offline. Waiting for it to come back.</p></Show>
        <Show when={current()!.problem}><p class="problem" role="alert">{current()!.problem}</p></Show>
        <Show when={loadingTitle()}><p class="note" role="status">Loading {loadingTitle()}…</p></Show>

        {/* Hidden, not removed: a moment without Wi-Fi must not lose a link someone typed. */}
        <section class="box-watch" aria-label="Live box" hidden={!online()}>
          <div class="box-video">
            <video ref={video} autoplay muted playsinline aria-label="Live view of the box" />
            <Show when={cameraProblem()}><p class="box-camera-note" role="status" aria-live="polite">{cameraProblem()}</p></Show>
          </div>

          <Show when={running()}>{(now) => (
            <section class="controls box-running">
              <h2>Running: {now().title}</h2>
              <p class="quiet">
                <a href={`https://github.com/${now().repo}`} target="_blank" rel="noreferrer">{now().repo}</a>, commit{' '}
                <code>{now().sha.slice(0, 7)}</code> · {formatHz(now().clock.actualHz)}
              </p>
              <p class="quiet">It stays until the box is switched off.</p>
              <div class="pins">
                <div role="group" aria-label="Outputs" class="bits">
                  <span class="bits-name">Outputs</span>
                  <Index each={BITS}>{(bit) => {
                    const on = () => !!((current()?.pins?.outputs ?? 0) & (1 << bit()));
                    return <span class="led" classList={{ on: on() }} role="img" aria-label={`Output ${bit()}: ${on() ? 'on' : 'off'}`}>{bit()}</span>;
                  }}</Index>
                </div>
                <div role="group" aria-label="Switches on the board" class="bits">
                  <span class="bits-name">Switches on the board</span>
                  <Index each={BITS}>{(bit) => {
                    const on = () => !!((current()?.pins?.inputs ?? 0) & (1 << bit()));
                    return <span class="switch" classList={{ on: on() }} role="img" aria-label={`Switch ${bit()}: ${on() ? 'on' : 'off'}`}>{bit()}</span>;
                  }}</Index>
                </div>
              </div>
              <Show when={canControl()}>
                <div class="box-reset"><button type="button" disabled={acting()} onClick={() => void act(() => api.reset())}>Reset</button></div>
                <form class="clock" onSubmit={setClock}>
                  <label for="clock">Clock</label>
                  <input id="clock" value={clockText()} onInput={(e) => setClockText(e.currentTarget.value)} autocomplete="off" />
                  <button type="submit" disabled={acting()}>Set clock</button>
                </form>
                <Show when={note()}><p class="note">{note()}</p></Show>
              </Show>
            </section>
          )}</Show>

          <Show when={canControl()} fallback={<p class="note">{role() ? 'Only the owner can load designs right now.' : 'Scan the code on the box to load a design.'}</p>}>
            <RepoCheck api={api} ref={(value) => { repository = value; }}>
              <div class="load">
                <p class="quiet">Unplug anything wired to the board that isn't meant for this design. A new design can drive those pins.</p>
                <button type="button" class="primary" onClick={() => void load()}
                  disabled={!repository.chosen() || !repository.status()?.design || current()!.board !== 'ready' || !!current()!.loading || loadingHere() || acting()}>
                  Load onto the box
                </button>
              </div>
            </RepoCheck>
          </Show>
        </section>
      </Show>

      <Show when={role() === 'owner'}>
        <section class="controls box-owner" aria-label="Owner controls">
          <h2>Owner</h2>
          <Show when={guestCode()}>
            <Qr link={guestLink()} />
            <p class="box-link"><code>{guestLink()}</code></p>
          </Show>
          <div class="box-owner-actions">
            <button type="button" disabled={acting()} onClick={() => void renew()}>New code</button>
            <label class="check">
              <input type="checkbox" checked={locked()} disabled={acting()} onChange={(e) => void act(() => api.lock(e.currentTarget.checked))} />
              Only I can load
            </label>
          </div>
        </section>
      </Show>
    </main>
  );
}

function Qr(props: { link: string }) {
  const code = createMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(props.link);
    qr.make();
    const count = qr.getModuleCount();
    let path = '';
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) path += `M${col + 4} ${row + 4}h1v1h-1z`;
      }
    }
    return { path, size: count + 8 };
  });
  return (
    <svg class="box-qr" viewBox={`0 0 ${code().size} ${code().size}`} role="img" aria-label="QR code for guest access">
      <rect width="100%" height="100%" fill="#fff" />
      <path d={code().path} fill="#000" />
    </svg>
  );
}
