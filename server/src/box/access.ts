import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type Role = 'owner' | 'guest';

interface Saved {
  guestCode: string;
  generation: number;
  locked: boolean;
}

/** Guest codes and signed cookies. Only the current guest code is kept. */
export class Access {
  readonly guestCode: string;
  private generation: number;
  private isLocked: boolean;
  private readonly listeners: (() => void)[] = [];
  private readonly random: () => string;

  constructor(private readonly opts: { file: string; ownerCode: string; random?: () => string }) {
    this.random = opts.random ?? (() => randomBytes(16).toString('base64url'));
    let saved: Saved | undefined;
    try {
      saved = JSON.parse(readFileSync(opts.file, 'utf8')) as Saved;
      if (typeof saved.guestCode !== 'string' || !Number.isSafeInteger(saved.generation) || saved.generation < 1 || typeof saved.locked !== 'boolean') {
        throw new Error('bad access file');
      }
      chmodSync(opts.file, 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('The box access file could not be read.');
      saved = { guestCode: this.random(), generation: 1, locked: false };
      this.write(saved);
    }
    this.guestCode = saved.guestCode;
    this.generation = saved.generation;
    this.isLocked = saved.locked;
  }

  enter(code: string): { role: Role; cookie: string } | null {
    const role: Role | null = same(code, this.opts.ownerCode) ? 'owner' : same(code, this.guestCode) ? 'guest' : null;
    return role && { role, cookie: this.cookie(role) };
  }

  roleOf(cookie: string | undefined): Role | null {
    if (!cookie) return null;
    for (const role of ['owner', 'guest'] as const) {
      if (same(cookie, this.cookie(role))) return role;
    }
    return null;
  }

  renewGuestCode(): string {
    const code = this.random();
    (this as { guestCode: string }).guestCode = code;
    this.generation++;
    this.save();
    for (const tell of this.listeners) tell();
    return code;
  }

  get locked() { return this.isLocked; }
  set locked(on: boolean) {
    this.isLocked = on;
    this.save();
  }

  onRenew(tell: () => void) { this.listeners.push(tell); }

  private cookie(role: Role) {
    const generation = role === 'owner' ? 0 : this.generation;
    const body = `${role}.${generation}`;
    const signature = createHmac('sha256', this.opts.ownerCode).update(body).digest('base64url');
    return `${body}.${signature}`;
  }

  private save() {
    this.write({ guestCode: this.guestCode, generation: this.generation, locked: this.isLocked });
  }

  private write(saved: Saved) {
    mkdirSync(dirname(this.opts.file), { recursive: true });
    // Renamed into place, so losing power halfway can't leave half a file.
    const part = `${this.opts.file}.part`;
    writeFileSync(part, JSON.stringify(saved), { mode: 0o600, flush: true });
    renameSync(part, this.opts.file);
  }
}

/** Hashing keeps the lengths equal without revealing either value. */
function same(a: string, b: string) {
  const left = createHash('sha256').update(a).digest();
  const right = createHash('sha256').update(b).digest();
  return timingSafeEqual(left, right);
}
