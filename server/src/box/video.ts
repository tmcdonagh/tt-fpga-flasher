import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Role } from './access.ts';

interface Stream {
  role: Role | null;
  close: () => void;
}
interface Session {
  stream: string;
  address?: string;
}

export class VideoError extends Error {
  constructor(readonly kind: 'full' | 'closed' | 'unavailable', message: string) { super(message); }
}

/** WHEP sessions owned by SSE streams. The mediamtx address never leaves here. */
export class Video {
  private readonly streams = new Map<string, Stream>();
  private readonly sessions = new Map<string, Session>();
  /** Sessions that must end but that the video server hasn't confirmed ending. */
  private readonly ending = new Set<string>();
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: { url: string; file?: string; fetch?: typeof fetch }) {
    this.fetch = opts.fetch ?? fetch;
    // The video server keeps showing the room to viewers from before our restart.
    for (const address of this.saved()) void this.remove(address);
  }

  openStream(role: Role | null, close: () => void) {
    const id = randomUUID();
    this.streams.set(id, { role, close });
    return id;
  }

  hasStream(id: string | undefined, role: Role | null) {
    return !!id && this.streams.get(id)?.role === role;
  }

  closeStream(id: string) {
    const stream = this.streams.get(id);
    if (!stream) return;
    this.streams.delete(id);
    for (const [session, owned] of this.sessions) {
      if (owned.stream !== id) continue;
      this.sessions.delete(session);
      if (owned.address) void this.remove(owned.address);
    }
    stream.close();
  }

  closeGuests() {
    for (const [id, stream] of this.streams) if (stream.role === 'guest') this.closeStream(id);
  }

  async offer(streamId: string, sdp: string) {
    if (!this.streams.has(streamId)) throw new VideoError('closed', 'This live stream is no longer active.');
    const others = [...this.sessions.values()].filter((s) => s.stream !== streamId).length;
    if (others >= 20) throw new VideoError('full', 'All 20 video places are in use. Try again when someone leaves.');
    for (const [old, { stream }] of this.sessions) if (stream === streamId) this.end(old, streamId); // One each.
    const id = randomUUID();
    const owned: Session = { stream: streamId };
    this.sessions.set(id, owned);
    let address: string | undefined;
    try {
      const res = await this.fetch(this.opts.url, {
        method: 'POST', headers: { 'content-type': 'application/sdp' }, body: sdp, signal: AbortSignal.timeout(15_000),
      });
      if (res.status !== 201) {
        await res.body?.cancel().catch(() => {});
        throw new Error('WHEP refused');
      }
      const location = res.headers.get('location');
      if (!location) throw new Error('WHEP gave no session');
      address = new URL(location, this.opts.url).toString();
      const answer = await res.text();
      if (this.sessions.get(id) !== owned || !this.streams.has(streamId)) {
        void this.remove(address);
        throw new VideoError('closed', 'This live stream is no longer active.');
      }
      owned.address = address;
      this.save();
      return { id, sdp: answer };
    } catch (e) {
      this.sessions.delete(id);
      if (e instanceof VideoError) throw e;
      throw new VideoError('unavailable', "The camera isn't sending video right now. Trying again.");
    }
  }

  end(id: string, streamId: string) {
    const session = this.sessions.get(id);
    if (!session || session.stream !== streamId || !this.streams.has(streamId)) return false;
    this.sessions.delete(id);
    if (session.address) void this.remove(session.address);
    return true;
  }

  private async remove(address: string) {
    this.ending.add(address);
    this.save();
    for (let tries = 0; tries < 120; tries++) {
      try {
        const res = await this.fetch(address, { method: 'DELETE', signal: AbortSignal.timeout(5000) });
        await res.body?.cancel().catch(() => {});
        if (res.ok || res.status === 404) break;
      } catch {
        // Not reachable now; a viewer who was cut off must not stay because of that.
      }
      await new Promise((resolve) => setTimeout(resolve, 5000).unref());
    }
    this.ending.delete(address);
    this.save();
  }

  private saved(): string[] {
    if (!this.opts.file) return [];
    try {
      const all = JSON.parse(readFileSync(this.opts.file, 'utf8')) as unknown;
      return Array.isArray(all) ? all.filter((a) => typeof a === 'string') : [];
    } catch {
      return [];
    }
  }

  private save() {
    if (!this.opts.file) return;
    const all = [...this.ending, ...[...this.sessions.values()].flatMap((s) => s.address ?? [])];
    writeFileSync(this.opts.file, JSON.stringify(all), { mode: 0o600 });
  }
}
