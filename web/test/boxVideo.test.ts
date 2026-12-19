import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { BoxApi } from '../src/ui/boxApi';
import { connectCamera } from '../src/ui/boxVideo';

class FakePeer {
  iceGatheringState: RTCIceGatheringState = 'complete';
  connectionState: RTCPeerConnectionState = 'new';
  localDescription: RTCSessionDescription | null = null;
  onconnectionstatechange: (() => void) | null = null;
  ontrack: ((event: RTCTrackEvent) => void) | null = null;
  readonly addTransceiver = vi.fn();
  readonly createOffer = vi.fn(async () => ({ type: 'offer' as const, sdp: 'offer sdp' }));
  readonly setRemoteDescription = vi.fn(async () => {
    this.connectionState = 'connected';
    this.onconnectionstatechange?.();
  });
  readonly close = vi.fn(() => { this.connectionState = 'closed'; });
  private readonly listeners = new Set<() => void>();

  async setLocalDescription(offer: RTCSessionDescriptionInit) {
    this.localDescription = offer as RTCSessionDescription;
  }
  addEventListener(_name: string, listener: () => void) { this.listeners.add(listener); }
  removeEventListener(_name: string, listener: () => void) { this.listeners.delete(listener); }
  gathered() {
    this.iceGatheringState = 'complete';
    for (const listener of this.listeners) listener();
  }
}

let peer: FakePeer;
let api: BoxApi & { video: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
let video: HTMLVideoElement;
let lost: () => void;

beforeEach(() => {
  peer = new FakePeer();
  vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return peer; }));
  api = {
    video: vi.fn(async () => ({ id: 'session-1', sdp: 'answer sdp' })),
    end: vi.fn(async () => {}),
  } as unknown as BoxApi & { video: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
  video = { srcObject: null } as HTMLVideoElement;
  lost = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('WHEP sessions', () => {
  test('offers one recvonly video transceiver, sets the answer and deletes the session on close', async () => {
    const attempt = connectCamera({ api, stream: 'stream-1', video, onLost: lost });
    await attempt.finished;
    expect(peer.addTransceiver).toHaveBeenCalledWith('video', { direction: 'recvonly' });
    expect(api.video).toHaveBeenCalledWith('offer sdp', 'stream-1', expect.any(AbortSignal));
    expect(peer.setRemoteDescription).toHaveBeenCalledWith({ type: 'answer', sdp: 'answer sdp' });
    attempt.close();
    expect(peer.close).toHaveBeenCalled();
    expect(api.end).toHaveBeenCalledWith('session-1', 'stream-1');
    expect(video.srcObject).toBeNull();
  });

  test('waits for ICE for at most two seconds', async () => {
    vi.useFakeTimers();
    peer.iceGatheringState = 'gathering';
    const attempt = connectCamera({ api, stream: 'stream-1', video, onLost: lost });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.video).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1999);
    expect(api.video).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.video).toHaveBeenCalled();
    await attempt.finished;
    attempt.close();
  });

  test('a disconnected peer gets four seconds, but a reconnection cancels the loss', async () => {
    const attempt = connectCamera({ api, stream: 'stream-1', video, onLost: lost });
    await attempt.finished;
    vi.useFakeTimers();
    peer.connectionState = 'disconnected';
    peer.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(3999);
    expect(lost).not.toHaveBeenCalled();
    peer.connectionState = 'connected';
    peer.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(5000);
    expect(lost).not.toHaveBeenCalled();
    peer.connectionState = 'disconnected';
    peer.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(4000);
    expect(lost).toHaveBeenCalledTimes(1);
    attempt.close();
  });

  test('closing during an offer still deletes a session that arrives afterwards', async () => {
    let answer!: (value: { id: string; sdp: string }) => void;
    api.video.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    const attempt = connectCamera({ api, stream: 'stream-1', video, onLost: lost });
    await vi.waitFor(() => expect(api.video).toHaveBeenCalled());
    attempt.close();
    answer({ id: 'late-session', sdp: 'answer sdp' });
    await attempt.finished;
    expect(api.end).toHaveBeenCalledWith('late-session', 'stream-1');
    expect(peer.setRemoteDescription).not.toHaveBeenCalled();
  });
});
