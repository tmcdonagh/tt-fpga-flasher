import { getCookie, setCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import type { Context, Hono } from 'hono';
import type { BoxView } from '../../../shared/types.ts';
import type { Flasher } from '../flasher.ts';
import { parseRepoRef } from '../repoRef.ts';
import type { Access, Role } from './access.ts';
import type { Box } from './box.ts';
import { VideoError, type Video } from './video.ts';

export type BoxController = Pick<Box, 'state' | 'watch' | 'load' | 'setClock' | 'reset' | 'step' | 'refreshOnline' | 'stop'>;

interface Options {
  name: string;
  box: BoxController;
  access: Access;
  video: Video;
  flasher: Flasher;
  public?: boolean;
}

const COOKIE = 'box_access';

export function addBoxRoutes(app: Hono, opts: Options) {
  const { box, access, video } = opts;
  const lockWatchers = new Set<() => void>();
  const roleOf = (c: Context) => access.roleOf(getCookie(c, COOKIE));
  const denied = (c: Context, status: 401 | 403, message: string) => c.json({ message }, status);
  const watcher = (c: Context) => {
    const role = roleOf(c);
    return role || opts.public ? { allowed: true, role } : { allowed: false, role };
  };
  const owner = (c: Context) => {
    const role = roleOf(c);
    if (!role) return denied(c, 401, 'Enter the code from the box.');
    if (role !== 'owner') return denied(c, 403, 'Only the owner can do that.');
    return null;
  };
  const controls = (c: Context) => {
    const role = roleOf(c);
    if (!role) return denied(c, 401, 'Enter the code from the box.');
    if (role === 'guest' && access.locked) return denied(c, 403, 'Only the owner can use the controls right now.');
    return null;
  };
  const streamFor = (c: Context, role: Role | null) => {
    const id = c.req.header('x-box-stream');
    if (!video.hasStream(id, role)) return denied(c, 403, 'This live stream is no longer active. Open it again.');
    return id!;
  };

  app.use('/api/box/*', async (c, next) => {
    if (!['GET', 'HEAD'].includes(c.req.method)) {
      const origin = c.req.header('origin');
      if (origin) {
        let other = '';
        try { other = new URL(origin).host; } catch {}
        if (!other || other !== new URL(c.req.url).host) return denied(c, 403, 'This request came from another site.');
      }
    }
    await next();
  });

  app.use('/api/box/*', bodyLimit({ maxSize: 128 * 1024, onError: (c) => c.json({ message: 'That is too much to send.' }, 413) }));

  app.get('/api/box', async (c) => {
    await box.refreshOnline();
    return c.json({
      name: opts.name, online: box.state.online, role: roleOf(c), public: !!opts.public, locked: access.locked,
    } satisfies BoxView);
  });

  app.post('/api/box/enter', async (c) => {
    const body = await json(c);
    const entered = typeof body?.code === 'string' ? access.enter(body.code) : null;
    if (!entered) return denied(c, 401, 'This code has been replaced. Scan the new one on the box.');
    // The owner checking the guests' code stays the owner.
    if (entered.role === 'guest' && roleOf(c) === 'owner') return c.json({ role: 'owner' });
    setCookie(c, COOKIE, entered.cookie, { httpOnly: true, secure: true, sameSite: 'Strict', path: '/', maxAge: 30 * 24 * 3600 });
    return c.json({ role: entered.role });
  });

  app.get('/api/box/events', (c) => {
    const who = watcher(c);
    if (!who.allowed) return denied(c, 401, 'Enter the code from the box.');
    c.header('x-accel-buffering', 'no');
    c.header('content-encoding', 'identity');
    const response = streamSSE(c, async (stream) => {
      let unwatch = () => {};
      let tellLock = () => {};
      let keepalive: ReturnType<typeof setInterval> | undefined;
      let finished = false;
      let done!: () => void;
      const closed = new Promise<void>((resolve) => { done = resolve; });
      const id = video.openStream(who.role, () => stream.abort());
      const cleanup = () => {
        if (finished) return;
        finished = true;
        unwatch();
        lockWatchers.delete(tellLock);
        if (keepalive) clearInterval(keepalive);
        video.closeStream(id);
        done();
      };
      stream.onAbort(cleanup);
      c.req.raw.signal.addEventListener('abort', () => stream.abort(), { once: true });
      let writing = false;
      let newer = false;
      // A phone that reads slowly gets the latest state, not a growing pile of old ones.
      const send = async () => {
        newer = true;
        if (writing) return;
        writing = true;
        while (newer && !finished) {
          newer = false;
          await stream.writeSSE({ id, event: 'box', retry: 2000, data: JSON.stringify({ ...box.state, locked: access.locked }) });
        }
        writing = false;
      };
      tellLock = () => { void send(); };
      lockWatchers.add(tellLock);
      unwatch = box.watch(tellLock);
      keepalive = setInterval(() => { void stream.write(': keep-alive\n\n'); }, 15_000);
      keepalive.unref();
      await closed;
      cleanup();
    });
    response.headers.set('cache-control', 'no-cache, no-transform');
    return response;
  });

  app.post('/api/box/video', async (c) => {
    const who = watcher(c);
    if (!who.allowed) return denied(c, 401, 'Enter the code from the box.');
    const stream = streamFor(c, who.role);
    if (stream instanceof Response) return stream;
    if (c.req.header('content-type')?.split(';')[0] !== 'application/sdp') return c.json({ message: 'Send an SDP offer.' }, 400);
    const sdp = await c.req.text();
    if (!sdp.trim() || sdp.length > 128 * 1024) return c.json({ message: 'That SDP offer is not usable.' }, 400);
    try {
      const answer = await video.offer(stream, sdp);
      return c.body(answer.sdp, 201, { 'content-type': 'application/sdp', location: `/api/box/video/${answer.id}` });
    } catch (e) {
      if (e instanceof VideoError && e.kind === 'full') return c.json({ message: e.message }, 503);
      if (e instanceof VideoError && e.kind === 'closed') return c.json({ message: e.message }, 409);
      return c.json({ message: "The camera isn't sending video right now. Trying again." }, 502);
    }
  });

  app.delete('/api/box/video/:id', (c) => {
    const who = watcher(c);
    if (!who.allowed) return denied(c, 401, 'Enter the code from the box.');
    const stream = streamFor(c, who.role);
    if (stream instanceof Response) return stream;
    if (!video.end(c.req.param('id'), stream)) return c.json({ message: 'That video session has already ended.' }, 404);
    return c.body(null, 204);
  });

  app.post('/api/box/load', async (c) => {
    const refused = controls(c);
    if (refused) return refused;
    const body = await json(c);
    const ref = parseRepoRef(`${String(body?.owner ?? '')}/${String(body?.repo ?? '')}`);
    const sha = body?.sha;
    if ('error' in ref || typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) {
      return c.json({ message: "That isn't a commit of a GitHub repo." }, 400);
    }
    const bundle = await opts.flasher.bundle(ref.owner, ref.repo, sha);
    try {
      await box.load({ ...bundle, repo: `${ref.owner}/${ref.repo}`, sha });
      return c.json({ ok: true });
    } catch (e) {
      return boxProblem(c, e);
    }
  });

  app.post('/api/box/clock', async (c) => {
    const refused = controls(c);
    if (refused) return refused;
    const body = await json(c);
    if (typeof body?.hz !== 'number' || !Number.isFinite(body.hz) || body.hz < 0 || body.hz > 200_000_000) {
      return c.json({ message: 'Choose a clock speed.' }, 400);
    }
    try {
      await box.setClock(body.hz);
      return c.json({ ok: true });
    } catch (e) {
      return boxProblem(c, e);
    }
  });

  for (const what of ['reset', 'step'] as const) app.post(`/api/box/${what}`, async (c) => {
    const refused = controls(c);
    if (refused) return refused;
    try {
      await box[what]();
      return c.json({ ok: true });
    } catch (e) {
      return boxProblem(c, e);
    }
  });

  app.get('/api/box/code', (c) => {
    const refused = owner(c);
    return refused ?? c.json({ code: access.guestCode });
  });

  app.post('/api/box/code/renew', (c) => {
    const refused = owner(c);
    if (refused) return refused;
    return c.json({ code: access.renewGuestCode() });
  });

  app.post('/api/box/lock', async (c) => {
    const refused = owner(c);
    if (refused) return refused;
    const body = await json(c);
    if (typeof body?.on !== 'boolean') return c.json({ message: 'Say whether the controls are locked.' }, 400);
    access.locked = body.on;
    for (const tell of lockWatchers) tell();
    return c.json({ locked: access.locked });
  });

  access.onRenew(() => video.closeGuests());
}

async function json(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json() as unknown;
    return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function boxProblem(c: Context, e: unknown) {
  const message = e instanceof Error ? e.message : 'The box could not do that. Try again.';
  return c.json({ message }, /^(Loading|No design)/.test(message) ? 409 : 502);
}
