/// <reference lib="webworker" />
import { folder } from '../../toolchain/toolchain.json';
import { parseClockLimit } from '../../../shared/clockLimit.ts';
import { cellsUsed, complaints, type Sources } from './design.ts';
import type { FromWorker, ToWorker } from './builder.ts';
import frame from './tt/tt_fpga_top.v?raw';
import pins from './tt/tt_fpga_fabricfoxv2.pcf?raw';

type Files = Record<string, string | Uint8Array>;
type Progress = (event: { totalLength: number; doneLength: number }) => void;
type Tool = (args: string[] | null, files?: Files, options?: {
  stdout?: (bytes: Uint8Array | null) => void; stderr?: (bytes: Uint8Array | null) => void; fetchProgress?: Progress;
}) => Promise<Files>;
type Tools = { runYosys: Tool; runNextpnrIce40: Tool; runIcepack: Tool };

const tell = (message: FromWorker) => self.postMessage(message);
const address = (file: string) => `${self.location.origin}/toolchain/${folder}/${file}`;

let tools: Promise<Tools> | undefined;
/** Fetches the tools once; the browser keeps them for the next visit. */
async function fetchTools(): Promise<Tools> {
  const [yosys, nextpnr] = await Promise.all([
    import(/* @vite-ignore */ address('yosys.js')) as Promise<Pick<Tools, 'runYosys'>>,
    import(/* @vite-ignore */ address('nextpnr.js')) as Promise<Omit<Tools, 'runYosys'>>,
  ]);
  const sizes = [{ done: 0, total: 0 }, { done: 0, total: 0 }];
  const watch = (i: number): Progress => ({ doneLength, totalLength }) => {
    sizes[i] = { done: doneLength, total: totalLength };
    // Until both sizes are known a fraction would jump back.
    if (sizes.every((s) => s.total)) tell({ kind: 'step', step: 'fetch', fraction: Math.min(1, sizes.reduce((n, s) => n + s.done, 0) / sizes.reduce((n, s) => n + s.total, 0)) });
  };
  await Promise.all([
    yosys.runYosys(null, {}, { fetchProgress: watch(0) }),
    nextpnr.runNextpnrIce40(null, {}, { fetchProgress: watch(1) }),
  ]);
  return { ...yosys, ...nextpnr };
}

/** The same steps and settings as Tiny Tapeout's own FPGA action. */
async function build(sources: Sources, top: string) {
  tell({ kind: 'step', step: 'fetch', fraction: 0 });
  let found: Tools;
  try {
    found = await (tools ??= fetchTools());
  } catch (e) {
    console.error(e);
    return tell({ kind: 'failed', step: 'fetch', details: '' });
  }
  const { runYosys, runNextpnrIce40, runIcepack } = found;
  const started = performance.now();
  let step: 'synth' | 'place' = 'synth';
  let log = '';
  const text = new TextDecoder();
  const write = (bytes: Uint8Array | null) => { if (bytes) log += text.decode(bytes); };
  const output = { stdout: write, stderr: write };
  try {
    tell({ kind: 'step', step });
    const files = { '_tt_fpga_top.v': frame.replace('__tt_um_placeholder', top), ...sources };
    const synth = await runYosys(['-q', '-DSYNTH', '-p',
      `read_verilog -sv ${Object.keys(files).join(' ')}; synth_ice40 -top tt_fpga_top -json design.json`], files, output);
    step = 'place';
    log = '';
    tell({ kind: 'step', step });
    const placed = await runNextpnrIce40(['--pcf-allow-unconstrained', '--seed', '10', '--freq', '12', '--package', 'sg48', '--up5k',
      '--asc', 'design.asc', '--pcf', 'pins.pcf', '--json', 'design.json'], { 'design.json': synth['design.json']!, 'pins.pcf': pins }, output);
    const placeLog = log;
    const packed = await runIcepack(['design.asc', 'design.bin'], { 'design.asc': placed['design.asc']! }, output);
    const bin = packed['design.bin'] as Uint8Array;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bin.slice().buffer));
    tell({ kind: 'done', built: {
      bin, sha256: [...hash].map((b) => b.toString(16).padStart(2, '0')).join(''),
      limit: parseClockLimit(placeLog), cells: cellsUsed(placeLog), seconds: (performance.now() - started) / 1000,
    } });
  } catch (e) {
    console.error(e);
    tell({ kind: 'failed', step, details: complaints(log) || String(e) });
  }
}

self.onmessage = ({ data }: MessageEvent<ToWorker>) => void build(data.sources, data.top);
