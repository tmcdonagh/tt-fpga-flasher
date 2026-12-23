import { FlasherError } from './github.ts';

const API = 'https://wokwi.com/api/projects';
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 2 * 1024 * 1024;
const DEFAULT_HZ = 10_000;

export interface WokwiClock {
  clockHz: number;
  clockFrom: 'wokwi' | 'none' | 'unreachable';
  /** Wokwi itself is in trouble, not just this project. */
  outage?: true;
}

const NONE = { clockHz: 0, clockFrom: 'none' } as const satisfies WokwiClock;
const UNREACHABLE = { clockHz: 0, clockFrom: 'unreachable' } as const satisfies WokwiClock;
const OUTAGE = { ...UNREACHABLE, outage: true } as const satisfies WokwiClock;

const down = () => new FlasherError('wokwi_down', "Wokwi isn't answering. Try again in a minute.");
const notOurs = () => new FlasherError('not_found', "Wokwi has no Tiny Tapeout design at that link. Save your project first, and start it from Tiny Tapeout's Wokwi template.");

/** Asks Wokwi about projects. */
export class Wokwi {
  private readonly fetch: typeof fetch;

  constructor(opts: { fetch?: typeof fetch } = {}) {
    this.fetch = opts.fetch ?? fetch;
  }

  /** The project as Verilog, as it was last saved. Browsers may not ask Wokwi for this themselves. */
  async verilog(wokwiId: string): Promise<string> {
    let text: string | null;
    try {
      const res = await this.fetch(`${API}/${wokwiId}/verilog`, { redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) {
        await res.body?.cancel();
        if (res.status === 404) throw notOurs();
        throw down();
      }
      text = await readLimited(res);
    } catch (e) {
      throw e instanceof FlasherError ? e : down();
    }
    // Wokwi answers for any number, and makes other modules for projects that aren't for Tiny Tapeout.
    if (!text || !new RegExp(`^\\s*module tt_um_wokwi_${wokwiId}\\b`, 'm').test(text)) throw notOurs();
    return text;
  }

  /** The project's clock. Failure only means that the clock stays stopped. */
  async clock(wokwiId: string): Promise<WokwiClock> {
    // Ids are longer than a JS number can hold exactly, so never convert this to one.
    if (!/^\d{1,25}$/.test(wokwiId)) return NONE;
    let text: string | null;
    try {
      const res = await this.fetch(`${API}/${wokwiId}/diagram.json`, {
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.body?.cancel();
        return res.status === 429 || res.status >= 500 ? OUTAGE : UNREACHABLE;
      }
      text = await readLimited(res);
    } catch {
      return OUTAGE; // No connection, or too slow.
    }
    try {
      // For a deleted or unknown project Wokwi answers 200 with nothing in it.
      const diagram: unknown = JSON.parse(text ?? '');
      const clockHz = diagramClock(diagram);
      return clockHz > 0 ? { clockHz, clockFrom: 'wokwi' } : NONE;
    } catch {
      return UNREACHABLE;
    }
  }
}

/** The project's id, from its link or by itself. */
export function parseWokwiLink(link: string): string | null {
  return /^(?:(?:https?:\/\/)?(?:www\.)?wokwi\.com\/projects\/)?(\d{1,25})(?:[/?#].*)?$/i.exec(link.trim())?.[1] ?? null;
}

/** Reads a body, giving up with null as soon as it passes the limit. */
async function readLimited(res: Response): Promise<string | null> {
  if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) {
    await res.body?.cancel();
    return null;
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body ?? []) {
    size += part.length;
    if (size > MAX_BYTES) return null;
    parts.push(part);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return new TextDecoder().decode(all);
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** Zero means absent, unreadable or ambiguous; none of those should start a clock. */
function diagramClock(diagram: unknown): number {
  const parts = object(diagram)?.parts;
  if (!Array.isArray(parts)) return 0;
  let found = 0;
  for (const value of parts) {
    const part = object(value);
    if (part?.type !== 'wokwi-clock-generator') continue;
    const attrs = part.attrs === undefined || part.attrs === null ? null : object(part.attrs);
    if (part.attrs !== undefined && part.attrs !== null && !attrs) return 0;
    const frequency = attrs?.frequency;
    const hz = frequency === undefined ? DEFAULT_HZ : parseFrequency(frequency);
    if (hz === null || hz === 0 || (found > 0 && found !== hz)) return 0;
    found = hz;
  }
  return found;
}

function parseFrequency(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d+(?:\.\d+)?)([km]?)$/i.exec(value);
  if (!match) return null;
  const hz = Number(match[1]) * { '': 1, k: 1e3, m: 1e6 }[match[2]!.toLowerCase() as '' | 'k' | 'm'];
  return Number.isFinite(hz) ? Math.round(hz) : null;
}
