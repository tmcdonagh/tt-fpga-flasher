import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  root: import.meta.dirname,
  plugins: [solid()],
  build: { target: 'es2022' },
  server: { proxy: { '/api': 'http://localhost:8080' } },
  test: { name: 'web', environment: 'jsdom', include: ['test/**/*.test.{ts,tsx}'] },
});
