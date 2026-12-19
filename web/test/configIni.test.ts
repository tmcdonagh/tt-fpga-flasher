import { expect, test } from 'vitest';
import { makeStartupDesign } from '../src/board/configIni';

const BOARD = `# TT 3.5 shuttle user config file
#### DEFAULT Section ####

[DEFAULT]
# project: project to load by default
project = tt_um_tmcdonagh_guitar_pedal

# start in reset (bool)
start_in_reset = no
mode = ASIC_MANUAL_INPUTS

[tt_um_tmcdonagh_guitar_pedal]
clock_frequency = 12500000
mode = ASIC_MANUAL_INPUTS
`;
const OURS = `
[tt_um_web_flasher]
clock_frequency = 16000000
mode = ASIC_MANUAL_INPUTS
`;
const EXPECTED = BOARD.replace('project = tt_um_tmcdonagh_guitar_pedal', 'project = tt_um_web_flasher') + OURS;

test('changes only the startup project and its own section', () => {
  expect(makeStartupDesign(BOARD, 16_000_000)).toBe(EXPECTED);
});
test('doing it twice changes nothing more', () => {
  expect(makeStartupDesign(EXPECTED, 16_000_000)).toBe(EXPECTED);
});
test('updates the clock of a second design', () => {
  expect(makeStartupDesign(EXPECTED, 1000)).toBe(EXPECTED.replace('16000000', '1000'));
});
test('a stopped clock is left out', () => {
  expect(makeStartupDesign(EXPECTED, 0)).toBe(EXPECTED.replace('clock_frequency = 16000000\n', ''));
});
test('Windows line endings become plain ones, with nothing else touched', () => {
  expect(makeStartupDesign(BOARD.replaceAll('\n', '\r\n'), 16_000_000)).toBe(EXPECTED);
});
test('works when the board has no config', () => {
  const out = makeStartupDesign('', 10);
  expect(out).toMatch(/\[DEFAULT\]\n(#.*\n)*project = tt_um_web_flasher\n/);
  expect(out).toContain('[tt_um_web_flasher]\nclock_frequency = 10\nmode = ASIC_MANUAL_INPUTS\n');
});
test('adds a missing DEFAULT section', () => {
  expect(makeStartupDesign('[tt_um_x]\nui_in = 1\n', 0)).toBe(
    '[DEFAULT]\nproject = tt_um_web_flasher\n\n[tt_um_x]\nui_in = 1\n\n[tt_um_web_flasher]\nmode = ASIC_MANUAL_INPUTS\n');
});
