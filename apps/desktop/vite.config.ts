import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));
const host = process.env.TAURI_DEV_HOST;

// The version is the repository's `VERSION` file (scripts/version.sh). It is only the first paint and the
// browser/test fallback: in the app, the Rust side reports the build (`app_build_info`, src/lib/build-info.ts).
const appVersion = fs.readFileSync(path.resolve(here, '../../VERSION'), 'utf8').trim();
// Same rule as src-tauri/build.rs: OPENDIVE_CHANNEL, else dev for debug builds and stable for release builds.
const appChannel = (command: string) => {
  const c = (process.env.OPENDIVE_CHANNEL ?? '').trim().toLowerCase();
  if (/^[a-z0-9-]{1,16}$/.test(c)) return c;
  return command === 'serve' || process.env.TAURI_ENV_DEBUG === 'true' ? 'dev' : 'stable';
};

// https://v2.tauri.app/start/frontend/vite/
export default defineConfig(({ command }) => ({
  define: {
    __OPENDIVE_VERSION__: JSON.stringify(appVersion),
    __OPENDIVE_CHANNEL__: JSON.stringify(appChannel(command)),
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${path.resolve(here, './src')}/` },
      // Consume the agent core as TypeScript source (no build step):
      // `@opendive/core` is the contracts barrel, `@opendive/core/<dir>` a module folder.
      { find: /^@opendive\/core$/, replacement: path.resolve(here, '../../packages/core/src/index.ts') },
      { find: /^@opendive\/core\/(.+)$/, replacement: `${path.resolve(here, '../../packages/core/src')}/$1` },
    ],
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: 'ws', host, port: 1421 } : undefined,
    watch: { ignored: ['**/src-tauri/**'] },
    fs: { allow: [path.resolve(here, '../..')] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  build: {
    // Tauri uses WebKitGTK on Linux, WebView2 on Windows, WKWebView on macOS
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari14',
    minify: !process.env.TAURI_ENV_DEBUG,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    // The settings-page tests type through userEvent in jsdom; with 11 workers in parallel a long one
    // can exceed 5 s, time out, and keep typing into the next test's DOM.
    testTimeout: 30_000,
  },
}));
