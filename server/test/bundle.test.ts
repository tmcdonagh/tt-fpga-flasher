import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import { parseClockLimit } from '../../shared/clockLimit.ts';
import { readBundle } from '../src/bundle.ts';

const LOG = `Info: Estimated post-place max frequency for clock 'clk$SB_IO_IN_$glb_clk': 18.20 MHz (PASS at 12.00 MHz)
Info: Max frequency for clock 'clk$SB_IO_IN_$glb_clk': 18.20 MHz (PASS at 12.00 MHz)
Info: Max frequency for clock 'clk$SB_IO_IN_$glb_clk': 16.82 MHz (PASS at 12.00 MHz)
`;
const INFO = `project:
  title: "Silicon Guitar Pedal"   # Project title
  language: "Verilog"
  clock_hz: 24576000
  top_module: "tt_um_pedal"
`;
const BIN = new Uint8Array(104_090);
BIN.set([0xff, 0x00, 0x00, 0xff, 0x7e, 0xaa, 0x99, 0x7e]); // how every iCE40 bitstream begins

function zip(files: Record<string, string | Uint8Array>) {
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v])));
}
const good = { 'info.yaml': INFO, 'build/02-nextpnr.log': LOG, 'build/tt_um_pedal.bin': BIN };
const bad = { code: 'bad_bundle' };

describe('clock limit', () => {
  test('takes the last routed figure for clk', () => {
    expect(parseClockLimit(LOG)).toEqual({ kind: 'hz', hz: 16_820_000 });
  });
  test('ignores clocks that are not the project clock', () => {
    expect(parseClockLimit("Info: Max frequency for clock 'ui_in[0]$SB_IO_IN_$glb_clk': 14.78 MHz (PASS at 12.00 MHz)")).toEqual({ kind: 'none' });
    expect(parseClockLimit("Info: Max frequency for clock 'clk_div': 3.00 MHz (FAIL at 12.00 MHz)")).toEqual({ kind: 'none' });
  });
  test('understands a plain clk', () => {
    expect(parseClockLimit("Info: Max frequency for clock 'clk': 50.00 MHz (PASS at 12.00 MHz)")).toEqual({ kind: 'hz', hz: 50_000_000 });
  });
  test('a missing log means the build target', () => {
    expect(parseClockLimit(null)).toEqual({ kind: 'unknown', hz: 12_000_000 });
    expect(parseClockLimit('')).toEqual({ kind: 'unknown', hz: 12_000_000 });
  });
});

describe('reading the zip', () => {
  test('reads a Verilog project', () => {
    const b = readBundle(zip(good));
    expect(b.bin).toEqual(BIN);
    expect(b.sha256).toBe(createHash('sha256').update(BIN).digest('hex'));
    expect(b.info).toEqual({ title: 'Silicon Guitar Pedal', topModule: 'tt_um_pedal', clockHz: 24_576_000, clockFrom: 'info', limit: { kind: 'hz', hz: 16_820_000 } });
  });
  test('reads a Wokwi project, whose long id must not be rounded', () => {
    const b = readBundle(zip({
      'info.yaml': 'project:\n  wokwi_id: 477138947851131905\n  title: "LED loop"\n  language: "Wokwi"\n  clock_hz: 0\n',
      'build/02-nextpnr.log': LOG, 'build/tt_um_wokwi_477138947851131905.bin': BIN }));
    expect(b.info).toMatchObject({ topModule: 'tt_um_wokwi_477138947851131905', clockHz: 0, clockFrom: 'none' });
    expect(b.wokwiId).toBe('477138947851131905');
  });
  test('reads numbers with underscores, as the Tiny Tapeout tools do', () => {
    expect(readBundle(zip({ ...good, 'info.yaml': INFO.replace('24576000', '24_576_000') })).info.clockHz).toBe(24_576_000);
  });
  test('works without the log', () => {
    const { 'build/02-nextpnr.log': _, ...rest } = good;
    expect(readBundle(zip(rest)).info.limit).toEqual({ kind: 'unknown', hz: 12_000_000 });
  });
  test('ignores files it did not ask for, whatever they are called', () => {
    expect(readBundle(zip({ ...good, '../../etc/passwd': 'x', 'build/huge.json': new Uint8Array(9_000_000) })).bin).toEqual(BIN);
  });
  test.each([
    ['not a zip', strToU8('hello')],
    ['an empty file', new Uint8Array()],
    ['no info.yaml', zip({ 'build/tt_um_pedal.bin': BIN })],
    ['no bitstream', zip({ 'info.yaml': INFO })],
    ['an empty bitstream', zip({ ...good, 'build/tt_um_pedal.bin': new Uint8Array() })],
    ['an oversized bitstream', zip({ ...good, 'build/tt_um_pedal.bin': new Uint8Array(256 * 1024 + 1) })],
    ['something that is not a bitstream', zip({ ...good, 'build/tt_um_pedal.bin': new Uint8Array(104_090) })],
    ['an oversized log', zip({ ...good, 'build/02-nextpnr.log': new Uint8Array(5 * 1024 * 1024 + 1) })],
    ['a top_module with a path in it', zip({ ...good, 'info.yaml': INFO.replace('tt_um_pedal', '../tt_um_pedal') })],
    ['broken YAML', zip({ ...good, 'info.yaml': 'project: [' })],
    ['no project section', zip({ ...good, 'info.yaml': 'hello' })],
    ['YAML aliases', zip({ ...good, 'info.yaml': `x: &a [1]\ny: *a\n${INFO}` })],
  ])('refuses %s', (_, data) => {
    expect(() => readBundle(data)).toThrow(expect.objectContaining(bad));
  });
  test('refuses an entry bigger than it claims', () => {
    const data = zip(good);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let patched = 0;
    for (let i = 0; i < data.length - 4; i++) {
      // Central directory records: pretend the bitstream is 10 bytes long.
      if (view.getUint32(i, true) === 0x02014b50 && view.getUint32(i + 24, true) === BIN.length) { view.setUint32(i + 24, 10, true); patched++; }
    }
    expect(patched).toBe(1);
    expect(() => readBundle(data)).toThrow(expect.objectContaining(bad));
  });
  test('gives up on a zip bomb as soon as it passes the size it claimed', () => {
    const data = zip({ ...good, 'info.yaml': new Uint8Array(50_000_000) });
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < data.length - 4; i++) {
      if (view.getUint32(i, true) === 0x02014b50 && view.getUint32(i + 24, true) === 50_000_000) view.setUint32(i + 24, 1000, true);
    }
    const began = performance.now();
    expect(() => readBundle(data)).toThrow(expect.objectContaining(bad));
    expect(performance.now() - began).toBeLessThan(50);
  });
  test('refuses the same name twice, and zips with a crowd of files', () => {
    const twin = zip({ ...good, 'info.yamk': INFO });
    const at = Buffer.from(twin).lastIndexOf('info.yamk');
    twin[at + 8] = 'l'.charCodeAt(0);
    expect(() => readBundle(twin)).toThrow(expect.objectContaining(bad));
    const crowd = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`f${i}`, 'x']));
    expect(() => readBundle(zip({ ...good, ...crowd }))).toThrow(expect.objectContaining(bad));
  });
  test.each(['title: {toString: 1}', 'wokwi_id: {toString: 1}\n  language: Wokwi', 'clock_hz: {valueOf: 1, toString: 1}'])('odd values are a bad file, not a crash: %s', (line) => {
    let problem: unknown;
    try { readBundle(zip({ ...good, 'info.yaml': `project:\n  top_module: tt_um_pedal\n  ${line}\n` })); } catch (e) { problem = e; }
    if (problem) expect(problem).toMatchObject(bad);
  });
});
