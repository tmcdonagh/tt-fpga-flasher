import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { BoxEvent, BoxView, CommitStatus, RepoStatus } from '../../shared/types';
import { Box, type BoxProps } from '../src/ui/Box';
import type { BoxApi, BoxEventHandlers } from '../src/ui/boxApi';
import type { CameraAttempt, ConnectCamera } from '../src/ui/boxVideo';

const SHA = '49858ea'.padEnd(40, '0');
const commit: CommitStatus = {
  sha: SHA, ready: true,
  gds: { state: 'passed', failedJobs: [], runUrl: null, viewerUrl: null },
  fpga: { state: 'passed', runUrl: null, workflowUrl: 'https://github.com/student/my-chip/actions/workflows/fpga.yaml' },
};
const repoStatus: RepoStatus = {
  owner: 'student', repo: 'my-chip', latest: commit, olderReady: null, saved: false,
  design: { title: 'Blinky', topModule: 'tt_um_b', clockHz: 10, clockFrom: 'info', limit: { kind: 'hz', hz: 16_820_000 } },
};
const running = {
  title: 'Blinky', repo: 'student/my-chip', sha: SHA, wantHz: 10, designHz: 10, clockFrom: 'info' as const,
  clock: { setHz: 10, actualHz: 10 }, limit: { kind: 'hz', hz: 16_820_000 } as const,
};
const state = (o: Partial<BoxEvent> = {}): BoxEvent => ({
  online: true, board: 'ready', loading: null, running, pins: { inputs: 0b101, outputs: 0b11 }, problem: null, locked: false, ...o,
});
const view = (role: BoxView['role']): BoxView => ({ name: 'Workshop box', online: true, role, public: false, locked: false });

interface Attempt extends CameraAttempt {
  active: boolean;
  options: Parameters<ConnectCamera>[0];
  resolve: () => void;
  reject: (e: Error) => void;
}

let api: BoxApi & { view: ReturnType<typeof vi.fn<() => Promise<BoxView>>> };
let events: BoxEventHandlers;
let closeEvents: () => void;
let attempts: Attempt[];
let connectCamera: ReturnType<typeof vi.fn<ConnectCamera>>;
let props: BoxProps;

beforeEach(() => {
  window.history.replaceState(null, '', '/box');
  api = {
    view: vi.fn(async () => view('guest')),
    enter: vi.fn(async () => ({ role: 'guest' as const })),
    repo: vi.fn(async () => repoStatus), examples: vi.fn(async () => []),
    load: vi.fn(async () => {}), clock: vi.fn(async () => {}), reset: vi.fn(async () => {}), step: vi.fn(async () => {}),
    code: vi.fn(async () => 'guest-code'), renew: vi.fn(async () => 'new-code'), lock: vi.fn(async () => {}),
    video: vi.fn(), end: vi.fn(async () => {}),
  };
  closeEvents = vi.fn();
  attempts = [];
  connectCamera = vi.fn<ConnectCamera>((options) => {
    let resolve!: () => void;
    let reject!: (e: Error) => void;
    const finished = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    const attempt: Attempt = {
      options, finished, active: true, resolve, reject,
      close: vi.fn(() => { attempt.active = false; }),
    };
    attempts.push(attempt);
    return attempt;
  });
  props = {
    api,
    openEvents: vi.fn((handlers) => { events = handlers; return closeEvents; }),
    connectCamera,
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

async function opened(connected = true) {
  render(() => <Box {...props} />);
  await waitFor(() => expect(props.openEvents).toHaveBeenCalled());
  events.state(state(), 'stream-1');
  await waitFor(() => expect(connectCamera).toHaveBeenCalledTimes(1));
  if (connected) {
    attempts[0]!.resolve();
    await attempts[0]!.finished;
  }
}

async function checked() {
  fireEvent.input(screen.getByLabelText(/GitHub link/), { target: { value: 'https://github.com/student/my-chip' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check' }));
  await screen.findByText(/FPGA file ready/);
}

describe('entry and access', () => {
  test('without access only the name, online state and scan instruction are shown, refreshed while visible', async () => {
    vi.useFakeTimers();
    api.view.mockResolvedValue(view(null));
    render(() => <Box {...props} />);
    expect(await screen.findByRole('heading', { name: 'Workshop box' })).toBeTruthy();
    expect(screen.getByText('online')).toBeTruthy();
    expect(screen.getByText('Scan the code on the box to see it.')).toBeTruthy();
    expect(screen.queryByRole('video')).toBeNull();
    expect(screen.queryByText(/Running:/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
    expect(props.openEvents).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.view).toHaveBeenCalledTimes(2);
  });

  test('the code leaves the address bar even when entering fails', async () => {
    window.history.replaceState(null, '', '/box#replaced-code');
    api.enter = vi.fn(async () => { throw new Error('This code has been replaced. Scan the new one on the box.'); });
    api.view.mockResolvedValue(view(null));
    render(() => <Box {...props} />);
    expect(await screen.findByText('This code has been replaced. Scan the new one on the box.')).toBeTruthy();
    expect(api.enter).toHaveBeenCalledWith('replaced-code');
    expect(window.location.hash).toBe('');
    expect(props.openEvents).not.toHaveBeenCalled();
  });

  test('a hash change enters the new code too', async () => {
    api.view.mockResolvedValueOnce(view(null)).mockResolvedValue(view('guest'));
    render(() => <Box {...props} />);
    await screen.findByText('Scan the code on the box to see it.');
    window.location.hash = '#another-code';
    fireEvent(window, new HashChangeEvent('hashchange'));
    await waitFor(() => expect(api.enter).toHaveBeenCalledWith('another-code'));
    expect(window.location.hash).toBe('');
    await waitFor(() => expect(props.openEvents).toHaveBeenCalled());
  });

  test('an expired events stream is told apart from a network hiccup', async () => {
    await opened();
    expect(await screen.findByRole('heading', { name: 'Running: Blinky' })).toBeTruthy();
    const checks = api.view.mock.calls.length;
    api.view.mockRejectedValueOnce(new Error('server unreachable'));
    events.error();
    await waitFor(() => expect(api.view).toHaveBeenCalledTimes(checks + 1));
    expect(screen.getByRole('heading', { name: 'Running: Blinky' })).toBeTruthy();
    expect(closeEvents).not.toHaveBeenCalled();
    api.view.mockResolvedValueOnce(view(null));
    events.error();
    expect(await screen.findByText('This code has been replaced. Scan the new one on the box.')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Running: Blinky' })).toBeNull();
    expect(closeEvents).toHaveBeenCalled();
    expect(attempts[0]!.close).toHaveBeenCalled();
  });

  test('with no box configured the page says so', async () => {
    api.view.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
    render(() => <Box {...props} />);
    expect(await screen.findByText('No box is set up.')).toBeTruthy();
  });
});

describe('watching and controls', () => {
  test('shows video, running details, eight outputs and eight read-only switches', async () => {
    await opened();
    expect(await screen.findByRole('heading', { name: 'Running: Blinky' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'student/my-chip' }).getAttribute('href')).toBe('https://github.com/student/my-chip');
    expect(screen.getByText('49858ea')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Outputs' }).querySelectorAll('.led')).toHaveLength(8);
    const switches = screen.getByRole('group', { name: 'Switches on the board' });
    expect(switches.querySelectorAll('.switch')).toHaveLength(8);
    expect(switches.querySelectorAll('button')).toHaveLength(0);
    expect(screen.getByLabelText('Switch 0: on')).toBeTruthy();
    expect(screen.getByLabelText('Output 0: on')).toBeTruthy();
    expect(screen.getByText('It stays until the box is switched off.')).toBeTruthy();
  });

  test('a box going offline hides controls and brings them back itself', async () => {
    await opened();
    expect(await screen.findByRole('button', { name: 'Reset' })).toBeTruthy();
    events.state(state({ online: false, board: 'missing', running: null, pins: null, problem: 'The box is not answering. Trying again.' }), 'stream-1');
    expect(await screen.findByText('The box is not answering. Trying again.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(attempts[0]!.close).toHaveBeenCalled();
    events.state(state(), 'stream-1');
    expect(await screen.findByRole('button', { name: 'Reset' })).toBeTruthy();
    expect(screen.getByLabelText(/GitHub link/)).toBeTruthy();
  });

  test('a checked project survives a moment without Wi-Fi', async () => {
    await opened();
    await checked();
    events.state(state({ online: false, board: 'missing', running: null, pins: null }), 'stream-1');
    expect(await screen.findByText('The box is offline. Waiting for it to come back.')).toBeTruthy();
    events.state(state(), 'stream-1');
    expect((await screen.findByRole('button', { name: 'Load onto the box' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByLabelText(/GitHub link/) as HTMLInputElement).value).toBe('https://github.com/student/my-chip');
  });

  test('a public box can be watched without a code, but not controlled', async () => {
    api.view.mockResolvedValue({ ...view(null), public: true });
    await opened();
    expect(await screen.findByRole('heading', { name: 'Running: Blinky' })).toBeTruthy();
    expect(screen.getByText('Scan the code on the box to load a design.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
    events.error();
    await waitFor(() => expect(api.view).toHaveBeenCalledTimes(2));
    expect(closeEvents).not.toHaveBeenCalled();
  });

  test('locked guests lose the load form, reset and clock immediately', async () => {
    await opened();
    expect(await screen.findByLabelText('Clock')).toBeTruthy();
    events.state(state({ locked: true }), 'stream-1');
    expect(await screen.findByText('Only the owner can load designs right now.')).toBeTruthy();
    expect(screen.queryByLabelText(/GitHub link/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
    expect(screen.queryByLabelText('Clock')).toBeNull();
    expect(screen.getByRole('group', { name: 'Outputs' })).toBeTruthy();
    events.state(state(), 'stream-1');
    expect(await screen.findByLabelText('Clock')).toBeTruthy();
  });

  test('everyone sees a load and its button stays off until it finishes', async () => {
    await opened();
    await checked();
    const load = screen.getByRole('button', { name: 'Load onto the box' }) as HTMLButtonElement;
    expect(load.disabled).toBe(false);
    events.state(state({ loading: { title: 'Blinky' } }), 'stream-1');
    expect(await screen.findByText('Loading Blinky…')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Load onto the box' }) as HTMLButtonElement).disabled).toBe(true);
    events.state(state(), 'stream-1');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Load onto the box' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Load onto the box' }));
    await waitFor(() => expect(api.load).toHaveBeenCalledWith('student', 'my-chip', SHA));
  });

  test('the clock can be typed while the box reports, stopped and stepped', async () => {
    await opened();
    const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
    fireEvent.click(await screen.findByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(api.reset).toHaveBeenCalled());
    const clock = screen.getByLabelText('Clock') as HTMLInputElement;
    expect(clock.value).toBe('10');
    expect(button('Step once').disabled).toBe(true);
    fireEvent.input(clock, { target: { value: '1.5' } });
    fireEvent.change(screen.getByLabelText('Clock unit'), { target: { value: '1000' } });
    events.state(state({ running: { ...running, clock: { ...running.clock } } }), 'stream-1');
    expect(clock.value).toBe('1.5');
    await waitFor(() => expect(button('Set clock').disabled).toBe(false));
    fireEvent.click(button('Set clock'));
    await waitFor(() => expect(api.clock).toHaveBeenCalledWith(1500));
    await waitFor(() => expect(button('Stop clock').disabled).toBe(false));
    fireEvent.click(button('Stop clock'));
    await waitFor(() => expect(api.clock).toHaveBeenCalledWith(0));
    events.state(state({ running: { ...running, wantHz: 0, clock: { setHz: 0, actualHz: 0 } } }), 'stream-1');
    await waitFor(() => expect(button('Step once').disabled).toBe(false));
    expect(screen.getByText(/The clock is stopped/)).toBeTruthy();
    fireEvent.click(button('Step once'));
    await waitFor(() => expect(api.step).toHaveBeenCalled());
    fireEvent.input(clock, { target: { value: '' } });
    await waitFor(() => expect(button('Start clock').disabled).toBe(false));
    fireEvent.click(button('Start clock'));
    expect((await screen.findByRole('alert')).textContent).toContain('Type a clock speed');
  });
});

describe('camera recovery', () => {
  test('video reconnects after the page was hidden and never has two active sessions', async () => {
    await opened();
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    expect(attempts[0]!.close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(connectCamera).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    fireEvent(document, new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(999);
    expect(connectCamera).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connectCamera).toHaveBeenCalledTimes(2);
    expect(attempts.filter((attempt) => attempt.active)).toHaveLength(1);
    attempts[1]!.resolve();
    await attempts[1]!.finished;
    events.state(state(), 'stream-2');
    expect(attempts[1]!.close).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(connectCamera).toHaveBeenCalledTimes(3);
    expect(attempts.filter((attempt) => attempt.active)).toHaveLength(1);
  });

  test('a failed connection backs off and shows the server message over the reserved video', async () => {
    await opened(false);
    vi.useFakeTimers();
    attempts[0]!.reject(new Error('All 20 video places are in use. Try again when someone leaves.'));
    await attempts[0]!.finished.catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByText('All 20 video places are in use. Try again when someone leaves.')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(1000);
    expect(connectCamera).toHaveBeenCalledTimes(2);
    attempts[1]!.reject(new Error('Camera unavailable'));
    await attempts[1]!.finished.catch(() => {});
    await vi.advanceTimersByTimeAsync(1999);
    expect(connectCamera).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(connectCamera).toHaveBeenCalledTimes(3);
    expect(document.querySelector('.box-video')).toBeTruthy();
  });
});

describe('owner controls', () => {
  test('the owner sees a scannable QR code, link, renewal and loading lock', async () => {
    api.view.mockResolvedValue(view('owner'));
    render(() => <Box {...props} />);
    expect((await screen.findByRole('img', { name: 'QR code for guest access' })).tagName).toBe('svg');
    expect(screen.getByText(`${window.location.origin}/box#guest-code`)).toBeTruthy();
    const lock = screen.getByRole('checkbox', { name: 'Only I can load' });
    fireEvent.click(lock);
    await waitFor(() => expect(api.lock).toHaveBeenCalledWith(true));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByRole('button', { name: 'New code' }));
    expect(confirm).toHaveBeenCalledWith('Everyone using the old code is cut off.');
    expect(api.renew).not.toHaveBeenCalled();
    await waitFor(() => expect((screen.getByRole('button', { name: 'New code' }) as HTMLButtonElement).disabled).toBe(false));
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'New code' }));
    await waitFor(() => expect(api.renew).toHaveBeenCalled());
    expect(await screen.findByText(`${window.location.origin}/box#new-code`)).toBeTruthy();
  });
});
