import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, statfs, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DesignInfo } from '../../shared/types.ts';
import type { Bundle } from './bundle.ts';

export interface BundleKey { owner: string; repo: string; sha: string }

interface Options {
  dir: string;
  /** Hard limit for everything stored. */
  maxBytes: number;
  /** Stop storing when the disk has less than this left. */
  minFreeBytes: number;
  freeBytes?: () => Promise<number>;
  write?: (file: string, data: string | Uint8Array) => Promise<void>;
}

/** What a file really takes up on disk. */
const onDisk = (bytes: number) => Math.ceil(bytes / 4096) * 4096;

/**
 * Keeps checked designs on disk, so a demo works when GitHub is down or has
 * deleted the file. Losing an entry is harmless, so every failure here is
 * logged and otherwise ignored.
 */
export class BundleCache {
  /** Size of each entry, least recently used first. */
  private readonly entries = new Map<string, number>();
  private total = 0;
  private queue: Promise<unknown>;

  constructor(private readonly opts: Options) {
    this.queue = this.start().catch((e) => console.error('Cache could not be opened:', e));
  }

  totalBytes() { return this.total; }

  get(key: BundleKey): Promise<Bundle | null> {
    return this.oneAtATime(() => this.read(nameOf(key)), null);
  }

  put(key: BundleKey, bundle: Bundle): Promise<void> {
    return this.oneAtATime(() => this.store(nameOf(key), bundle), undefined);
  }

  private oneAtATime<T>(work: () => Promise<T>, otherwise: T): Promise<T> {
    const result = this.queue.then(work).catch((e) => {
      console.error('Cache problem:', e);
      return otherwise;
    });
    this.queue = result;
    return result;
  }

  private file(name: string, end: 'bin' | 'json') { return join(this.opts.dir, `${name}.${end}`); }

  private async start() {
    await mkdir(this.opts.dir, { recursive: true });
    const files = new Set(await readdir(this.opts.dir));
    const kept: { name: string; size: number; used: number }[] = [];
    for (const file of files) {
      const name = /^([0-9a-f]{64})\.(bin|json)$/.exec(file)?.[1];
      if (!name || !files.has(`${name}.bin`) || !files.has(`${name}.json`)) {
        if (name || file.endsWith('.tmp')) await rm(join(this.opts.dir, file), { force: true });
        continue;
      }
      if (file.endsWith('.bin')) continue;
      const [bin, json] = await Promise.all([stat(this.file(name, 'bin')), stat(this.file(name, 'json'))]);
      kept.push({ name, size: onDisk(bin.size) + onDisk(json.size), used: json.mtimeMs });
    }
    for (const { name, size } of kept.sort((a, b) => a.used - b.used)) this.count(name, size);
    await this.makeRoom(0);
  }

  private async read(name: string): Promise<Bundle | null> {
    const size = this.entries.get(name);
    if (size === undefined) return null;
    try {
      const [bin, json] = await Promise.all([readFile(this.file(name, 'bin')), readFile(this.file(name, 'json'), 'utf8')]);
      const { sha256, info } = JSON.parse(json) as { sha256: string; info: DesignInfo };
      if (createHash('sha256').update(bin).digest('hex') !== sha256 || !info) throw new Error('checksum differs');
      this.count(name, size);
      const now = new Date();
      await utimes(this.file(name, 'json'), now, now).catch(() => {});
      return { bin: new Uint8Array(bin), sha256, info };
    } catch (e) {
      console.error('Dropping a damaged cache entry:', e);
      await this.remove(name);
      return null;
    }
  }

  private async store(name: string, { bin, sha256, info }: Bundle) {
    const json = JSON.stringify({ sha256, info });
    const size = onDisk(bin.length) + onDisk(Buffer.byteLength(json));
    if (size > this.opts.maxBytes) return;
    if (await this.free() < this.opts.minFreeBytes + size) return;
    await this.remove(name);
    await this.makeRoom(size);
    const write = this.opts.write ?? writeFile;
    const temporary = [`${this.file(name, 'bin')}.tmp`, `${this.file(name, 'json')}.tmp`] as const;
    try {
      await write(temporary[0], bin);
      await write(temporary[1], json);
      await rename(temporary[0], this.file(name, 'bin'));
      await rename(temporary[1], this.file(name, 'json'));
      this.count(name, size);
    } catch (e) {
      await this.remove(name);
      for (const file of temporary) await rm(file, { force: true });
      throw e;
    }
  }

  private async free() {
    if (this.opts.freeBytes) return this.opts.freeBytes();
    const disk = await statfs(this.opts.dir);
    return disk.bavail * disk.bsize;
  }

  private async makeRoom(size: number) {
    for (const oldest of [...this.entries.keys()]) {
      if (this.total + size <= this.opts.maxBytes) return;
      await this.remove(oldest);
    }
  }

  /** Records an entry as the most recently used one. */
  private count(name: string, size: number) {
    this.total += size - (this.entries.get(name) ?? 0);
    this.entries.delete(name);
    this.entries.set(name, size);
  }

  private async remove(name: string) {
    await rm(this.file(name, 'bin'), { force: true });
    await rm(this.file(name, 'json'), { force: true });
    this.total -= this.entries.get(name) ?? 0;
    this.entries.delete(name);
  }
}

function nameOf({ owner, repo, sha }: BundleKey) {
  return createHash('sha256').update(`${owner}/${repo}/${sha}`.toLowerCase()).digest('hex');
}
