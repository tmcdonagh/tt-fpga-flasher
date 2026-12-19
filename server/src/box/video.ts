import { randomUUID } from 'node:crypto';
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
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: { url: string; fetch?: typeof fetch }) {
    this.fetch = opts.fetch ?? fetch;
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
    if (this.sessions.size >= 20) throw new VideoError('full', 'All 20 video places are in use. Try again when someone leaves.');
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
    try {
      await this.fetch(address, { method: 'DELETE', signal: AbortSignal.timeout(5000) });
    } catch {
      // mediamtx also forgets a session whose WebRTC peer has gone.
    }
  }
}
