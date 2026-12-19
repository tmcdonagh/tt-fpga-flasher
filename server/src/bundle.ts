import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import type { ClockLimit, DesignInfo } from '../../shared/types.ts';
import { FlasherError } from './github.ts';
import { unzipNamed } from './unzip.ts';

export interface Bundle {
  bin: Uint8Array;
  sha256: string;
  info: DesignInfo;
  /** Kept out of the page's details; the cache needs it to retry an unreachable Wokwi. */
  wokwiId?: string;
}

const KB = 1024;
const INFO = 'info.yaml';
const LOG = 'build/02-nextpnr.log';
/** Real ones are about 5 KB, and reading a tangled one gets slow. */
const MAX_INFO = 32 * KB;
const MAX_LOG = 5 * KB * KB;
const MAX_BIN = 256 * KB;
/** A bitstream for this FPGA is about 104 KB; anything tiny is a fragment. */
const MIN_BIN = 10 * KB;
const SYNC = [0x7e, 0xaa, 0x99, 0x7e];

const text = (file: Uint8Array) => new TextDecoder().decode(file);
const refuse = (why: string) => new FlasherError('bad_bundle', `The FPGA file from GitHub doesn't look right: ${why}.`);

function unpack(zip: Uint8Array, limits: Record<string, number>) {
  try {
    return unzipNamed(zip, limits);
  } catch {
    throw refuse("it can't be unpacked");
  }
}

/** The speed the routed design reached. The log prints a figure before and after routing; the last one counts. */
export function parseClockLimit(log: string | null): ClockLimit {
  if (!log?.trim()) return { kind: 'unknown', hz: 12_000_000 };
  const found = [...log.matchAll(/Max frequency for clock\s+'clk(?:\$[^']*)?':\s*([\d.]+) MHz/g)].at(-1);
  const hz = found ? Math.round(Number(found[1]) * 1e6) : 0;
  return hz > 0 ? { kind: 'hz', hz } : { kind: 'none' };
}

/** Plain values only: lists and maps have no business in these fields. */
const plain = (value: unknown) => (typeof value === 'object' && value !== null ? undefined : value);

function readInfo(text: string) {
  let project: Record<string, unknown> | undefined;
  try {
    // Wokwi ids are longer than a JS number can hold exactly, hence the big integers.
    // YAML 1.1 is what Tiny Tapeout's own tools read.
    project = parse(text, { intAsBigInt: true, version: '1.1', maxAliasCount: 0 })?.project;
  } catch {
    throw refuse("info.yaml can't be read");
  }
  if (!project || typeof project !== 'object') throw refuse('info.yaml has no project section');
  const topModule = project.language === 'Wokwi' ? `tt_um_wokwi_${plain(project.wokwi_id)}` : project.top_module;
  if (typeof topModule !== 'string' || !/^[A-Za-z_][A-Za-z0-9_$]{0,199}$/.test(topModule)) {
    throw refuse('info.yaml has no usable top_module');
  }
  const hz = Number(plain(project.clock_hz));
  const clockHz = Number.isFinite(hz) && hz > 0 ? Math.round(hz) : 0;
  const id = String(plain(project.wokwi_id) ?? '');
  return {
    title: String(plain(project.title) ?? '').trim().slice(0, 200) || topModule,
    topModule,
    clockHz,
    clockFrom: clockHz > 0 ? 'info' as const : 'none' as const,
    ...(project.language === 'Wokwi' && /^\d{1,25}$/.test(id) && { wokwiId: id }),
  };
}

/** iCE40 bitstreams have a fixed sync word after a short header. */
function startsLikeIce40(bin: Uint8Array) {
  for (let at = 0; at < 256; at++) if (SYNC.every((byte, i) => bin[at + i] === byte)) return true;
  return false;
}

export function readBundle(zip: Uint8Array): Bundle {
  const infoFile = unpack(zip, { [INFO]: MAX_INFO }).get(INFO);
  if (!infoFile) throw refuse('info.yaml is missing');
  const { wokwiId, ...details } = readInfo(text(infoFile));
  const binName = `build/${details.topModule}.bin`;
  const files = unpack(zip, { [binName]: MAX_BIN, [LOG]: MAX_LOG });
  const bin = files.get(binName);
  if (!bin?.length) throw refuse('the bitstream is missing or empty');
  if (bin.length < MIN_BIN || !startsLikeIce40(bin)) throw refuse("the bitstream isn't one for this FPGA");
  const log = files.get(LOG);
  return {
    bin,
    sha256: createHash('sha256').update(bin).digest('hex'),
    info: { ...details, limit: parseClockLimit(log ? text(log) : null) },
    ...(wokwiId && { wokwiId }),
  };
}
