/**
 * Tauri implementation of `Platform` (packages/core/src/contracts/platform.ts): every method is a
 * typed `invoke` of a Rust command (src-tauri/src), every `on…` a Tauri event listener returning an
 * unsubscribe. Errors reject as `NativeError` (`message` readable, `code` stable).
 *
 * Beyond `Platform`, `./tauri/shell` exports window / tray / focus helpers for the UI
 * (re-exported here): `panel`, `settingsWindow`, `overlayWindow`, `tray`, `app`,
 * `restorePreviousFocus`, `shortcuts`, `takeover`.
 */
import type { Platform } from '@opendive/core';
import { createAudioApi } from './tauri/audio';
import { tauriFetch } from './tauri/fetch';
import { createA11yApi, createAppsApi, createInputApi, createScreenApi } from './tauri/native';
import { createOverlayApi, type OverlayController } from './tauri/overlay';
import { createHistoryApi, createSecretsApi, createSkillsFsApi } from './tauri/storage';
import { createSystemApi } from './tauri/system';

export * from './tauri/shell';
export { NativeError } from './tauri/ipc';
export type { OverlayController } from './tauri/overlay';

export interface TauriPlatform extends Platform {
  overlay: OverlayController;
}

let selftestChecked = false;

export function createTauriPlatform(): TauriPlatform {
  const platform: TauriPlatform = {
    screen: createScreenApi(),
    input: createInputApi(),
    apps: createAppsApi(),
    a11y: createA11yApi(),
    overlay: createOverlayApi(),
    audio: createAudioApi(),
    secrets: createSecretsApi(),
    skillsFs: createSkillsFsApi(),
    history: createHistoryApi(),
    system: createSystemApi(),
    fetch: tauriFetch,
  };
  // E2E: `OPENDIVE_SELFTEST=<out.json>` runs a scripted pass over this platform in the panel.
  if (!selftestChecked) {
    selftestChecked = true;
    void import('./tauri/selftest').then((m) => m.maybeRunSelftest(platform)).catch((e) => console.error('[selftest]', e));
  }
  return platform;
}
