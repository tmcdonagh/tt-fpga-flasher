export interface Sources { [file: string]: string }

const withoutComments = (verilog: string) => verilog.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');

/** The module that Tiny Tapeout's frame should hold, or what is wrong. */
export function findTop(verilog: string): { top: string } | { problem: string } {
  const code = withoutComments(verilog);
  if (!code.trim()) return { problem: 'Paste your Verilog first.' };
  const tops = [...new Set([...code.matchAll(/\bmodule\s+(tt_um_\w+)/g)].map((m) => m[1]!))];
  if (tops.length === 1) return { top: tops[0]! };
  return { problem: tops.length
    ? `There can only be one module whose name starts with tt_um_, but there are ${tops.length}: ${tops.join(', ')}.`
    : 'The main module\'s name has to start with tt_um_, like "module tt_um_my_design".' };
}

/** What the tools complained about, without the pages of progress around it. */
export function complaints(log: string): string {
  const lines = log.replace(/\x1b\[[\d;]*m/g, '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);
  const errors = lines.filter((l) => /\berror\b/i.test(l));
  return (errors.length ? errors : lines).slice(-8).join('\n').slice(0, 2000);
}

/** How much of the FPGA the design takes. */
export function cellsUsed(log: string): { used: number; of: number } | null {
  const found = /ICESTORM_LC:\s*(\d+)\/\s*(\d+)/.exec(log);
  return found ? { used: Number(found[1]), of: Number(found[2]) } : null;
}
