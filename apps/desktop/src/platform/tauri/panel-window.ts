/**
 * Panel window controls used by the panel header (pin / minimize / hide).
 *
 * Contract shared between the UI lot (calls these from the header buttons) and the
 * window lot (owns the implementation and the persistence in `settings.general.window`).
 * Keep the three function names and signatures stable.
 *
 * The window itself is driven by Rust (`windows.rs`): it also owns the Linux specifics (Mutter
 * forgets "always on top" when a window is unmapped, a minimised panel must not be restored by
 * the focus logic, ...), so these helpers only call its commands.
 */
import { invoke } from './ipc';
import { getSettingsStore } from '@/settings/store';

/** Minimize the panel to the taskbar / dock (restored from there, the tray or `opendive --show`). */
export async function minimizePanel(): Promise<void> {
  await invoke<void>('panel_minimize');
}

/**
 * Keep the panel above other windows (true) or let it behave like a normal window (false).
 * Applied at once and saved as `settings.general.window.alwaysOnTop` (the tray's "Always on top"
 * checkbox and the General settings follow, and the choice is applied again at the next start).
 */
export async function setPanelAlwaysOnTop(on: boolean): Promise<void> {
  const settings = getSettingsStore().getState();
  settings.update({ general: { window: { alwaysOnTop: on } } });
  // Apply first: the window reacts immediately even if saving is slow or fails.
  await invoke<void>('panel_set_always_on_top', { on });
  await settings.flush();
}

/** Hide the panel; the app keeps running in the tray. */
export async function hidePanelToTray(): Promise<void> {
  await invoke<void>('panel_hide');
}
