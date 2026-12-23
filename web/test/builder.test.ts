import { expect, test, vi } from 'vitest';
import { Builder, type FromWorker } from '../src/build/builder';

function setup() {
  const workers: { onmessage?: (e: { data: FromWorker }) => void; onerror?: (e: unknown) => void; postMessage: ReturnType<typeof vi.fn>; terminate: ReturnType<typeof vi.fn> }[] = [];
  const builder = new Builder(() => { workers.push({ postMessage: vi.fn(), terminate: vi.fn() }); return workers.at(-1) as never; });
  return { workers, builder };
}
const built = { bin: new Uint8Array(1), sha256: 'x', limit: { kind: 'none' as const }, cells: null, seconds: 1 };

test('one worker serves build after build, so the tools stay loaded', async () => {
  const { workers, builder } = setup();
  for (let i = 0; i < 2; i++) {
    const result = builder.build({}, 'tt_um_a', () => {});
    workers[0]!.onmessage!({ data: { kind: 'done', built } });
    expect(await result).toEqual(built);
  }
  expect(workers).toHaveLength(1);
});
test('stopping ends the work and the next build starts fresh', async () => {
  const { workers, builder } = setup();
  const result = builder.build({}, 'tt_um_a', () => {});
  builder.stop();
  expect(await result).toBeNull();
  expect(workers[0]!.terminate).toHaveBeenCalled();
  void builder.build({}, 'tt_um_a', () => {});
  expect(workers).toHaveLength(2);
});
test('a failed download starts over next time', async () => {
  const { workers, builder } = setup();
  const bad = builder.build({}, 'tt_um_a', () => {});
  workers[0]!.onmessage!({ data: { kind: 'failed', step: 'fetch', details: '' } });
  await expect(bad).rejects.toThrow(/couldn't be downloaded/);
  expect(workers[0]!.terminate).toHaveBeenCalled();
});
test('a failure carries what the tools said, and a crash is reported', async () => {
  const { workers, builder } = setup();
  const bad = builder.build({}, 'tt_um_a', () => {});
  workers[0]!.onmessage!({ data: { kind: 'failed', step: 'synth', details: 'design.v:3: ERROR' } });
  await expect(bad).rejects.toMatchObject({ message: /can't be turned into gates/, details: 'design.v:3: ERROR' });
  const crash = builder.build({}, 'tt_um_a', () => {});
  expect(workers).toHaveLength(1);
  workers[0]!.onerror!({ message: 'boom', preventDefault() {} });
  await expect(crash).rejects.toThrow(/stopped unexpectedly/);
});
