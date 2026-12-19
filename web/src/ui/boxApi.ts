import type { BoxEvent, BoxView } from '../../../shared/types.ts';
import type { Api } from './api.ts';

export class BoxApiProblem extends Error {
  constructor(message: string, readonly status = 0) { super(message); }
}

export interface BoxApi extends Pick<Api, 'repo' | 'examples'> {
  view(): Promise<BoxView>;
  enter(code: string): Promise<{ role: 'owner' | 'guest' }>;
  load(owner: string, repo: string, sha: string): Promise<void>;
  clock(hz: number): Promise<void>;
  reset(): Promise<void>;
  step(): Promise<void>;
  code(): Promise<string>;
  renew(): Promise<string>;
  lock(on: boolean): Promise<void>;
  video(offer: string, stream: string, signal?: AbortSignal): Promise<{ id: string; sdp: string }>;
  end(id: string, stream: string): Promise<void>;
}

export interface BoxEventHandlers {
  state(state: BoxEvent, id: string): void;
  error(): void;
}

export type OpenBoxEvents = (handlers: BoxEventHandlers) => () => void;

async function ask(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (e) {
    if (init?.signal?.aborted) throw e;
    throw new BoxApiProblem("This page can't reach its server. Check your internet connection.");
  }
  if (res.ok) return res;
  const body = await res.json().catch(() => null) as { message?: string } | null;
  throw new BoxApiProblem(body?.message ?? 'Something went wrong on our side. Try again in a minute.', res.status);
}

export const boxApi: BoxApi = {
  repo: async (link) => (await ask(`/api/repo?link=${encodeURIComponent(link)}`)).json(),
  examples: async () => (await ask('/api/examples')).json(),
  view: async () => (await ask('/api/box')).json(),
  enter: async (code) => (await ask('/api/box/enter', json({ code }))).json(),
  load: async (owner, repo, sha) => { await ask('/api/box/load', json({ owner, repo, sha })); },
  clock: async (hz) => { await ask('/api/box/clock', json({ hz })); },
  reset: async () => { await ask('/api/box/reset', json({})); },
  step: async () => { await ask('/api/box/step', json({})); },
  code: async () => (await (await ask('/api/box/code')).json() as { code: string }).code,
  renew: async () => (await (await ask('/api/box/code/renew', json({}))).json() as { code: string }).code,
  lock: async (on) => { await ask('/api/box/lock', json({ on })); },
  video: async (offer, stream, signal) => {
    const res = await ask('/api/box/video', {
      method: 'POST', body: offer, signal,
      headers: { 'content-type': 'application/sdp', 'x-box-stream': stream },
    });
    const id = res.headers.get('location')?.split('/').at(-1);
    if (!id) throw new BoxApiProblem('The video server gave no session. Try again.');
    return { id, sdp: await res.text() };
  },
  end: async (id, stream) => {
    await ask(`/api/box/video/${encodeURIComponent(id)}`, { method: 'DELETE', headers: { 'x-box-stream': stream } });
  },
};

export function openBoxEvents(handlers: BoxEventHandlers): () => void {
  let events: EventSource;
  let again: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    events = new EventSource('/api/box/events');
    events.addEventListener('box', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as BoxEvent;
        handlers.state(data, (event as MessageEvent).lastEventId);
      } catch {
        // An incomplete event is followed by a complete one.
      }
    });
    events.onerror = () => {
      handlers.error();
      // The browser retries a lost connection, but gives up for good on an answer like 502.
      if (events.readyState === EventSource.CLOSED) again = setTimeout(open, 3000);
    };
  };
  open();
  return () => {
    clearTimeout(again);
    events.close();
  };
}

function json(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}
