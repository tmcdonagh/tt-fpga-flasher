import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { BuildProblem, type Built } from '../src/build/builder';
import { Build } from '../src/ui/Build';

const ID = '478982932458958849';
const built: Built = { bin: new Uint8Array(3), sha256: 'x', limit: { kind: 'hz', hz: 100_000_000 }, cells: { used: 28, of: 5280 }, seconds: 4.2 };
const board = {
  kind: 'fpga', onLost: () => {}, load: vi.fn(async (_b, _s, clock: { wantHz: number }) => ({ setHz: clock.wantHz, actualHz: clock.wantHz })),
  keepAfterPowerOff: vi.fn(async () => {}), readPins: async () => ({ inputs: 0, outputs: 0 }),
};
let builder: { build: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
let wokwi: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.clearAllMocks();
  builder = { build: vi.fn(async () => built), stop: vi.fn() };
  wokwi = vi.fn(async () => ({ id: ID, verilog: 'V', clockHz: 10, clockFrom: 'wokwi' }));
  render(() => <Build api={{ wokwi } as never} builder={builder as never} connect={async () => board as never} />);
});
afterEach(cleanup);
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const type = (label: string, value: string) => fireEvent.input(screen.getByLabelText(label), { target: { value } });

test('a Wokwi link is built, loaded and runs at its own clock', async () => {
  type('Link of your Wokwi project', `https://wokwi.com/projects/${ID}`);
  fireEvent.click(button('Build'));
  await screen.findByText(/Built in 4 seconds. It uses 28 of the FPGA's 5280 logic cells/);
  expect(builder.build.mock.calls[0]!.slice(0, 2)).toEqual([{ [`tt_um_wokwi_${ID}.v`]: 'V', 'cells.v': expect.stringContaining('module dff_cell') }, `tt_um_wokwi_${ID}`]);
  expect(button('Load onto board').disabled).toBe(true);
  fireEvent.click(button('Connect'));
  await waitFor(() => expect(button('Load onto board').disabled).toBe(false));
  fireEvent.click(button('Load onto board'));
  await screen.findByRole('heading', { name: `Running: Wokwi project ${ID}` });
  expect(board.load.mock.calls[0]!.slice(0, 3)).toEqual([built.bin, 'x', { wantHz: 10, limit: built.limit }]);
  expect(board.keepAfterPowerOff).not.toHaveBeenCalled();
});
test('the starting Verilog builds, and editing it takes the old result away', async () => {
  fireEvent.click(screen.getByLabelText('Verilog'));
  fireEvent.click(button('Build'));
  await screen.findByText(/Built in/);
  expect(builder.build.mock.calls[0]![1]).toBe('tt_um_counter');
  type('Your Verilog', 'module tt_um_b(); endmodule');
  await waitFor(() => expect(screen.queryByText(/Built in/)).toBeNull());
  expect(screen.getByText('Nothing built yet')).toBeTruthy();
});
test('shows what the tools said, and what is wrong before asking them', async () => {
  fireEvent.click(screen.getByLabelText('Verilog'));
  builder.build.mockRejectedValueOnce(new BuildProblem("This Verilog can't be turned into gates.", 'design.v:3: ERROR'));
  fireEvent.click(button('Build'));
  expect((await screen.findByRole('alert')).textContent).toContain('design.v:3: ERROR');
  type('Your Verilog', 'module blinky(); endmodule');
  fireEvent.click(button('Build'));
  expect((await screen.findByRole('alert')).textContent).toContain('has to start with tt_um_');
  expect(builder.build).toHaveBeenCalledTimes(1);
});
test('Stop ends a build, and its late answer is ignored', async () => {
  let finish!: (b: Built) => void;
  builder.build.mockReturnValueOnce(new Promise((r) => { finish = r; }));
  fireEvent.click(screen.getByLabelText('Verilog'));
  fireEvent.click(button('Build'));
  await waitFor(() => expect(builder.build).toHaveBeenCalled());
  fireEvent.click(button('Stop'));
  expect(builder.stop).toHaveBeenCalled();
  finish(built);
  await Promise.resolve();
  expect(screen.queryByText(/Built in/)).toBeNull();
  expect(button('Build').disabled).toBe(false);
});
