import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';

/** WCAG's relative-luminance contrast formula. */
function contrast(a: string, b: string): number {
  const luminance = (hex: string) => {
    const full = /^#[0-9a-f]{3}$/i.test(hex) ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex;
    const channels = [1, 3, 5].map((at) => parseInt(full.slice(at, at + 2), 16) / 255)
      .map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

test('look C meets accessibility and narrow-layout rules without remote resources', async () => {
  const css = await readFile(join(import.meta.dirname, '../src/style.css'), 'utf8').catch(() => null);
  expect(css).not.toBeNull();
  if (css === null) return;
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const block = (selector: string) => [...css.matchAll(new RegExp(`(?:^|})\\s*${escape(selector)}\\s*\\{([^}]*)}`, 'gm'))].map((m) => m[1]!).join(';');
  const declaration = (selector: string, property: string) =>
    [...block(selector).matchAll(new RegExp(`(?:^|;)\\s*${escape(property)}\\s*:\\s*([^;]+)`, 'gm'))].at(-1)?.[1]?.trim() ?? '';
  const borderColor = (selector: string) => declaration(selector, 'border-color') || declaration(selector, 'border').split(' ').at(-1)!;
  const variables = Object.fromEntries([...block(':root').matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map((m) => [m[1], m[2]!.trim()]));
  const color = (value: string) => /^var\((--[\w-]+)\)$/.exec(value) ? variables[RegExp.$1]! : value;
  const bg = color('var(--bg)');
  const pairs: [string, string, string, number][] = [
    ['body text', declaration('body', 'color'), bg, 4.5],
    ['secondary text', declaration('.quiet', 'color'), bg, 4.5],
    ['links', declaration('a', 'color'), bg, 4.5],
    ['problems', declaration('.problem', 'color'), bg, 4.5],
    ['primary button text', declaration('.primary', 'color'), declaration('.primary', 'background'), 4.5],
    ['lit output numerals', declaration('.led.on', 'color'), declaration('.led.on', 'background'), 4.5],
    ['active input numerals', declaration('.switch[aria-checked=true]', 'color'), declaration('.switch[aria-checked=true]', 'background'), 4.5],
    ['hovered active input numerals', declaration('.switch[aria-checked=true]', 'color'), declaration('.switch[aria-checked=true]:hover:enabled', 'background'), 4.5],
    ['button outlines', borderColor('button'), bg, 3],
    ['text input outlines', borderColor('input:not([type])'), bg, 3],
    ['placeholder text', declaration('input::placeholder', 'color'), declaration('input:not([type])', 'background'), 4.5],
  ];
  for (const [name, foreground, background, minimum] of pairs) {
    expect(contrast(color(foreground), color(background)), name).toBeGreaterThanOrEqual(minimum);
  }
  for (const selector of [':focus-visible', 'button.plain:focus-visible']) {
    const [width, , outline] = declaration(selector, 'outline').split(' ');
    expect(parseFloat(width!), `${selector} outline width`).toBeGreaterThanOrEqual(2);
    expect(contrast(color(outline!), bg), `${selector} outline contrast`).toBeGreaterThanOrEqual(3);
  }
  expect(css).not.toMatch(/@import|url\s*\(|https?:/i);
  expect(declaration('.box-video', 'aspect-ratio')).toBe('16 / 9');
  for (const selector of ['.about', '.quiet', '.step-body', '.note', '.problem']) {
    expect(declaration(selector, 'overflow-wrap'), `${selector} wraps long content`).toBe('anywhere');
  }
});
