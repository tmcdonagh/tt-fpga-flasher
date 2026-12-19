import { expect, test } from 'vitest';
import type { FpgaStatus, GdsStatus } from '../../shared/types';
import { clockNote, formatHz, fpgaMessage, gdsMessage, parseHz } from '../src/ui/messages';

const REPO = 'https://github.com/a/b';
const gds = (o: Partial<GdsStatus>): GdsStatus => ({ state: 'passed', failedJobs: [], runUrl: `${REPO}/actions/runs/1`, viewerUrl: null, ...o });
const fpga = (state: FpgaStatus['state']): FpgaStatus => ({ state, runUrl: `${REPO}/actions/runs/2`, workflowUrl: `${REPO}/actions/workflows/fpga.yaml` });

test('every GDS state has its own words and, unless it passed, a link', () => {
  const all = (['missing', 'never_run', 'running', 'failed', 'passed'] as const).map((state) => gdsMessage(gds({ state, failedJobs: state === 'failed' ? ['gl_test'] : [] }), REPO));
  expect(new Set(all.map((m) => m.text)).size).toBe(5);
  expect(all.map((m) => m.tone)).toEqual(['bad', 'bad', 'wait', 'bad', 'ok']);
  for (const m of all.slice(0, 4)) expect(m.link?.url).toMatch(/^https:\/\/github\.com\//);
  expect(all[3]!.text).toContain('gl_test');
});
test('every FPGA state has its own words, and the fixable ones open the Run button page', () => {
  const states = ['missing', 'never_run', 'running', 'failed', 'expired', 'passed'] as const;
  const all = states.map((s) => fpgaMessage(fpga(s), REPO));
  expect(new Set(all.map((m) => m.text)).size).toBe(6);
  for (const i of [1, 4]) expect(all[i]!.link).toEqual({ text: 'Open the Run button on GitHub', url: `${REPO}/actions/workflows/fpga.yaml` });
  expect(all[3]!.link?.url).toBe(`${REPO}/actions/runs/2`);
});
test('frequencies read naturally', () => {
  expect([0, 1, 10, 1500, 12_000_000, 24_576_000, 16_625_000].map((h) => formatHz(h))).toEqual(
    ['stopped', '1 Hz', '10 Hz', '1.5 kHz', '12 MHz', '24.576 MHz', '16.625 MHz']);
});
test('typed frequencies are understood', () => {
  expect(['10', '10 Hz', '1.5k', '12 MHz', '12mhz', '0', ' 25 M '].map(parseHz)).toEqual([10, 10, 1500, 12e6, 12e6, 0, 25e6]);
  for (const bad of ['', 'fast', '-1', '1e99', '10 GHz']) expect(parseHz(bad)).toBeNull();
});
test('a capped clock is explained', () => {
  expect(clockNote(24_576_000, { kind: 'hz', hz: 16_820_000 }, 16_625_000)).toBe(
    'Your design asks for 24.576 MHz. This FPGA build manages 16.8 MHz. The board is running it at 16.625 MHz.');
});
test('a Wokwi clock says where it came from only while it is still the design clock', () => {
  expect(clockNote(10_000, { kind: 'hz', hz: 16_820_000 }, 10_000, 'wokwi', 10_000)).toBe(
    'The clock speed comes from your Wokwi project.');
  expect(clockNote(20_000, { kind: 'hz', hz: 16_820_000 }, 20_000, 'wokwi', 10_000)).toBe('');
});
test('the Wokwi source note works together with a capping note', () => {
  const note = clockNote(24_576_000, { kind: 'hz', hz: 16_820_000 }, 16_625_000, 'wokwi', 24_576_000);
  expect(note).toContain('Your design asks for 24.576 MHz. This FPGA build manages 16.8 MHz.');
  expect(note).toContain('The clock speed comes from your Wokwi project.');
});
test('an unreachable Wokwi explains the stopped clock instead of blaming only info.yaml', () => {
  const words = "We couldn't ask Wokwi for this design's clock speed, so the clock is stopped. Set one here.";
  expect(clockNote(0, { kind: 'hz', hz: 16_820_000 }, 0, 'unreachable', 0)).toBe(words);
  expect(clockNote(0, { kind: 'none' }, 0, 'unreachable', 0)).toBe(words);
  expect(clockNote(1000, { kind: 'hz', hz: 16_820_000 }, 1000, 'unreachable', 0)).toBe('');
});
test('other clock situations are explained', () => {
  expect(clockNote(1000, { kind: 'hz', hz: 16_820_000 }, 1000)).toBe('');
  expect(clockNote(0, { kind: 'hz', hz: 90_000_000 }, 0)).toContain("info.yaml doesn't give a clock speed");
  expect(clockNote(0, { kind: 'none' }, 0)).toBe('');
  expect(clockNote(1000, { kind: 'none' }, 1000)).toContain('no speed limit');
  expect(clockNote(40e6, { kind: 'unknown', hz: 12_000_000 }, 12e6)).toContain("couldn't read");
  expect(clockNote(1_000_003, { kind: 'hz', hz: 16_820_000 }, 1_000_100)).toBe('The board is running it at 1 MHz, the closest it can make.');
});
