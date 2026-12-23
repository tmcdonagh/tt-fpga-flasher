import { afterEach, describe, expect, test, vi } from 'vitest';
import { parseWokwiLink, Wokwi } from '../src/wokwi.ts';

const ID = '477138947851131905';
const wokwi = (hz: number) => ({ clockHz: hz, clockFrom: hz > 0 ? 'wokwi' : 'none' });
const unreachable = { clockHz: 0, clockFrom: 'unreachable' };
const outage = { ...unreachable, outage: true };
const clockPart = (frequency?: unknown) => ({
  type: 'wokwi-clock-generator', id: 'clock1',
  ...(frequency === undefined ? {} : { attrs: { frequency } }),
});
const reply = (parts: unknown) => Response.json({ parts });
const from = async (value: unknown) => {
  const w = new Wokwi({ fetch: async () => Response.json(value) });
  return w.clock(ID);
};

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('reading clock speeds', () => {
  test.each([
    ['10', 10],
    ['10k', 10_000],
    ['10K', 10_000],
    ['1.3m', 1_300_000],
    ['1.3M', 1_300_000],
    ['1.5', 2],
    ['0.4k', 400],
  ])('reads %s Hz', async (frequency, clockHz) => {
    expect(await from({ parts: [clockPart(frequency)] })).toEqual(wokwi(clockHz));
  });

  test('uses Wokwi’s 10 kHz default when frequency or attrs is missing', async () => {
    expect(await from({ parts: [clockPart()] })).toEqual(wokwi(10_000));
    expect(await from({ parts: [{ type: 'wokwi-clock-generator', id: 'clock1', attrs: {} }] })).toEqual(wokwi(10_000));
  });

  test.each(['', 'fast', '1e3', '-1', '1g', '10 k', null, 10, {}, []])('an unreadable frequency %j means no clock', async (frequency) => {
    expect(await from({ parts: [clockPart(frequency)] })).toEqual(wokwi(0));
  });

  test('a speed that rounds to zero means no clock', async () => {
    expect(await from({ parts: [clockPart('0.0004k')] })).toEqual(wokwi(0));
  });

  test('no clock block means no clock', async () => {
    expect(await from({ parts: [{ type: 'wokwi-esp32-devkit-v1', id: 'esp', attrs: {} }] })).toEqual(wokwi(0));
  });

  test('several blocks must all ask for the same whole-Hz speed', async () => {
    expect(await from({ parts: [clockPart('1k'), { ...clockPart('1000'), id: 'clock2' }] })).toEqual(wokwi(1000));
    expect(await from({ parts: [clockPart('1k'), { ...clockPart('2k'), id: 'clock2' }] })).toEqual(wokwi(0));
    expect(await from({ parts: [clockPart('1k'), { ...clockPart('bad'), id: 'clock2' }] })).toEqual(wokwi(0));
  });

  test.each([null, 1, 'hello', [], {}, { parts: null }, { parts: {} }, { parts: [null, 1, 'hello', []] }])('JSON of any shape is safe: %j', async (value) => {
    expect(await from(value)).toEqual(wokwi(0));
  });
});

describe('asking Wokwi', () => {
  test('uses the exact id on a token-free HTTPS request and refuses redirects', async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const w = new Wokwi({ fetch: async (input, init) => {
      seen = { url: String(input), init };
      return reply([clockPart('10')]);
    } });
    expect(await w.clock(ID)).toEqual(wokwi(10));
    expect(seen!.url).toBe(`https://wokwi.com/api/projects/${ID}/diagram.json`);
    expect(seen!.init?.redirect).toBe('manual');
    expect(new Headers(seen!.init?.headers).get('authorization')).toBeNull();
    expect(seen!.init?.signal).toBeInstanceOf(AbortSignal);
  });

  test.each(['', 'abc', '123abc', '-1', '1.5', '12345678901234567890123456'])('refuses an unsafe id %j without fetching', async (id) => {
    const fakeFetch = vi.fn<typeof fetch>();
    expect(await new Wokwi({ fetch: fakeFetch }).clock(id)).toEqual(wokwi(0));
    expect(fakeFetch).not.toHaveBeenCalled();
  });

  test('accepts a 25-digit id without converting it to a number', async () => {
    const id = '1234567890123456789012345';
    let url = '';
    const w = new Wokwi({ fetch: async (input) => { url = String(input); return reply([]); } });
    expect(await w.clock(id)).toEqual(wokwi(0));
    expect(url).toContain(`/projects/${id}/`);
  });

  test.each([
    ['a network failure', () => { throw new TypeError('fetch failed'); }, outage],
    ['an HTTP failure', () => new Response('no', { status: 500 }), outage],
    ['too many questions', () => new Response('no', { status: 429 }), outage],
    ['a deleted project, which Wokwi answers with nothing', () => new Response(''), unreachable],
    ['an unknown project', () => new Response('no', { status: 404 }), unreachable],
    ['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }), unreachable],
    ['garbage JSON', () => new Response('{'), unreachable],
  ])('%s is unreachable, and only Wokwi\'s own trouble is an outage', async (_, answer, expected) => {
    const w = new Wokwi({ fetch: async () => answer() });
    expect(await w.clock(ID)).toEqual(expected);
  });

  test('uses a 10 second timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const w = new Wokwi({ fetch: async () => reply([]) });
    expect(await w.clock(ID)).toEqual(wokwi(0));
    expect(timeout).toHaveBeenCalledWith(10_000);
  });

  test('refuses a body whose declared size is over 2 MB', async () => {
    const w = new Wokwi({ fetch: async () => new Response('{}', { headers: { 'content-length': String(2 * 1024 * 1024 + 1) } }) });
    expect(await w.clock(ID)).toEqual(unreachable);
  });

  test('stops reading a streamed body as soon as it passes 2 MB', async () => {
    const w = new Wokwi({ fetch: async () => new Response(new Uint8Array(2 * 1024 * 1024 + 1)) });
    expect(await w.clock(ID)).toEqual(unreachable);
  });
});

describe('getting a project as Verilog', () => {
  const VERILOG = `/* made by Wokwi */\nmodule tt_um_wokwi_${ID}(\n  input [7:0] ui_in);\nendmodule\n`;
  const get = (answer: () => Response | Promise<Response>) => new Wokwi({ fetch: async () => answer() }).verilog(ID);

  test('hands over a Tiny Tapeout design', async () => {
    expect(await get(() => new Response(VERILOG))).toBe(VERILOG);
  });
  test.each([
    ['an ordinary or unknown project', () => new Response(`module user_module_${ID}(); endmodule`)],
    ['another project', () => new Response(VERILOG.replaceAll(ID, `${ID}0`))],
    ['no project', () => new Response('', { status: 404 })],
  ])('%s is not a design', async (_name, answer) => {
    await expect(get(answer)).rejects.toMatchObject({ code: 'not_found' });
  });
  test('trouble at Wokwi is reported as such', async () => {
    await expect(get(() => new Response('', { status: 503 }))).rejects.toMatchObject({ code: 'wokwi_down' });
    await expect(get(() => { throw new TypeError('fetch failed'); })).rejects.toMatchObject({ code: 'wokwi_down' });
  });
  test.each([
    [`https://wokwi.com/projects/${ID}`, ID], [`wokwi.com/projects/${ID}?x=1`, ID], [` ${ID} `, ID],
    ['https://wokwi.com/projects/new', null], [`https://example.com/projects/${ID}`, null], ['', null],
  ])('reads the id from %j', (link, id) => { expect(parseWokwiLink(link)).toBe(id); });
});
