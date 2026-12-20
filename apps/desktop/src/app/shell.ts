/**
 * `AppShell`: the window / tray / focus helpers the PANEL needs, behind one small interface so the
 * panel logic is testable and also runs in a plain browser.
 *
 *  - Tauri:   thin adapter over `platform/tauri/shell.ts` (native bridge, finished by the integration lot)
 *  - Browser: no native windows; "settings" opens a tab and navigates it through the bus
 */
import type { AgentMode, AutonomyLevel, Unsubscribe } from '@opendive/core';
import { getBus, type SettingsPageId } from './bus';
import { isTauri } from './window-kind';

export type TrayAction = { action: 'mode'; mode: AgentMode } | { action: 'autonomy'; level: AutonomyLevel } | { action: 'pause' | 'resume' | 'stop' };

export interface AppShell {
  readonly native: boolean;
  panel: {
    toggle(): Promise<void>;
    show(): Promise<void>;
    hide(): Promise<void>;
    /** Give the panel the keyboard focus (confirmation cards are answered with Y / N). */
    focus?(): Promise<void>;
    /**
     * The user clicked the composer: make the panel focusable again and activate it like a pager
     * would, so the click always gives it the keyboard.
     */
    claimKeyboard?(): Promise<void>;
    /** Logical px. */
    resize(width: number, height: number, anchor?: 'top' | 'bottom'): Promise<void>;
    onVisibility(cb: (visible: boolean) => void): Unsubscribe;
  };
  openSettings(page?: SettingsPageId): Promise<void>;
  tray: {
    setState(s: { mode?: AgentMode; acting?: boolean; paused?: boolean; autonomy?: AutonomyLevel }): Promise<void>;
    onAction(cb: (a: TrayAction) => void): Unsubscribe;
  };
  takeover: { start(): Promise<void>; stop(): Promise<void>; cancelAction(): Promise<void> };
  /** Hand the keyboard focus back to the app that was active before the panel. */
  restoreFocus(): Promise<void>;
}

const noop = async () => undefined;
const noopUnsub: Unsubscribe = () => {};

export function createBrowserShell(): AppShell {
  return {
    native: false,
    panel: {
      toggle: noop,
      show: noop,
      hide: noop,
      resize: noop,
      onVisibility: () => noopUnsub,
    },
    async openSettings(page) {
      const url = `${window.location.pathname}?window=settings${page ? `&page=${page}` : ''}`;
      const w = window.open(url, 'opendive-settings');
      // An already open tab only needs the navigation message.
      setTimeout(() => getBus().publish({ type: 'open-settings', page }), w ? 600 : 0);
    },
    tray: { setState: noop, onAction: () => noopUnsub },
    takeover: { start: noop, stop: noop, cancelAction: noop },
    restoreFocus: noop,
  };
}

export async function createTauriShell(): Promise<AppShell> {
  const m = await import('@/platform/tauri');
  const swallow = <T,>(p: Promise<T>) => p.then(() => undefined).catch((e) => console.warn('[shell]', e));
  return {
    native: true,
    panel: {
      toggle: () => swallow(m.panel.toggle()),
      show: () => swallow(m.panel.show()),
      hide: () => swallow(m.panel.hide()),
      focus: async () => {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        await swallow(getCurrentWindow().setFocus());
      },
      claimKeyboard: () => swallow(m.panel.claimKeyboard()),
      resize: (w, h, a) => swallow(m.panel.resize(w, h, a)),
      onVisibility: (cb) => m.panel.onVisibility(cb),
    },
    openSettings: (page) => swallow(m.settingsWindow.open(page)),
    tray: {
      setState: (s) => swallow(m.tray.setState(s)),
      onAction: (cb) => m.tray.onAction(cb),
    },
    takeover: {
      start: () => swallow(m.takeover.start()),
      stop: () => swallow(m.takeover.stop()),
      cancelAction: () => swallow(m.takeover.cancelAction()),
    },
    restoreFocus: () => swallow(m.restorePreviousFocus()),
  };
}

let shared: Promise<AppShell> | null = null;
export function getAppShell(): Promise<AppShell> {
  shared ??= isTauri() ? createTauriShell() : Promise.resolve(createBrowserShell());
  return shared;
}
export function setAppShellForTests(s: AppShell | null): void {
  shared = s ? Promise.resolve(s) : null;
}
