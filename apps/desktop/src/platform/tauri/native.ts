/** screen / input / apps / a11y: thin `invoke` wrappers over the od-* crates. */
import type { A11yApi, AppsApi, InputApi, ScreenApi, UserActivity, WindowInfo } from '@opendive/core';
import { EV, invoke, on } from './ipc';

export function createScreenApi(): ScreenApi {
  return {
    capture: (opts) => invoke('screen_capture', { opts }),
    probeChange: (target) => invoke('screen_probe_change', { target }),
    displays: () => invoke('screen_displays'),
  };
}

export function createInputApi(): InputApi {
  return {
    perform: (action, opts) => invoke('input_perform', { action, opts: opts ?? null }),
    cursorPosition: () => invoke('input_cursor_position'),
    onUserActivity: (cb) => on<UserActivity>(EV.userActivity, cb),
  };
}

export function createAppsApi(): AppsApi {
  return {
    windows: () => invoke<WindowInfo[]>('apps_windows'),
    activeWindow: () => invoke<WindowInfo | null>('apps_active_window'),
    focus: (windowId) => invoke('apps_focus', { windowId }),
    launch: (nameOrPath, args) => invoke('apps_launch', { nameOrPath, args: args ?? [] }),
    installed: () => invoke('apps_installed'),
  };
}

export function createA11yApi(): A11yApi {
  return {
    available: () => invoke('a11y_available'),
    snapshot: (opts) => invoke('a11y_snapshot', { opts }),
    pageText: (opts) => invoke('a11y_page_text', { opts }),
    activateItem: (n) => invoke('a11y_activate_item', { n }),
  };
}
