import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, expect, test, vi } from 'vitest';
import type { RepoStatus } from '../../shared/types';
import { App } from '../src/ui/App';
import { EXAMPLE_GROUPS } from '../src/ui/Examples';

afterEach(cleanup);

function show(menu: boolean) {
  const repo = vi.fn((_link: string) => new Promise<RepoStatus>(() => {}));
  const examples = vi.fn(async () => ['somebody/plain-example']);
  render(() => <App api={{ repo, examples, bitstream: vi.fn() }} connect={null} {...(menu && { exampleGroups: EXAMPLE_GROUPS })} />);
  return { repo, examples };
}

test('the menu shows one open group and keeps the rest closed', () => {
  show(true);
  expect([...document.querySelectorAll('details')].map((d) => d.open)).toEqual([true, false, false]);
});

test('trying an example fills in the link and checks it', async () => {
  const { repo, examples } = show(true);
  fireEvent.click(screen.getByRole('button', { name: 'Try Name Invaders' }));
  await waitFor(() => expect(repo).toHaveBeenCalledWith('tmcdonagh/tt-name-invaders'));
  expect((screen.getByLabelText(/GitHub link/) as HTMLInputElement).value).toBe('tmcdonagh/tt-name-invaders');
  expect(examples).not.toHaveBeenCalled();
});

test('the figure 8 shows how it works in Wokwi, and links to GitHub too', () => {
  show(true);
  const links = [...screen.getByText('7-segment figure 8').closest('li')!.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')]);
  expect(links).toEqual([
    ['How it works', 'https://wokwi.com/projects/478982932458958849'],
    ['See it on GitHub', 'https://github.com/tmcdonagh/tt-7-segment-figure-8'],
  ]);
});

test('only templates can be made yours', () => {
  show(true);
  const links = [...document.querySelectorAll('a')].map((a) => a.getAttribute('href')).filter((href) => href?.endsWith('/generate'));
  expect(links).toEqual(['tt-name-invaders', 'tt-name-speller', 'tt-dice', 'tt-combination-lock', 'tt-logic-gates', 'tt-bouncing-name']
    .map((repo) => `https://github.com/tmcdonagh/${repo}/generate`));
});

test('without a menu the page keeps its plain list', async () => {
  show(false);
  expect(await screen.findByRole('button', { name: 'somebody/plain-example' })).toBeTruthy();
  expect(document.querySelector('details')).toBeNull();
});
