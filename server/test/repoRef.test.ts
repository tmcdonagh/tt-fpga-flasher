import { expect, test } from 'vitest';
import { parseRepoRef } from '../src/repoRef.ts';

test.each([
  'a/b', ' https://github.com/a/b ', 'http://github.com/a/b', 'github.com/a/b.git',
  'https://github.com/a/b/tree/main/src', 'https://github.com/a/b?tab=readme', 'https://github.com/a/b#readme',
  'git@github.com:a/b.git', 'https://www.github.com/a/b/', 'HTTPS://GitHub.com/a/b',
])('understands %j', (text) => {
  expect(parseRepoRef(text)).toEqual({ owner: 'a', repo: 'b' });
});

test('keeps dots, dashes and underscores in repo names', () => {
  expect(parseRepoRef('my-org/my_chip.v2')).toEqual({ owner: 'my-org', repo: 'my_chip.v2' });
});

test.each(['https://wokwi.com/projects/123', 'wokwi.com/projects/123', 'https://www.wokwi.com/projects/1'])(
  'recognises the Wokwi link %j', (text) => {
    expect(parseRepoRef(text)).toEqual({ error: 'wokwi_link' });
  });

test.each([
  '', 'a', 'https://gitlab.com/a/b', 'https://github.com.evil.com/a/b', 'https://evil.com/github.com/a/b',
  'https://github.com@evil.com/a/b', '../b', 'a/..', 'a/.', 'a/b c', 'a/b%2fc', 'https://github.com/a', 'a/b/c', 'x'.repeat(5000),
])('rejects %j', (text) => {
  expect(parseRepoRef(text)).toEqual({ error: 'bad_link' });
});
