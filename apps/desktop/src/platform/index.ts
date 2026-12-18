import type { Platform } from '@opendive/core';
import { isTauri } from '@/app/window-kind';

let cached: Promise<Platform> | null = null;

/**
 * The native bridge for this window. Tauri implementation inside the app, otherwise the browser
 * mock (so `npm run dev` works in any browser). Memoised: one platform per webview.
 */
export function getPlatform(): Promise<Platform> {
  cached ??= isTauri()
    ? import('./tauri').then((m) => m.createTauriPlatform())
    : import('./mock').then((m) => m.createMockPlatform());
  return cached;
}

export function setPlatformForTests(p: Platform | null): void {
  cached = p ? Promise.resolve(p) : null;
}
