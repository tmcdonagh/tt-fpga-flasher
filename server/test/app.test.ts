import { expect, test } from 'vitest';
import { createApp } from '../src/app.ts';

test('healthz answers', async () => {
  const res = await createApp().request('/healthz');
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});
