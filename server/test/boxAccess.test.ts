import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Access } from '../src/box/access.ts';

vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:crypto')>();
  return { ...real, timingSafeEqual: vi.fn(real.timingSafeEqual) };
});

const OWNER = 'owner test code';
let dir: string;
let file: string;
let codes: string[];
let access: Access;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'box-access-'));
  file = join(dir, 'access.json');
  codes = ['first guest code', 'second guest code'];
  access = new Access({ file, ownerCode: OWNER, random: () => codes.shift()! });
  vi.mocked(timingSafeEqual).mockClear();
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('entering', () => {
  test('a right guest or owner code gives a cookie for that role', () => {
    const guest = access.enter('first guest code');
    const owner = access.enter(OWNER);
    expect(guest?.role).toBe('guest');
    expect(owner?.role).toBe('owner');
    expect(access.roleOf(guest?.cookie)).toBe('guest');
    expect(access.roleOf(owner?.cookie)).toBe('owner');
  });

  test('a wrong code or damaged cookie gives no access', () => {
    expect(access.enter('wrong')).toBeNull();
    expect(access.roleOf(undefined)).toBeNull();
    expect(access.roleOf('not a cookie')).toBeNull();
    expect(access.roleOf(access.enter(OWNER)!.cookie + 'x')).toBeNull();
  });

  test('code comparisons use timingSafeEqual', () => {
    access.enter('wrong');
    expect(vi.mocked(timingSafeEqual)).toHaveBeenCalled();
  });

  test('the normal guest code is 128 random bits in base64url', () => {
    const normal = new Access({ file: join(dir, 'normal.json'), ownerCode: OWNER });
    expect(normal.guestCode).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(Buffer.from(normal.guestCode, 'base64url')).toHaveLength(16);
  });

  test('a cookie does not contain either code', () => {
    const guest = access.enter(access.guestCode)!;
    const owner = access.enter(OWNER)!;
    for (const cookie of [guest.cookie, owner.cookie]) {
      expect(cookie).not.toContain(access.guestCode);
      expect(cookie).not.toContain(OWNER);
      expect(cookie).not.toContain(Buffer.from(access.guestCode).toString('base64url'));
    }
  });
});

describe('renewing and remembering', () => {
  test('renewal cuts off the old code and guest cookie but not the owner', () => {
    const oldCookie = access.enter(access.guestCode)!.cookie;
    const ownerCookie = access.enter(OWNER)!.cookie;
    let told = 0;
    access.onRenew(() => told++);
    expect(access.renewGuestCode()).toBe('second guest code');
    expect(told).toBe(1);
    expect(access.enter('first guest code')).toBeNull();
    expect(access.roleOf(oldCookie)).toBeNull();
    expect(access.roleOf(ownerCookie)).toBe('owner');
    expect(access.enter('second guest code')?.role).toBe('guest');
  });

  test('code, generation and locked survive a new Access on the same file', () => {
    access.renewGuestCode();
    access.locked = true;
    const cookie = access.enter(access.guestCode)!.cookie;
    const next = new Access({ file, ownerCode: OWNER, random: () => 'unused' });
    expect(next.guestCode).toBe('second guest code');
    expect(next.locked).toBe(true);
    expect(next.roleOf(cookie)).toBe('guest');
    expect(codes).toEqual([]);
  });

  test('the access file is private, including after a rewrite', () => {
    expect(statSync(file).mode & 0o777).toBe(0o600);
    access.locked = true;
    access.renewGuestCode();
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
