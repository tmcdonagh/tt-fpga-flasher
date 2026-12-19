import { inflateRawSync } from 'node:zlib';

const END = 0x06054b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;
/** The FPGA Action's zip holds about a dozen files. */
const MAX_ENTRIES = 1000;

/**
 * Takes named files out of a zip made by a stranger. Work is bounded by the
 * limits given here, never by what the zip says about itself: unpacking stops
 * at the claimed size, and a name that appears twice is refused.
 */
export function unzipNamed(zip: Uint8Array, limits: Record<string, number>): Map<string, Uint8Array> {
  const data = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = findEnd(data);
  const count = data.readUInt16LE(end + 10);
  if (count > MAX_ENTRIES) throw new Error('too many files');

  const found = new Map<string, Uint8Array>();
  let at = data.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(at) !== ENTRY) throw new Error('bad file list');
    const nameLength = data.readUInt16LE(at + 28);
    const name = data.toString('utf8', at + 46, at + 46 + nameLength);
    if (Object.hasOwn(limits, name)) {
      if (found.has(name)) throw new Error('the same file twice');
      found.set(name, unpack(data, at, limits[name]!));
    }
    at += 46 + nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
  }
  return found;
}

/** The end record is followed only by an optional comment of at most 64 KB. */
function findEnd(data: Buffer) {
  for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 0xffff); at--) {
    if (data.readUInt32LE(at) === END) return at;
  }
  throw new Error('not a zip');
}

function unpack(data: Buffer, entry: number, maxBytes: number): Uint8Array {
  const method = data.readUInt16LE(entry + 10);
  const packedSize = data.readUInt32LE(entry + 20);
  const size = data.readUInt32LE(entry + 24);
  const local = data.readUInt32LE(entry + 42);
  // Packing never makes a file much larger, so a long packed part is a trick.
  if (size > maxBytes || packedSize > maxBytes + 1024) throw new Error('too big');
  if (data.readUInt32LE(local) !== LOCAL) throw new Error('bad file header');
  const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
  const packed = data.subarray(start, start + packedSize);
  if (packed.length !== packedSize) throw new Error('cut off');

  if (method !== 0 && method !== 8) throw new Error('unknown packing');
  const file = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: Math.max(1, size) });
  if (file.length !== size) throw new Error('wrong size');
  return new Uint8Array(file);
}
