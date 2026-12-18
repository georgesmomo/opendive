/**
 * A valid `Settings` object for tests, derived from the real defaults.
 */
import type { Settings } from '../contracts/settings';
import { defaultSettings } from '../settings/defaults';

export type DeepPartial<T> = T extends Array<infer U> ? U[] : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

/**
 * `defaultSettings()` with test-friendly values: a mock orchestrator bound, instant cursor,
 * no min capture interval, English UI.
 */
export function baseTestSettings(): Settings {
  const s = defaultSettings();
  s.general.language = 'en';
  s.providers = [{ id: 'mock', kind: 'openai-compatible', label: 'Mock', enabled: true }];
  s.roles.orchestrator = { providerId: 'mock', model: 'orchestrator' };
  s.capture.minIntervalMs = 0;
  s.speed.cursor = 'instant';
  s.safety.maxStepsPerTask = 30;
  s.voice.enabled = false;
  s.onboardingDone = true;
  return s;
}

function merge(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      merge(target[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      target[k] = v;
    }
  }
}

/** Test settings with a deep-merged patch (arrays and `null` replace). */
export function makeTestSettings(patch: DeepPartial<Settings> = {}): Settings {
  const s = baseTestSettings();
  merge(s as unknown as Record<string, unknown>, patch as Record<string, unknown>);
  return s;
}
