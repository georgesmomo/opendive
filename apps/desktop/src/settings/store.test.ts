import { describe, expect, it } from 'vitest';
import { createBus, createMemoryHub } from '@/app/bus';
import { createMemoryPersistence } from './persistence';
import { createSettingsStore } from './store';

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('settings store', () => {
  it('a change in one window is saved and picked up by another window', async () => {
    const hub = createMemoryHub();
    const persistence = createMemoryPersistence();
    const settingsWin = createSettingsStore({ persistence, bus: createBus(hub.connect(), 'settings'), debounceMs: 0 });
    const panelWin = createSettingsStore({ persistence, bus: createBus(hub.connect(), 'panel'), debounceMs: 0 });
    await settingsWin.getState().reload();
    await panelWin.getState().reload();
    expect(panelWin.getState().settings.general.theme).toBe('system');

    settingsWin.getState().update({ general: { theme: 'dark', language: 'fr' } });
    await settingsWin.getState().flush();
    await tick();
    expect(panelWin.getState().settings.general).toMatchObject({ theme: 'dark', language: 'fr' });
  });

  it('does not echo to the window that saved', async () => {
    const hub = createMemoryHub();
    const persistence = createMemoryPersistence();
    const a = createSettingsStore({ persistence, bus: createBus(hub.connect(), 'a'), debounceMs: 0 });
    a.getState().update({ instructions: 'be brief' });
    await a.getState().flush();
    await tick();
    expect(a.getState().settings.instructions).toBe('be brief');
    expect(a.getState().dirty).toBe(false);
  });

  it('repairs invalid stored values and reports issues', async () => {
    const store = createSettingsStore({ persistence: createMemoryPersistence({ version: 1, general: { theme: 'neon' } }) });
    await store.getState().reload();
    expect(store.getState().settings.general.theme).toBe('system');
    expect(store.getState().loaded).toBe(true);
    expect(store.getState().issues.length).toBeGreaterThan(0);
  });
});
