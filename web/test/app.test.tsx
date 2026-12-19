import { cleanup, fireEvent, render, screen, waitFor, within } from '@solidjs/testing-library';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CommitStatus, RepoStatus } from '../../shared/types';
import { App, type AppProps } from '../src/ui/App';
import { ApiProblem } from '../src/ui/api';

const SHA = '49858ea'.padEnd(40, '0');
const OLD = 'b1289c2'.padEnd(40, '0');
const URL_ = 'https://github.com/student/my-chip';
const commit = (o: Partial<CommitStatus> = {}): CommitStatus => ({
  sha: SHA, ready: true,
  gds: { state: 'passed', failedJobs: [], runUrl: `${URL_}/actions/runs/1`, viewerUrl: 'https://student.github.io/my-chip/' },
  fpga: { state: 'passed', runUrl: `${URL_}/actions/runs/2`, workflowUrl: `${URL_}/actions/workflows/fpga.yaml` }, ...o });
const ready = (o: Partial<RepoStatus> = {}): RepoStatus => ({
  owner: 'student', repo: 'my-chip', latest: commit(), olderReady: null, saved: false,
  design: { title: 'Blinky', topModule: 'tt_um_b', clockHz: 24_576_000, clockFrom: 'info', limit: { kind: 'hz', hz: 16_820_000 } }, ...o });
const noFile = (o: Partial<RepoStatus> = {}) => ready({ latest: commit({ ready: false, fpga: { ...commit().fpga, state: 'never_run', runUrl: null } }), design: null, ...o });

function fakeBoard(kind: 'fpga' | 'asic' | 'unknown' = 'fpga') {
  let lost = () => {};
  return {
    kind, lose: () => lost(), onLost: (f: () => void) => { lost = f; },
    load: vi.fn(async (_b, _s, _c, progress: (n: number) => void) => { progress(1); return { setHz: 16_000_000, actualHz: 16_625_000 }; }),
    keepAfterPowerOff: vi.fn(async () => {}), setPageInputs: vi.fn(async () => {}), writeInputs: vi.fn(async () => {}),
    readPins: vi.fn(async () => ({ inputs: 0b101, outputs: 0b11 })), reset: vi.fn(async () => {}),
    setClock: vi.fn(async (hz: number) => ({ setHz: hz, actualHz: hz })), stepClock: vi.fn(async () => {}), disconnect: vi.fn(async () => {}),
  };
}
let board: ReturnType<typeof fakeBoard>;
let props: AppProps;
let repo: ReturnType<typeof vi.fn<(link: string) => Promise<RepoStatus>>>;
beforeEach(() => {
  board = fakeBoard();
  repo = vi.fn(async () => ready());
  props = {
    api: { repo, examples: async () => ['tmcdonagh/tt26d-guitar-pedal'], bitstream: vi.fn(async () => ({ bin: new Uint8Array(3), sha256: 'x' })) },
    connect: vi.fn(async () => board as never),
  };
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const show = () => render(() => <App {...props} />);
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
async function check(link = URL_) {
  fireEvent.input(screen.getByLabelText(/GitHub link/), { target: { value: link } });
  fireEvent.click(button('Check'));
  await waitFor(() => expect(repo).toHaveBeenCalled());
}
async function loaded() {
  show();
  await check();
  await screen.findByText(/GDS passed/);
  fireEvent.click(button('Connect'));
  await screen.findByText(/Board connected/);
  fireEvent.click(button('Load onto board'));
  await screen.findByRole('heading', { name: /Running: Blinky/ });
}

describe('getting ready', () => {
  test('load unlocks only when GDS, file and board are all ready', async () => {
    repo.mockResolvedValueOnce(noFile());
    show();
    expect(button('Load onto board').disabled).toBe(true);
    await check();
    await screen.findByText(/FPGA file missing/);
    fireEvent.click(button('Connect'));
    await screen.findByText(/Board connected/);
    expect(button('Load onto board').disabled).toBe(true);
    fireEvent.click(button('Check'));
    await waitFor(() => expect(button('Load onto board').disabled).toBe(false));
    board.lose();
    await waitFor(() => expect(button('Load onto board').disabled).toBe(true));
  });
  test('a missing file links to the Run button', async () => {
    repo.mockResolvedValue(noFile());
    show();
    await check();
    expect((await screen.findByRole('link', { name: /Open the Run button on GitHub/ })).getAttribute('href')).toBe(`${URL_}/actions/workflows/fpga.yaml`);
  });
  test('shows the commit, the 3D view and the reset note', async () => {
    show();
    await check();
    expect(await screen.findByText(/49858ea/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /3D/ }).getAttribute('href')).toBe('https://student.github.io/my-chip/');
    expect(screen.getByText(/starts out random/)).toBeTruthy();
  });
  test('no 3D link without a published view', async () => {
    repo.mockResolvedValue(ready({ latest: commit({ gds: { ...commit().gds, viewerUrl: null } }) }));
    show();
    await check();
    await screen.findByText(/GDS passed/);
    expect(screen.queryByRole('link', { name: /3D/ })).toBeNull();
  });
  test('an older ready commit needs its own click', async () => {
    repo.mockResolvedValue(noFile({ olderReady: commit({ sha: OLD }), design: ready().design }));
    show();
    await check();
    fireEvent.click(button('Connect'));
    await screen.findByText(/Board connected/);
    expect(button('Load onto board').disabled).toBe(true);
    fireEvent.click(await screen.findByRole('button', { name: /Use commit b1289c2/ }));
    expect(button('Load onto board').disabled).toBe(false);
    fireEvent.click(button('Load onto board'));
    await waitFor(() => expect(props.api.bitstream).toHaveBeenCalledWith('student', 'my-chip', OLD));
  });
  test('says when it is using its own copy', async () => {
    repo.mockResolvedValue(ready({ saved: true }));
    show();
    await check();
    expect(await screen.findByText(/GitHub isn't answering/)).toBeTruthy();
  });
  test('shows why a repo can not be used', async () => {
    repo.mockRejectedValue(new ApiProblem('not_found', "GitHub can't find that repo."));
    show();
    await check();
    expect((await screen.findByRole('alert')).textContent).toContain("GitHub can't find that repo.");
  });
  test('an example fills in the link and checks it', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'tmcdonagh/tt26d-guitar-pedal' }));
    await waitFor(() => expect(repo).toHaveBeenCalledWith('tmcdonagh/tt26d-guitar-pedal'));
  });
  test('a late answer for an earlier repo is ignored', async () => {
    let slow!: (s: RepoStatus) => void;
    repo.mockReturnValueOnce(new Promise((r) => { slow = r; }));
    show();
    await check('a/slow');
    repo.mockResolvedValue(ready({ repo: 'fast' }));
    fireEvent.input(screen.getByLabelText(/GitHub link/), { target: { value: 'a/fast' } });
    fireEvent.submit(screen.getByLabelText(/GitHub link/).closest('form')!);
    await screen.findByText(/student\/fast/);
    slow(ready({ repo: 'slow' }));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByText(/student\/slow/)).toBeNull();
  });
  test('titles are text, never HTML', async () => {
    repo.mockResolvedValue(ready({ design: { ...ready().design!, title: '<img src=x onerror=alert(1)>' } }));
    const { container } = show();
    await check();
    await screen.findByText(/<img src=x/);
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('waiting for GitHub', () => {
  const running = () => ready({ latest: commit({ ready: false, gds: { ...commit().gds, state: 'running' } }), design: null });
  test('looks again every 20 s while something runs, and then stops', async () => {
    vi.useFakeTimers();
    repo.mockResolvedValueOnce(running()).mockResolvedValueOnce(running());
    show();
    await check();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(repo).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(repo).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(repo).toHaveBeenCalledTimes(3);
  });
  test('a hiccup while waiting does not wipe the page', async () => {
    vi.useFakeTimers();
    repo.mockResolvedValueOnce(running()).mockRejectedValueOnce(new ApiProblem('github_down', 'down'));
    show();
    await check();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(screen.getByText(/GDS is still running/)).toBeTruthy();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(screen.getByText(/GDS passed/)).toBeTruthy();
  });
  test('rests while the tab is hidden', async () => {
    vi.useFakeTimers();
    repo.mockResolvedValue(running());
    show();
    await check();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(repo).toHaveBeenCalledTimes(1);
    hidden.mockRestore();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(repo).toHaveBeenCalledTimes(2);
  });
});

describe('the board', () => {
  test('without Web Serial, checking still works', async () => {
    props.connect = null;
    show();
    expect(screen.getByText(/Chrome or Edge/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull();
    await check();
    expect(await screen.findByText(/GDS passed/)).toBeTruthy();
  });
  test('a real chip is pointed to Commander', async () => {
    board = fakeBoard('asic');
    show();
    fireEvent.click(button('Connect'));
    expect((await screen.findByRole('link', { name: /Commander/ })).getAttribute('href')).toBe('https://commander.tinytapeout.com/');
    expect(board.disconnect).toHaveBeenCalled();
  });
  test('closing the port chooser is not an error; a busy port is', async () => {
    (props.connect as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new DOMException('No port selected', 'NotFoundError'));
    show();
    fireEvent.click(button('Connect'));
    await waitFor(() => expect(button('Connect').disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
    (props.connect as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new DOMException('Failed to open serial port.', 'NetworkError'));
    fireEvent.click(button('Connect'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/another tab or program/i);
  });
  test('reminds about wiring before loading', async () => {
    show();
    await check();
    expect(await screen.findByText(/Unplug anything wired/)).toBeTruthy();
  });
  test('losing the board brings Connect back', async () => {
    await loaded();
    board.lose();
    expect(await screen.findByRole('button', { name: 'Connect' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/disconnected/);
    expect(screen.queryByRole('heading', { name: /Running/ })).toBeNull();
    fireEvent.click(button('Connect'));
    await screen.findByText(/Board connected/);
  });
});

describe('loading', () => {
  test('loads with the design clock and keeps it by default', async () => {
    await loaded();
    expect(board.load.mock.calls[0]![2]).toEqual({ wantHz: 24_576_000, limit: { kind: 'hz', hz: 16_820_000 } });
    expect(board.keepAfterPowerOff).toHaveBeenCalledWith(16_000_000);
    expect(screen.getByText(/This FPGA build manages 16.8 MHz. The board is running it at 16.625 MHz/)).toBeTruthy();
  });
  test('a Wokwi source note joins the capping note and disappears after a manual change', async () => {
    repo.mockResolvedValue(ready({ design: { ...ready().design!, clockFrom: 'wokwi' } }));
    await loaded();
    expect(screen.getByText(/This FPGA build manages 16.8 MHz/)).toBeTruthy();
    expect(screen.getByText(/The clock speed comes from your Wokwi project\./)).toBeTruthy();
    expect((screen.getByLabelText('Clock unit') as HTMLSelectElement).value).toBe('1000000');
    fireEvent.input(screen.getByLabelText('Clock'), { target: { value: '1' } });
    fireEvent.click(button('Set clock'));
    await waitFor(() => expect(board.setClock).toHaveBeenCalledWith(1_000_000, { kind: 'hz', hz: 16_820_000 }));
    await waitFor(() => expect(screen.queryByText(/The clock speed comes from your Wokwi project\./)).toBeNull());
  });
  test('an unreachable Wokwi has its own stopped-clock note', async () => {
    repo.mockResolvedValue(ready({ design: { ...ready().design!, clockHz: 0, clockFrom: 'unreachable' } }));
    board.load.mockResolvedValue({ setHz: 0, actualHz: 0 });
    await loaded();
    expect(screen.getByText("We couldn't ask Wokwi for this design's clock speed, so the clock is stopped. Set one here.")).toBeTruthy();
    expect(screen.queryByText(/info.yaml doesn't give a clock speed/)).toBeNull();
  });
  test('unticked, nothing is kept', async () => {
    show();
    const box = screen.getByRole('checkbox', { name: /Keep after power-off/ }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await check();
    fireEvent.click(button('Connect'));
    await waitFor(() => expect(button('Load onto board').disabled).toBe(false));
    fireEvent.click(button('Load onto board'));
    await screen.findByRole('heading', { name: /Running/ });
    expect(board.keepAfterPowerOff).not.toHaveBeenCalled();
    expect(screen.getByText(/until the board loses power/)).toBeTruthy();
  });
  test('a failed save says the design is running but will not last', async () => {
    board.keepAfterPowerOff.mockRejectedValueOnce(new Error('no'));
    await loaded();
    expect(screen.getByRole('alert').textContent).toMatch(/running.*won't survive a power cycle/i);
  });
  test('a failed load can be tried again', async () => {
    board.load.mockRejectedValueOnce(new Error('The copy on the board is damaged'));
    show();
    await check();
    fireEvent.click(button('Connect'));
    await waitFor(() => expect(button('Load onto board').disabled).toBe(false));
    fireEvent.click(button('Load onto board'));
    expect((await screen.findByRole('alert')).textContent).toContain('damaged');
    expect(button('Load onto board').disabled).toBe(false);
  });
});

describe('controls', () => {
  const bits = (name: string) => within(screen.getByRole('group', { name }));
  test('shows outputs live and the switches, which start in control', async () => {
    await loaded();
    await waitFor(() => expect(bits('Outputs').getByLabelText('Output 1: on')).toBeTruthy());
    expect(bits('Outputs').getByLabelText('Output 2: off')).toBeTruthy();
    const input0 = bits('Inputs').getByRole('switch', { name: 'Input 0' }) as HTMLButtonElement;
    await waitFor(() => expect(input0.getAttribute('aria-checked')).toBe('true'));
    expect(input0.disabled).toBe(true);
  });
  test('the page can take the inputs and give them back', async () => {
    await loaded();
    const take = screen.getByRole('checkbox', { name: /Set inputs from this page/ });
    fireEvent.click(take);
    await waitFor(() => expect((bits('Inputs').getByRole('switch', { name: 'Input 1' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(bits('Inputs').getByRole('switch', { name: 'Input 1' }));
    await waitFor(() => expect(board.writeInputs).toHaveBeenCalledWith(0b111));
    fireEvent.click(take);
    await waitFor(() => expect(board.setPageInputs).toHaveBeenLastCalledWith(false));
  });
  test('reset, a new clock, and stepping when stopped', async () => {
    await loaded();
    fireEvent.click(button('Reset'));
    await waitFor(() => expect(board.reset).toHaveBeenCalled());
    expect(button('Step once').disabled).toBe(true);
    fireEvent.click(button('Stop clock'));
    await waitFor(() => expect(button('Step once').disabled).toBe(false));
    expect(board.setClock).toHaveBeenCalledWith(0, { kind: 'hz', hz: 16_820_000 });
    expect(board.keepAfterPowerOff).toHaveBeenLastCalledWith(0);
    fireEvent.click(button('Step once'));
    await waitFor(() => expect(board.stepClock).toHaveBeenCalled());
  });
  test('nothing can be loaded while a new clock is being saved', async () => {
    await loaded();
    let saved = () => {};
    board.keepAfterPowerOff.mockImplementationOnce(() => new Promise<void>((r) => { saved = r; }));
    fireEvent.input(screen.getByLabelText('Clock'), { target: { value: '10' } });
    fireEvent.click(button('Set clock'));
    await waitFor(() => expect(button('Load onto board').disabled).toBe(true));
    expect(button('Set clock').disabled).toBe(true);
    await waitFor(() => expect(board.keepAfterPowerOff).toHaveBeenCalledTimes(2));
    saved();
    await waitFor(() => expect(button('Load onto board').disabled).toBe(false));
  });
  test('when only the new clock could not be saved, it says what starts next time', async () => {
    await loaded();
    board.keepAfterPowerOff.mockRejectedValueOnce(new Error('full'));
    fireEvent.input(screen.getByLabelText('Clock'), { target: { value: '10' } });
    fireEvent.click(button('Set clock'));
    await screen.findByText(/new clock.*couldn't be saved.*earlier clock/);
    expect(screen.getByText(/starts again by itself/)).toBeTruthy();
  });
  test('nonsense in the clock box is refused', async () => {
    await loaded();
    fireEvent.input(screen.getByLabelText('Clock'), { target: { value: 'fast' } });
    fireEvent.click(button('Set clock'));
    expect((await screen.findByRole('alert')).textContent).toContain('Type a clock speed');
    expect(board.setClock).not.toHaveBeenCalled();
  });
});
