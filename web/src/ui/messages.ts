import type { ClockLimit, DesignInfo, FpgaStatus, GdsStatus } from '../../../shared/types.ts';

export interface Message {
  tone: 'ok' | 'bad' | 'wait';
  text: string;
  link?: { text: string; url: string };
}

export function gdsMessage(gds: GdsStatus, repoUrl: string): Message {
  const run = { text: 'See the run on GitHub', url: gds.runUrl ?? `${repoUrl}/actions` };
  switch (gds.state) {
    case 'passed': return { tone: 'ok', text: 'GDS passed' };
    case 'running': return { tone: 'wait', text: 'GDS is still running', link: run };
    case 'failed': return { tone: 'bad', text: `GDS failed at: ${gds.failedJobs.join(', ')}`, link: run };
    case 'never_run': return {
      tone: 'bad', text: "GDS hasn't run for this commit. On a new repo or a fork, GitHub may be waiting for you to turn Actions on",
      link: { text: 'Open Actions on GitHub', url: `${repoUrl}/actions` } };
    case 'missing': return {
      tone: 'bad', text: "No GDS Action in this repo. Start from one of Tiny Tapeout's templates",
      link: { text: 'See the templates', url: 'https://github.com/TinyTapeout?q=template' } };
  }
}

export function fpgaMessage(fpga: FpgaStatus, repoUrl: string): Message {
  const button = { text: 'Open the Run button on GitHub', url: fpga.workflowUrl };
  const run = { text: 'See the run on GitHub', url: fpga.runUrl ?? fpga.workflowUrl };
  switch (fpga.state) {
    case 'passed': return { tone: 'ok', text: 'FPGA file ready' };
    case 'running': return { tone: 'wait', text: 'FPGA file is being built, usually in about a minute', link: run };
    case 'failed': return { tone: 'bad', text: 'Building the FPGA file failed', link: run };
    case 'never_run': return { tone: 'bad', text: 'FPGA file missing. Press "Run workflow" on GitHub to build it', link: button };
    case 'expired': return { tone: 'bad', text: 'FPGA file expired. GitHub keeps them for 90 days, so build it again', link: button };
    case 'missing': return {
      tone: 'bad', text: "No FPGA Action in this repo. Copy fpga.yaml from Tiny Tapeout's template into .github/workflows",
      link: { text: 'See fpga.yaml', url: 'https://github.com/TinyTapeout/ttsky-verilog-template/blob/main/.github/workflows/fpga.yaml' } };
  }
}

const UNITS = [[1e6, 'MHz'], [1e3, 'kHz'], [1, 'Hz']] as const;

export function formatHz(hz: number, decimals = 3): string {
  if (hz <= 0) return 'stopped';
  const [size, unit] = UNITS.find(([size]) => hz >= size) ?? [1, 'Hz'];
  const scale = 10 ** decimals;
  // Rounded down, so a limit is never overstated.
  return `${Math.floor((hz / size) * scale + 1e-6) / scale} ${unit}`;
}

/** Understands "10", "1.5k" and "12 MHz". */
export function parseHz(text: string): number | null {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([km]?)(?:hz)?\s*$/i.exec(text);
  if (!m) return null;
  return Math.round(Number(m[1]) * { '': 1, k: 1e3, m: 1e6 }[m[2]!.toLowerCase() as '' | 'k' | 'm']);
}

/** Explains the clock whenever it isn't simply what was asked for. */
export function clockNote(wantHz: number, limit: ClockLimit, actualHz: number, clockFrom: DesignInfo['clockFrom'] = 'info', designHz = wantHz): string {
  let note = '';
  if (wantHz === 0) {
    if (clockFrom === 'unreachable') note = "We couldn't ask Wokwi for this design's clock speed, so the clock is stopped. Set one here.";
    else if (limit.kind !== 'none') note = "The project's info.yaml doesn't give a clock speed, so the clock is stopped. Set one here if the design needs it.";
  } else {
    const running = `The board is running it at ${formatHz(actualHz)}.`;
    if (limit.kind === 'hz' && wantHz > limit.hz) {
      note = `Your design asks for ${formatHz(wantHz)}. This FPGA build manages ${formatHz(limit.hz, 1)}. ${running}`;
    } else if (limit.kind === 'unknown' && wantHz > limit.hz) {
      note = `We couldn't read how fast this FPGA build can go, so the clock is capped at ${formatHz(limit.hz)}. ${running}`;
    } else if (limit.kind === 'none') note = "The build reported no speed limit for this design's clock.";
    else if (Math.abs(actualHz - wantHz) > 1) note = `${running.slice(0, -1)}, the closest it can make.`;
  }
  // Once someone chooses another speed, the running clock no longer came from Wokwi.
  const source = clockFrom === 'wokwi' && wantHz > 0 && wantHz === designHz ? 'The clock speed comes from your Wokwi project.' : '';
  return [note, source].filter(Boolean).join(' ');
}
