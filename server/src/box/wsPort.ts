/** The small part of Web Serial that RawRepl uses, over Carl's /serial socket. */
export function wsPort(url: string): SerialPort {
  let socket: WebSocket | undefined;
  let readable: ReadableStream<Uint8Array> | null = null;
  let writable: WritableStream<Uint8Array> | null = null;
  let incoming: ReadableStreamController<Uint8Array> | undefined;

  const port = {
    async open() {
      if (socket) throw new Error('The serial connection is already open.');
      readable = new ReadableStream({
        start(controller) { incoming = controller; },
        cancel() { incoming = undefined; },
      });
      writable = new WritableStream({
        write(chunk) {
          if (socket?.readyState !== WebSocket.OPEN) throw new Error('The serial connection is closed.');
          socket.send(chunk);
        },
      });
      const ws = new WebSocket(url);
      socket = ws;
      ws.binaryType = 'arraybuffer';
      ws.addEventListener('message', (event) => {
        if (event.data instanceof ArrayBuffer) incoming?.enqueue(new Uint8Array(event.data));
      });
      const failed = () => {
        try { incoming?.error(new Error('The serial connection was lost.')); } catch {}
      };
      ws.addEventListener('error', failed);
      ws.addEventListener('close', failed);
      await new Promise<void>((resolve, reject) => {
        const tooLong = setTimeout(() => {
          ws.close();
          reject(new Error('The serial connection could not be opened.'));
        }, 10_000);
        ws.addEventListener('open', () => { clearTimeout(tooLong); resolve(); }, { once: true });
        ws.addEventListener('close', () => clearTimeout(tooLong), { once: true });
        ws.addEventListener('error', () => reject(new Error('The serial connection could not be opened.')), { once: true });
        ws.addEventListener('close', () => reject(new Error('The serial connection could not be opened.')), { once: true });
      });
    },
    async close() {
      const ws = socket;
      socket = undefined;
      incoming = undefined;
      readable = writable = null;
      if (!ws || ws.readyState === WebSocket.CLOSED) return;
      const closed = new Promise<void>((resolve) => ws.addEventListener('close', () => resolve(), { once: true }));
      try { ws.close(); } catch { return; }
      await closed;
    },
    get readable() { return readable; },
    get writable() { return writable; },
  };
  return port as unknown as SerialPort;
}
