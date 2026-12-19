import { createStore, type StoreApi } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { defaultSettings, parseSettings, updateSettings, type DeepPartial } from '@opendive/core/settings';
import type { Settings } from '@opendive/core';
import type { Bus } from '@/app/bus';
import { getBus } from '@/app/bus';
import { isTauri } from '@/app/window-kind';
import {
  createLocalStoragePersistence,
  createMemoryPersistence,
  createTauriStorePersistence,
  SETTINGS_STORAGE_KEY,
  type SettingsPersistence,
} from './persistence';

export interface SettingsState {
  settings: Settings;
  /** True once the first `load()` finished (defaults are shown before that). */
  loaded: boolean;
  /** Repairs made while parsing the stored file (invalid values replaced by defaults…). */
  issues: string[];
  /** A change is waiting to be written. */
  dirty: boolean;
}

export interface SettingsActions {
  /** Deep-merge a patch (core `updateSettings` semantics) and schedule a save. */
  update(patch: DeepPartial<Settings>): void;
  /** Replace everything (import, reset) and schedule a save. */
  replace(settings: Settings): void;
  /** Read persistence again (initial load, or another window saved). Local unsaved edits are flushed first. */
  reload(): Promise<void>;
  /** Write pending changes now and tell the other windows. */
  flush(): Promise<void>;
}

export type SettingsStore = StoreApi<SettingsState & SettingsActions>;

export interface SettingsStoreOptions {
  persistence: SettingsPersistence;
  /** Used to tell the other windows; they reload on `settings-changed`. */
  bus?: Bus;
  debounceMs?: number;
}

export function createSettingsStore({ persistence, bus, debounceMs = 250 }: SettingsStoreOptions): SettingsStore {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let writing: Promise<void> = Promise.resolve();

  const store: SettingsStore = createStore<SettingsState & SettingsActions>()((set, get) => {
    const schedule = () => {
      set({ dirty: true });
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void get().flush(), debounceMs);
    };
    return {
      settings: defaultSettings(),
      loaded: false,
      issues: [],
      dirty: false,
      update(patch) {
        set({ settings: updateSettings(get().settings, patch) });
        schedule();
      },
      replace(settings) {
        set({ settings });
        schedule();
      },
      async reload() {
        if (get().dirty) await get().flush();
        await writing;
        let raw: unknown = null;
        try {
          raw = await persistence.load();
        } catch (e) {
          // An unreadable store must not leave the windows blank: fall back to defaults.
          console.error('[settings] load failed, using defaults', e);
          if (get().loaded) return;
        }
        const { settings, issues } = parseSettings(raw ?? {});
        // Do not clobber an edit made while we were reading.
        if (get().dirty) return;
        set({ settings, issues, loaded: true });
      },
      flush() {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        if (!get().dirty) return writing;
        const snapshot = get().settings;
        set({ dirty: false });
        writing = writing
          .then(() => persistence.save(snapshot))
          .then(() => bus?.publish({ type: 'settings-changed' }))
          .catch((e) => {
            console.error('[settings] save failed', e);
            set({ dirty: true });
          });
        return writing;
      },
    };
  });

  bus?.on('settings-changed', () => void store.getState().reload());
  return store;
}

// ───────────────────────────── per-window singleton ─────────────────────────────

let singleton: SettingsStore | null = null;

/** `?demo=…` must never overwrite the user's real settings. */
export function isDemoRequested(search = window.location.search): boolean {
  const v = new URLSearchParams(search).get('demo');
  return v !== null && v !== '0' && v !== 'false';
}

function readBrowserSettings(): unknown | null {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    return null;
  }
}

export function getSettingsStore(): SettingsStore {
  if (!singleton) {
    // demo: starts from the browser's saved settings (language, models: screenshots of any language),
    // but every change stays in memory
    const persistence = isDemoRequested()
      ? createMemoryPersistence(readBrowserSettings())
      : isTauri()
        ? createTauriStorePersistence()
        : createLocalStoragePersistence();
    singleton = createSettingsStore({ persistence, bus: getBus() });
    window.addEventListener('pagehide', () => void singleton?.getState().flush());
    window.addEventListener('beforeunload', () => void singleton?.getState().flush());
  }
  return singleton;
}

export function setSettingsStoreForTests(s: SettingsStore | null): void {
  singleton = s;
}

/** React hook over the per-window store. */
export function useSettings<T>(selector: (s: SettingsState & SettingsActions) => T, store: SettingsStore = getSettingsStore()): T {
  return useStore(store, selector);
}
