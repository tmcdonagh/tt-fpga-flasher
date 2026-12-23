import solid from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';
export default defineConfig({
  root: import.meta.dirname,
  plugins: [solid()],
  // Tests run in Node, which would otherwise pick Solid's server build.
  resolve: process.env.VITEST ? { conditions: ['browser', 'development', 'module', 'import', 'default'] } : {},
  build: { target: 'es2022' },
  server: { proxy: { '/api': 'http://localhost:8080', '/toolchain': 'http://localhost:8080' } },
  test: { name: 'web', environment: 'jsdom', include: ['test/**/*.test.{ts,tsx}'], server: { deps: { inline: [/solid-js/, /@solidjs/] } } },
});
