import type { BoxApi } from './boxApi.ts';

export interface CameraAttempt {
  finished: Promise<void>;
  close(): void;
}

export type ConnectCamera = (options: {
  api: BoxApi;
  stream: string;
  video: HTMLVideoElement;
  onLost: () => void;
}) => CameraAttempt;

/** One WHEP viewer. Closing is safe even while its offer is still in flight. */
export const connectCamera: ConnectCamera = ({ api, stream, video, onLost }) => {
  const peer = new RTCPeerConnection();
  const abort = new AbortController();
  let closed = false;
  let session = '';
  let ended = false;
  let disconnected: ReturnType<typeof setTimeout> | undefined;
  const remove = () => {
    if (!session || ended) return;
    ended = true;
    void api.end(session, stream).catch(() => {});
  };
  const close = () => {
    if (closed) return;
    closed = true;
    isConnected();
    abort.abort();
    if (disconnected) clearTimeout(disconnected);
    peer.onconnectionstatechange = null;
    peer.close();
    video.srcObject = null;
    remove();
  };
  peer.addTransceiver('video', { direction: 'recvonly' });
  peer.ontrack = (event) => {
    video.srcObject = event.streams[0] ?? new MediaStream([event.track]);
  };
  let isConnected!: () => void;
  const connected = new Promise<void>((resolve) => { isConnected = resolve; });
  peer.onconnectionstatechange = () => {
    if (closed) return;
    if (peer.connectionState === 'connected') {
      isConnected();
      if (disconnected) clearTimeout(disconnected);
      disconnected = undefined;
    } else if (peer.connectionState === 'disconnected') {
      if (!disconnected) disconnected = setTimeout(onLost, 4000);
    } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
      onLost();
    }
  };

  const finished = (async () => {
    try {
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await gathered(peer);
      if (closed) return;
      const answer = await api.video(peer.localDescription?.sdp ?? offer.sdp ?? '', stream, abort.signal);
      session = answer.id;
      if (closed) {
        remove();
        return;
      }
      await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      await connected;
    } catch (e) {
      if (!closed) throw e;
    }
  })();
  return { finished, close };
};

async function gathered(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') return;
  await new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const done = () => {
      clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => { if (peer.iceGatheringState === 'complete') done(); };
    timer = setTimeout(done, 2000);
    peer.addEventListener('icegatheringstatechange', check);
  });
}
