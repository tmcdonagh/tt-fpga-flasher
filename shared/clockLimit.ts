import type { ClockLimit } from './types.ts';

/** The speed the routed design reached. The log prints a figure before and after routing; the last one counts. */
export function parseClockLimit(log: string | null): ClockLimit {
  if (!log?.trim()) return { kind: 'unknown', hz: 12_000_000 };
  const found = [...log.matchAll(/Max frequency for clock\s+'clk(?:\$[^']*)?':\s*([\d.]+) MHz/g)].at(-1);
  const hz = found ? Math.round(Number(found[1]) * 1e6) : 0;
  return hz > 0 ? { kind: 'hz', hz } : { kind: 'none' };
}
