import { createSignal } from 'solid-js';
import type { ClockLimit, DesignInfo } from '../../../shared/types.ts';
import type { Board } from '../board/board.ts';
import type { Running } from './Controls.tsx';

/** Asks the person for a board and connects to it; null in browsers without Web Serial. */
export type Connect = (() => Promise<Board>) | null;

export interface ToLoad {
  bin: Uint8Array;
  sha256: string;
  title: string;
  /** Where the design came from, like "owner/repo". */
  from: string;
  /** The commit, for designs that have one. */
  sha: string | null;
  clockHz: number;
  clockFrom: DesignInfo['clockFrom'];
  limit: ClockLimit;
}

export type BoardSession = ReturnType<typeof createBoardSession>;

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The connected board and what runs on it. */
export function createBoardSession(connectBoard: () => Connect) {
  const [board, setBoard] = createSignal<Board | null>(null);
  const [connecting, setConnecting] = createSignal(false);
  const [isChip, setIsChip] = createSignal(false);
  const [problem, setProblem] = createSignal('');
  const [progress, setProgress] = createSignal<number | null>(null);
  const [settingClock, setSettingClock] = createSignal(false);
  const [running, setRunning] = createSignal<Running | null>(null);

  const connect = async () => {
    setProblem('');
    setIsChip(false);
    setConnecting(true);
    try {
      const found = await connectBoard()!();
      if (found.kind !== 'fpga') {
        await found.disconnect();
        if (found.kind === 'asic') setIsChip(true);
        else setProblem("This doesn't look like a Tiny Tapeout board.");
        return;
      }
      found.onLost(() => {
        setBoard(null);
        setRunning(null);
        setProgress(null);
        setProblem('The board was disconnected. Check the cable, then connect again.');
      });
      setBoard(found);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'NotFoundError') return; // They closed the chooser.
      setProblem(e instanceof DOMException ? "Can't open the board. Is it in use by another tab or program?" : text(e));
    } finally {
      setConnecting(false);
    }
  };

  const load = async (keep: boolean, get: () => Promise<ToLoad>) => {
    const target = board()!;
    setProblem('');
    setRunning(null);
    setProgress(0);
    try {
      const { bin, sha256, title, from, sha, clockHz: wantHz, clockFrom, limit } = await get();
      const clock = await target.load(bin, sha256, { wantHz, limit }, setProgress);
      const kept = keep && await save(target, clock.setHz);
      if (board() === target) setRunning({ title, from, sha, kept, designHz: wantHz, clockFrom, wantHz, limit, clock });
    } catch (e) {
      if (board() === target) setProblem(text(e));
    } finally {
      setProgress(null);
    }
  };
  const save = async (target: Board, setHz: number, trouble = "The design is running, but saving it failed. It won't survive a power cycle.") => {
    try {
      await target.keepAfterPowerOff(setHz);
      return true;
    } catch {
      if (board() === target) setProblem(trouble);
      return false;
    }
  };
  const changeClock = async (wantHz: number) => {
    const target = board()!;
    const now = running()!;
    setSettingClock(true);
    try {
      const clock = await target.setClock(wantHz, now.limit);
      // The design itself is already saved; only its clock could stay behind.
      if (now.kept) await save(target, clock.setHz, "The new clock is running, but it couldn't be saved. After a power cycle the design starts with its earlier clock.");
      if (board() === target) setRunning({ ...now, wantHz, clock });
    } finally {
      setSettingClock(false);
    }
  };

  return { board, connecting, isChip, problem, setProblem, progress, settingClock, running, connect, load, changeClock,
    canConnect: () => connectBoard() !== null };
}
