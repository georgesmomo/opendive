import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_command: string, _args?: Record<string, unknown>) => undefined);
vi.mock('./ipc', () => ({ invoke: (command: string, args?: Record<string, unknown>) => invoke(command, args) }));

import { createMemoryPersistence } from '@/settings/persistence';
import { createSettingsStore, setSettingsStoreForTests } from '@/settings/store';
import { hidePanelToTray, minimizePanel, setPanelAlwaysOnTop } from './panel-window';

describe('panel window controls', () => {
  const persistence = createMemoryPersistence();
  const store = createSettingsStore({ persistence, debounceMs: 0 });

  beforeEach(() => {
    invoke.mockClear();
    setSettingsStoreForTests(store);
  });
  afterEach(() => setSettingsStoreForTests(null));

  it('minimise and hide go to the Rust window commands', async () => {
    await minimizePanel();
    await hidePanelToTray();
    expect(invoke.mock.calls.map((c) => c[0])).toEqual(['panel_minimize', 'panel_hide']);
  });

  it('always on top is applied at once and persisted in general.window', async () => {
    await setPanelAlwaysOnTop(false);
    expect(invoke).toHaveBeenCalledWith('panel_set_always_on_top', { on: false });
    expect(store.getState().settings.general.window).toEqual({ alwaysOnTop: false, showInTaskbar: true });
    const saved = persistence.value() as { general: { window: { alwaysOnTop: boolean } } };
    expect(saved.general.window.alwaysOnTop).toBe(false);

    await setPanelAlwaysOnTop(true);
    expect(invoke).toHaveBeenLastCalledWith('panel_set_always_on_top', { on: true });
    expect((persistence.value() as { general: { window: { alwaysOnTop: boolean } } }).general.window.alwaysOnTop).toBe(true);
  });

  it('leaves the other general settings alone', async () => {
    store.getState().update({ general: { theme: 'dark', window: { showInTaskbar: false } } });
    await setPanelAlwaysOnTop(false);
    expect(store.getState().settings.general).toMatchObject({ theme: 'dark', window: { alwaysOnTop: false, showInTaskbar: false } });
  });

  it('still persists when the native call fails', async () => {
    invoke.mockRejectedValueOnce(new Error('no window'));
    await expect(setPanelAlwaysOnTop(false)).rejects.toThrow('no window');
    await store.getState().flush();
    expect((persistence.value() as { general: { window: { alwaysOnTop: boolean } } }).general.window.alwaysOnTop).toBe(false);
  });
});
