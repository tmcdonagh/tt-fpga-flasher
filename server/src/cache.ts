import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, statfs, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { CommitStatus, DesignInfo } from '../../shared/types.ts';
import type { Bundle } from './bundle.ts';

export interface BundleKey { owner: string; repo: string; sha: string }

/** What is stored beside each bitstream. */
interface Card extends StoredDesign { sha256: string; storedAt: number }
export interface StoredDesign { owner: string; repo: string; commit: CommitStatus; info: DesignInfo; wokwiId?: string }

interface Entry { size: number; repo: string; storedAt: number }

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
  /** Least recently used first. */
  private readonly entries = new Map<string, Entry>();
  private total = 0;
  private queue: Promise<unknown>;

  constructor(private readonly opts: Options) {
    this.queue = this.start().catch((e) => console.error('Cache could not be opened:', e));
  }

  totalBytes() { return this.total; }

  get(key: BundleKey): Promise<Bundle | null> {
    return this.oneAtATime(() => this.read(nameOf(key)), null);
  }

  /** Stores a design that has passed every check; `commit` records that it did. */
  put(key: BundleKey, bundle: Bundle, commit: CommitStatus): Promise<void> {
    return this.oneAtATime(() => this.store(key, bundle, commit), undefined);
  }

  /** Saves a Wokwi answer after a retry, keeping the original commit, bitstream and age. */
  updateInfo(key: BundleKey, info: DesignInfo): Promise<void> {
    return this.oneAtATime(async () => {
      const name = nameOf(key);
      const bundle = await this.read(name);
      if (!bundle) return;
      const card = await this.card(name);
      await this.store(key, { ...bundle, info }, card.commit, card.storedAt);
    }, undefined);
  }

  /** The design of this repo that was stored last. */
  newestOf(owner: string, repo: string): Promise<StoredDesign | null> {
    return this.oneAtATime(async () => {
      const wanted = repoOf({ owner, repo });
      const [newest] = [...this.entries].filter(([, e]) => e.repo === wanted).sort(([, a], [, b]) => b.storedAt - a.storedAt);
      if (!newest) return null;
      const card = await this.card(newest[0]);
      return { owner: card.owner, repo: card.repo, commit: card.commit, info: card.info, ...(card.wokwiId && { wokwiId: card.wokwiId }) };
    }, null);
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

  private async card(name: string): Promise<Card> {
    const card = JSON.parse(await readFile(this.file(name, 'json'), 'utf8')) as Card;
    // Cards written by older versions did not say where their clock came from.
    if (card.info && card.info.clockFrom === undefined) card.info.clockFrom = card.info.clockHz > 0 ? 'info' : 'none';
    return card;
  }

  private async start() {
    await mkdir(this.opts.dir, { recursive: true });
    const files = new Set(await readdir(this.opts.dir));
    const kept: { name: string; entry: Entry; used: number }[] = [];
    for (const file of files) {
      const name = /^([0-9a-f]{64})\.(bin|json)$/.exec(file)?.[1];
      if (!name || !files.has(`${name}.bin`) || !files.has(`${name}.json`)) {
        if (name || file.endsWith('.tmp')) await rm(join(this.opts.dir, file), { force: true });
        continue;
      }
      if (file.endsWith('.bin')) continue;
      const [bin, json] = await Promise.all([stat(this.file(name, 'bin')), stat(this.file(name, 'json'))]);
      try {
        const card = await this.card(name);
        kept.push({ name, used: json.mtimeMs, entry: { size: onDisk(bin.size) + onDisk(json.size), repo: repoOf(card), storedAt: card.storedAt } });
      } catch {
        await this.remove(name);
      }
    }
    for (const { name, entry } of kept.sort((a, b) => a.used - b.used)) this.count(name, entry);
    await this.makeRoom(0);
  }

  private async read(name: string): Promise<Bundle | null> {
    const entry = this.entries.get(name);
    if (!entry) return null;
    try {
      const [bin, card] = await Promise.all([readFile(this.file(name, 'bin')), this.card(name)]);
      if (createHash('sha256').update(bin).digest('hex') !== card.sha256 || !card.info) throw new Error('checksum differs');
      this.count(name, entry);
      const now = new Date();
      await utimes(this.file(name, 'json'), now, now).catch(() => {});
      return { bin: new Uint8Array(bin), sha256: card.sha256, info: card.info, ...(card.wokwiId && { wokwiId: card.wokwiId }) };
    } catch (e) {
      console.error('Dropping a damaged cache entry:', e);
      await this.remove(name);
      return null;
    }
  }

  private async store(key: BundleKey, { bin, sha256, info, wokwiId }: Bundle, commit: CommitStatus, storedAt = Date.now()) {
    const name = nameOf(key);
    const card: Card = { owner: key.owner, repo: key.repo, commit, info, sha256, storedAt, ...(wokwiId && { wokwiId }) };
    const json = JSON.stringify(card);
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
      this.count(name, { size, repo: repoOf(key), storedAt });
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
  private count(name: string, entry: Entry) {
    this.total += entry.size - (this.entries.get(name)?.size ?? 0);
    this.entries.delete(name);
    this.entries.set(name, entry);
  }

  private async remove(name: string) {
    await rm(this.file(name, 'bin'), { force: true });
    await rm(this.file(name, 'json'), { force: true });
    this.total -= this.entries.get(name)?.size ?? 0;
    this.entries.delete(name);
  }
}

const repoOf = ({ owner, repo }: { owner: string; repo: string }) => `${owner}/${repo}`.toLowerCase();

function nameOf({ owner, repo, sha }: BundleKey) {
  return createHash('sha256').update(`${owner}/${repo}/${sha}`.toLowerCase()).digest('hex');
}
