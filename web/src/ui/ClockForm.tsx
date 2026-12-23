import { createEffect, createMemo, createSignal, For } from 'solid-js';

export const UNITS = [['Hz', 1], ['kHz', 1e3], ['MHz', 1e6]] as const;

/** Setting, stopping and stepping a design's clock. */
export function ClockForm(props: {
  /** What the board was last asked for; 0 is stopped. */
  setHz: number;
  busy: boolean;
  onClock: (hz: number) => void;
  onStep: () => void;
  onReset: () => void;
  onProblem: (message: string) => void;
}) {
  const [amount, setAmount] = createSignal('');
  const [unit, setUnit] = createSignal(1);
  // Only a changed clock may replace what somebody is typing. A stopped one
  // leaves the last speed in place, ready to start again.
  const boardHz = createMemo(() => props.setHz);
  createEffect(() => {
    const hz = boardHz();
    if (hz <= 0) return;
    const size = UNITS.findLast(([, size]) => hz >= size)?.[1] ?? 1;
    setUnit(size);
    setAmount(String(hz / size));
  });
  const set = (e: Event) => {
    e.preventDefault();
    const hz = Math.round(Number(amount()) * unit());
    if (!amount().trim() || !Number.isFinite(hz) || hz < 0) return props.onProblem('Type a clock speed, like 10.');
    props.onClock(hz);
  };

  return (
    <form class="clock" onSubmit={set} noValidate>
      <label for="clock">Clock</label>
      <span class="clock-speed">
        <input id="clock" type="number" inputMode="decimal" min="0" step="any" autocomplete="off"
          value={amount()} onInput={(e) => setAmount(e.currentTarget.value)} />
        <select aria-label="Clock unit" onChange={(e) => setUnit(Number(e.currentTarget.value))}>
          <For each={UNITS}>{([name, size]) => <option value={size} selected={unit() === size}>{name}</option>}</For>
        </select>
      </span>
      <button type="submit" disabled={props.busy}>{props.setHz > 0 ? 'Set clock' : 'Start clock'}</button>
      <button type="button" disabled={props.busy || props.setHz <= 0} onClick={() => props.onClock(0)}>Stop clock</button>
      <button type="button" disabled={props.busy || props.setHz > 0} onClick={() => props.onStep()}>Step once</button>
      <button type="button" disabled={props.busy} onClick={() => props.onReset()}>Reset</button>
    </form>
  );
}
