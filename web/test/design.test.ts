import { expect, test } from 'vitest';
import { cellsUsed, complaints, findTop } from '../src/build/design';

test('finds the one Tiny Tapeout module', () => {
  expect(findTop('module helper(); endmodule\nmodule tt_um_mine (input clk); endmodule')).toEqual({ top: 'tt_um_mine' });
});
test('modules in comments do not count', () => {
  expect(findTop('// module tt_um_old\n/* module tt_um_older */ module tt_um_new #(parameter N = 1) (); endmodule')).toEqual({ top: 'tt_um_new' });
});
test.each([
  ['', /Paste your Verilog/],
  ['module blinky(); endmodule', /has to start with tt_um_/],
  ['module tt_um_a(); endmodule module tt_um_b(); endmodule', /there are 2: tt_um_a, tt_um_b/],
])('says what is wrong with %j', (verilog, problem) => {
  expect((findTop(verilog) as { problem: string }).problem).toMatch(problem);
});
test('keeps the errors and drops the colours and the progress', () => {
  expect(complaints('Reading…\n\x1b[96mdesign.v:3: \x1b[0m\x1b[91mERROR: \x1b[0msyntax error\n\n')).toBe('design.v:3: ERROR: syntax error');
  expect(complaints('something odd\n')).toBe('something odd');
});
test('reads how full the FPGA is', () => {
  expect(cellsUsed('Info: \t         ICESTORM_LC:      28/   5280     0%')).toEqual({ used: 28, of: 5280 });
  expect(cellsUsed('')).toBeNull();
});
