import type { Settings } from '@opendive/core';

/** Where settings live. The store parses what `load()` returns leniently, so any JSON is fine. */
export interface SettingsPersistence {
  /** `null` when nothing was saved yet. */
  load(): Promise<unknown | null>;
  save(settings: Settings): Promise<void>;
}

export const SETTINGS_STORAGE_KEY = 'opendive.settings.v1';

/** Browser: localStorage (every tab / window of the same origin shares it). */
export function createLocalStoragePersistence(key = SETTINGS_STORAGE_KEY, storage?: Storage): SettingsPersistence {
  const get = () => {
    try {
      return storage ?? window.localStorage;
    } catch {
      return null;
    }
  };
  return {
    async load() {
      try {
        const raw = get()?.getItem(key);
        return raw ? (JSON.parse(raw) as unknown) : null;
      } catch {
        return null;
      }
    },
    async save(settings) {
      try {
        get()?.setItem(key, JSON.stringify(settings));
      } catch (e) {
        console.warn('[settings] could not save to localStorage', e);
      }
    },
  };
}

/** Demo / tests: nothing survives the page. */
export function createMemoryPersistence(initial: unknown | null = null): SettingsPersistence & { value: () => unknown | null } {
  let value: unknown | null = initial;
  return {
    async load() {
      return value === null ? null : (JSON.parse(JSON.stringify(value)) as unknown);
    },
    async save(settings) {
      value = JSON.parse(JSON.stringify(settings)) as unknown;
    },
    value: () => value,
  };
}

/**
 * Tauri: `@tauri-apps/plugin-store`, file `settings.json` in the app data dir, key `settings`.
 * (The integration lot may point this at the Rust-owned settings file instead: keep the interface.)
 */
export function createTauriStorePersistence(file = 'settings.json'): SettingsPersistence {
  const open = async () => {
    const { Store } = await import('@tauri-apps/plugin-store');
    return Store.load(file, { autoSave: false, defaults: {} });
  };
  let store: ReturnType<typeof open> | null = null;
  const get = () => (store ??= open());
  return {
    async load() {
      const s = await get();
      // Re-read the file: another window may have saved since this one opened the store.
      await s.reload?.({ ignoreDefaults: true }).catch(() => undefined);
      return (await s.get<unknown>('settings')) ?? null;
    },
    async save(settings) {
      const s = await get();
      await s.set('settings', settings);
      await s.save();
    },
  };
}
