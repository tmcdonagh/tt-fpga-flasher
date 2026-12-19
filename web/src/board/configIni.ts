// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026, Tiny Tapeout LTD
// Adapted from Tiny Tapeout Commander (src/model/configIni.ts): always writes one
// design name, and leaves the inputs to the board's switches.

/**
 * Line-based editing of the board's config.ini, which the firmware reads when it
 * starts. Comments and other designs' sections are kept. The firmware only
 * recognises `[name]` alone on a line, and LF line endings.
 */

export const DESIGN_NAME = 'tt_um_web_flasher';

const EMPTY_CONFIG = `# Tiny Tapeout demo board user config file
# See https://github.com/TinyTapeout/tt-micropython-firmware for the available options.

[DEFAULT]
# project: project to load by default
project =
`;

const HEADER = /^\s*\[([^\]]*)\]\s*$/;

/** `start` is the header line, `end` is one past the section's last line. */
function findSection(lines: string[], name: string) {
  const start = lines.findIndex((line) => line.match(HEADER)?.[1]?.trim() === name);
  if (start < 0) return null;
  const next = lines.findIndex((line, i) => i > start && HEADER.test(line));
  return { start, end: next < 0 ? lines.length : next };
}

function trimEnd(lines: string[]) {
  while (lines.length && lines.at(-1)!.trim() === '') lines.pop();
}

/** Sets an option in an existing section, or removes it when `value` is null. */
function setOption(lines: string[], name: string, key: string, value: string | null) {
  const section = findSection(lines, name)!;
  const body = lines.slice(section.start + 1, section.end);
  const at = body.findIndex((line) => new RegExp(`^\\s*${key}\\s*=`).test(line));
  if (at >= 0) lines.splice(section.start + 1 + at, 1, ...(value === null ? [] : [`${key} = ${value}`]));
  else if (value !== null) {
    const last = body.findLastIndex((line) => line.trim() !== '');
    lines.splice(section.start + 2 + last, 0, `${key} = ${value}`);
  }
}

/** The board's config with our design as the one it starts with. */
export function makeStartupDesign(existing: string, clockHz: number): string {
  const lines = (existing.trim() ? existing : EMPTY_CONFIG).split(/\r?\n/);
  if (!findSection(lines, 'DEFAULT')) lines.unshift('[DEFAULT]', '');
  setOption(lines, 'DEFAULT', 'project', DESIGN_NAME);

  if (!findSection(lines, DESIGN_NAME)) {
    trimEnd(lines);
    lines.push('', `[${DESIGN_NAME}]`);
  }
  setOption(lines, DESIGN_NAME, 'clock_frequency', clockHz > 0 ? String(clockHz) : null);
  setOption(lines, DESIGN_NAME, 'mode', 'ASIC_MANUAL_INPUTS');
  trimEnd(lines);
  return lines.join('\n') + '\n';
}
