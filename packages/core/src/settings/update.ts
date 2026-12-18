import type { Settings } from '../contracts/settings';

export type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/**
 * Paths replaced as a whole instead of merged: bindings are complete objects (merging would keep
 * stale `temperature` etc.) and maps where a merge could never remove a key.
 */
const REPLACE_PATHS = new Set([
  'roles.orchestrator', 'roles.vision', 'roles.fast', 'roles.realtime', 'roles.stt', 'roles.tts',
  'roles.fallbacks', 'capture.target', 'skills.hotkeys',
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function merge(base: unknown, patch: unknown, path: string): unknown {
  if (patch === undefined) return base;
  if (!isPlainObject(patch) || !isPlainObject(base) || REPLACE_PATHS.has(path)) return patch;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = merge(base[k], v, path ? `${path}.${k}` : k);
  }
  return out;
}

/**
 * Immutable deep merge for the settings UI. Plain objects merge; arrays, `null` and the paths in
 * REPLACE_PATHS replace; `undefined` leaves the current value. The input is never mutated.
 */
export function updateSettings(settings: Settings, patch: DeepPartial<Settings>): Settings {
  return merge(settings, patch, '') as Settings;
}
