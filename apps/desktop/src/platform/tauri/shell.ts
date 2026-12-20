/**
 * App-shell helpers that are NOT part of `Platform`: panel / settings / overlay windows, tray,
 * launch-at-login, focus hand-back, shortcut backends, takeover watcher. For the UI.
 */
import type { Unsubscribe } from '@opendive/core';
import { EV, emitToWindow, invoke, on } from './ipc';

export interface OverlayGeometry {
  /** Physical px of the virtual desktop (origin = primary display top-left), like contract Points. */
  x: number;
  y: number;
  width: number;
  height: number;
  /** CSS px = (point - {x, y}) / scaleFactor. */
  scaleFactor: number;
  displays: number[];
  visible: boolean;
}

export type TrayAction = { action: 'mode'; mode: 'act' | 'guide' | 'ask' } | { action: 'pause' | 'resume' | 'stop' };

export interface PreviousWindow {
  id: string;
  pid?: number;
  title: string;
}

export interface ShortcutsStatus {
  backends: string[];
  sessionType?: 'x11' | 'wayland';
  /** Wayland: key grabs only fire while an OpenDive window has focus; offer `bindPortal()` / CLI flags. */
  grabsLimitedToXwayland: boolean;
  portal?: { available: boolean; version: number; bound: string[]; error?: string };
  cliHint: string;
}

export const panel = {
  show: () => invoke<void>('panel_show'),
  hide: () => invoke<void>('panel_hide'),
  /** Resolves to the new visibility. */
  toggle: () => invoke<boolean>('panel_toggle'),
  isVisible: () => invoke<boolean>('panel_is_visible'),
  /** Focusable again + activated like a pager would (the user clicked the composer). */
  claimKeyboard: () => invoke<void>('panel_claim_keyboard'),
  /** Logical px; `anchor: 'bottom'` grows upwards. Always kept on screen. */
  resize: (width: number, height: number, anchor?: 'top' | 'bottom') => invoke<void>('panel_resize', { width, height, anchor }),
  /** Physical px; no args = back to the default spot (top-center) and forget the remembered one. */
  reposition: (x?: number, y?: number) => invoke<void>('panel_reposition', { x, y }),
  onVisibility: (cb: (visible: boolean) => void): Unsubscribe => on<{ visible: boolean }>(EV.panelVisibility, (p) => cb(p.visible)),
};

export const settingsWindow = {
  open: (page?: string) => invoke<void>('settings_open', { page }),
  close: () => invoke<void>('settings_close'),
  /** In the settings window: navigation requests (tray, CLI `--settings page`, panel). */
  onNavigate: (cb: (page?: string) => void): Unsubscribe => on<{ page?: string | null }>(EV.navSettings, (p) => cb(p.page ?? undefined)),
};

export const overlayWindow = {
  show: () => invoke<OverlayGeometry>('overlay_show'),
  hide: () => invoke<OverlayGeometry>('overlay_hide'),
  /** Cover one display (index of `screen.displays()`) or all of them. */
  setTarget: (target: { display?: number; all?: boolean } = {}) => invoke<OverlayGeometry>('overlay_set_target', { target }),
  geometry: () => invoke<OverlayGeometry>('overlay_geometry'),
  /** In the overlay window. */
  onGeometry: (cb: (g: OverlayGeometry) => void): Unsubscribe => on<OverlayGeometry>(EV.overlayGeometry, cb),
};

export const tray = {
  setState: (state: { mode?: 'act' | 'guide' | 'ask'; acting?: boolean; paused?: boolean; autonomy?: 'supervised' | 'semi' | 'full' }) => invoke<void>('tray_set_state', { state }),
  /** In the panel window. */
  onAction: (cb: (a: TrayAction) => void): Unsubscribe => on<TrayAction>(EV.trayAction, cb),
};

export const app = {
  launchAtLogin: () => invoke<boolean>('app_launch_at_login'),
  setLaunchAtLogin: (enabled: boolean) => invoke<boolean>('app_set_launch_at_login', { enabled }),
  quit: () => invoke<void>('app_quit'),
  /** Tell every window (and Rust: launch-at-login) that settings were saved. */
  notifySettingsChanged: async () => {
    const { emit } = await import('@tauri-apps/api/event');
    await emit(EV.settingsChanged, {});
  },
};

/** Give focus back to the last active non-OpenDive window (call right after the user submits a task). */
export const restorePreviousFocus = () => invoke<{ restored: boolean; window?: PreviousWindow }>('focus_restore_previous');
export const previousWindow = () => invoke<PreviousWindow | null>('focus_previous_window');
/**
 * Task lifecycle hook: `acting` while the agent thinks/acts, false when the task ends or waits for
 * the user. Wayland: keeps the panel from holding the keyboard focus while the agent acts (it is
 * non-focusable then; clicks still work). Returns true when the panel gave the focus away.
 */
export const taskFocus = (acting: boolean) => invoke<boolean>('focus_task_state', { acting });

/** Session facts the UI needs to explain limits (Wayland). */
export interface OsInfo {
  platform: 'linux' | 'macos' | 'windows';
  version: string;
  sessionType?: 'x11' | 'wayland';
  /** `x11` | `gnome-wayland` | `unsupported` (Linux only). */
  nativeBackend?: string;
  /** Test sandboxes only: [from prefix, to prefix] applied to outgoing HTTP requests (see fetch.ts). */
  testUrlRewrite?: [string, string];
  capabilities?: {
    keyboardTakeover: boolean;
    mouseTakeover: boolean;
    windowList: boolean;
    primaryMonitorOnly: boolean;
    hideSelf: boolean;
    sharingIndicator: boolean;
    clipboardTypingFallback: boolean;
  };
}
export const osInfo = () => invoke<OsInfo>('system_os');

export interface GnomeShortcutStatus {
  installed: boolean;
  /** GNOME spelling, e.g. `<Control>space`. */
  binding?: string | null;
  command?: string | null;
}
/**
 * GNOME custom keyboard shortcut running `opendive --toggle` (works over native Wayland windows,
 * unlike OpenDive's own key grabs). `install`/`remove` WRITE THE USER'S GNOME SETTINGS: call only
 * on an explicit user action. `accelerator` defaults to the registered panel toggle shortcut.
 */
export const gnomeShortcut = (action: 'status' | 'install' | 'remove', accelerator?: string) =>
  invoke<GnomeShortcutStatus>('system_gnome_shortcut', { action, accelerator });

export const shortcuts = {
  status: () => invoke<ShortcutsStatus>('system_shortcuts_status'),
  /** Wayland: bind the current shortcuts through the desktop portal. SHOWS A DESKTOP DIALOG: user action only. */
  bindPortal: () => invoke<string[]>('system_bind_portal_shortcuts'),
};

/** Takeover watcher (od-input): start when a task starts acting, stop when it ends. */
export const takeover = {
  start: () => invoke<void>('input_watch_start'),
  stop: () => invoke<void>('input_watch_stop'),
  /** Abort the input action in flight (stop button). */
  cancelAction: () => invoke<void>('input_cancel'),
};

export const audioModels = {
  delete: (id: string) => invoke<void>('audio_delete_local_model', { id }),
};

export const screenBackend = () => invoke<string>('screen_backend');

export { emitToWindow };
