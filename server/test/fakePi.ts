import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';

interface Peer { socket: Duplex; received: Buffer }

/** A small fpgas-tt stand-in, with the real fake board behind /serial. */
export class FakePi {
  url = '';
  kind: 'fpga' | 'other' | 'unknown' = 'fpga';
  enableGate?: Promise<void>;
  failNextEnable = false;
  dropOnEnable = false;
  loseEnableAnswer = false;
  healthRequests = 0;
  designRequests = 0;
  pinRequests = 0;
  loadHadSerial = false;
  readonly commands: string[] = [];
  readonly uploads: { name: string; file: Uint8Array }[] = [];
  readonly enableBodies: unknown[] = [];

  private readonly dir = mkdtempSync(join(tmpdir(), 'fake-pi-'));
  private readonly server: Server;
  private readonly peers = new Set<Peer>();
  private readonly connections = new Set<Duplex>();
  private child?: ChildProcessWithoutNullStreams;
  private present = false;
  private enabled: string | null = null;
  private port = 0;

  constructor() {
    this.startBoard();
    this.server = createServer((req, res) => void this.answer(req, res));
    this.server.on('connection', (socket) => {
      this.connections.add(socket);
      socket.on('close', () => this.connections.delete(socket));
    });
    this.server.on('upgrade', (req, socket) => this.upgrade(req, socket));
  }

  async start() {
    if (this.server.listening) return;
    await new Promise<void>((resolve) => this.server.listen(this.port, '127.0.0.1', resolve));
    const address = this.server.address();
    if (!address || typeof address === 'string') throw new Error('No test port');
    this.port = address.port;
    this.url = `http://127.0.0.1:${this.port}`;
  }

  async drop() {
    if (!this.server.listening) return;
    const closed = new Promise<void>((resolve) => this.server.close(() => resolve()));
    for (const socket of this.connections) socket.destroy();
    for (const peer of this.peers) peer.socket.destroy();
    this.peers.clear();
    await closed;
  }

  async restartBoard() {
    this.present = false;
    this.enabled = null;
    this.child?.kill();
    for (const peer of this.peers) {
      sendFrame(peer.socket, Buffer.from([0x03, 0xf3]), 0x8);
      peer.socket.end();
    }
    this.peers.clear();
    this.startBoard();
  }

  async stop() {
    await this.drop();
    this.child?.kill();
    rmSync(this.dir, { recursive: true, force: true });
  }

  private startBoard() {
    const options = { clock: 'steps', switches: 5 };
    this.child = spawn('python3', [join(import.meta.dirname, '../../web/test/fake_board.py'), this.dir, JSON.stringify(options)]);
    this.child.stdin.on('error', () => {});
    this.child.stderr.on('data', (data) => process.stderr.write(data));
    this.child.stdout.on('data', (data: Buffer) => {
      for (const peer of this.peers) sendFrame(peer.socket, data, 0x2);
    });
    this.present = true;
  }

  private async answer(req: IncomingMessage, res: ServerResponse) {
    const path = new URL(req.url ?? '/', 'http://test').pathname;
    if (req.method === 'GET' && path === '/health') {
      this.healthRequests++;
      return json(res, 200, { board: { present: this.present }, kind: this.kind });
    }
    if (req.method === 'GET' && path === '/designs') {
      this.designRequests++;
      return json(res, 200, { enabled: this.enabled, designs: [...new Set(this.uploads.map((upload) => upload.name))] });
    }
    if (req.method === 'POST' && path === '/bitstream') {
      if (this.peers.size) this.loadHadSerial = true;
      const parts = multipart(await body(req));
      this.uploads.push({ name: parts.name, file: parts.file });
      this.commands.push('upload');
      return json(res, 201, { name: parts.name, size: parts.file.length, evicted: [] });
    }
    const enable = /^\/designs\/([a-z0-9_]{1,40})\/enable$/.exec(path);
    if (req.method === 'POST' && enable) {
      const name = enable[1]!;
      if (this.peers.size) this.loadHadSerial = true;
      this.commands.push('enable');
      if (this.dropOnEnable) {
        this.dropOnEnable = false;
        req.socket.destroy();
        void this.drop();
        return;
      }
      if (this.enableGate) await this.enableGate;
      if (this.failNextEnable) {
        this.failNextEnable = false;
        return json(res, 502, { error: 'REPL task failed', detail: 'test failure' });
      }
      const data = JSON.parse((await body(req)).toString()) as unknown;
      this.enableBodies.push(data);
      this.enabled = name;
      if (this.loseEnableAnswer) {
        this.loseEnableAnswer = false;
        void this.drop();
        return;
      }
      return json(res, 200, { enabled: name, clock_hz: null });
    }
    json(res, 404, { error: 'not found' });
  }

  private upgrade(req: IncomingMessage, socket: Duplex) {
    if (req.url !== '/serial' || !req.headers['sec-websocket-key']) {
      socket.destroy();
      return;
    }
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    const peer: Peer = { socket, received: Buffer.alloc(0) };
    this.peers.add(peer);
    socket.on('close', () => this.peers.delete(peer));
    socket.on('error', () => this.peers.delete(peer));
    socket.on('data', (data: Buffer) => {
      peer.received = Buffer.concat([peer.received, data]);
      for (;;) {
        const frame = readFrame(peer.received);
        if (!frame) break;
        peer.received = peer.received.subarray(frame.bytes);
        if (frame.opcode === 0x8) {
          sendFrame(socket, frame.payload, 0x8);
          socket.end();
        } else if (frame.opcode === 0x9) {
          sendFrame(socket, frame.payload, 0xa);
        } else if (frame.opcode === 0x1 || frame.opcode === 0x2) {
          const text = frame.payload.toString();
          if (text.includes('_ff_pins()')) this.pinRequests++;
          if (text === 'tt.apply_configs = False\x04') this.commands.push('prepare');
          this.child?.stdin.write(frame.payload);
        }
      }
    });
    sendFrame(socket, Buffer.from(JSON.stringify({ event: 'board', present: this.present })), 0x1);
  }
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

async function body(req: IncomingMessage) {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > 1024 * 1024) throw new Error('Test request too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function multipart(data: Buffer) {
  const text = data.toString('latin1');
  const boundary = /--[^\r\n]+/.exec(text)?.[0];
  if (!boundary) throw new Error('No multipart boundary');
  let name = '';
  let file = new Uint8Array();
  for (const part of text.split(boundary)) {
    const split = part.indexOf('\r\n\r\n');
    if (split < 0) continue;
    const headers = part.slice(0, split);
    const content = part.slice(split + 4).replace(/\r\n$/, '');
    if (/name="name"/.test(headers)) name = content;
    if (/name="file"/.test(headers)) file = Uint8Array.from(Buffer.from(content, 'latin1'));
  }
  return { name, file };
}

function sendFrame(socket: Duplex, payload: Buffer, opcode: number) {
  if (socket.destroyed) return;
  let head: Buffer;
  if (payload.length < 126) {
    head = Buffer.from([0x80 | opcode, payload.length]);
  } else if (payload.length <= 0xffff) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(payload.length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([head, payload]));
}

function readFrame(data: Buffer): { opcode: number; payload: Buffer; bytes: number } | null {
  if (data.length < 2) return null;
  const opcode = data[0]! & 0x0f;
  const masked = (data[1]! & 0x80) !== 0;
  let length = data[1]! & 0x7f;
  let at = 2;
  if (length === 126) {
    if (data.length < 4) return null;
    length = data.readUInt16BE(2);
    at = 4;
  } else if (length === 127) {
    if (data.length < 10) return null;
    const big = data.readBigUInt64BE(2);
    if (big > 1024n * 1024n) throw new Error('Test WebSocket frame too large');
    length = Number(big);
    at = 10;
  }
  if (!masked || data.length < at + 4 + length) return null;
  const mask = data.subarray(at, at + 4);
  const payload = Buffer.from(data.subarray(at + 4, at + 4 + length));
  for (let i = 0; i < payload.length; i++) payload[i]! ^= mask[i % 4]!;
  return { opcode, payload, bytes: at + 4 + length };
}
