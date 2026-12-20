/**
 * Lenient settings parsing, migration, export and import.
 *
 * `parseSettings` never throws: it walks the zod schema next to the defaults, keeps every valid
 * value, replaces invalid ones by the default and reports each replacement as an issue.
 */
import type { z } from 'zod';
import type { Settings } from '../contracts/settings';
import { canonicalLanguage } from '../i18n/languages';
import { defaultSettings } from './defaults';
import { SETTINGS_VERSION, settingsSchema } from './schema';

export interface ParseResult {
  settings: Settings;
  /** Human-readable problems that were repaired (invalid value, unknown key, newer version…). */
  issues: string[];
}

// ───────────────────────────── helpers ─────────────────────────────

type AnyZod = z.ZodType & {
  def: { type: string; element?: z.ZodType; valueType?: z.ZodType; keyType?: z.ZodType };
  shape?: Record<string, z.ZodType>;
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function clone<T>(v: T): T {
  return v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T);
}

function join(path: string, key: string | number): string {
  if (typeof key === 'number') return `${path}[${key}]`;
  return path ? `${path}.${key}` : key;
}

function describe(err: z.ZodError): string {
  const first = err.issues[0];
  if (!first) return 'invalid value';
  const sub = first.path.length > 0 ? ` (${first.path.join('.')})` : '';
  return `${first.message}${sub}`;
}

/** Walk the schema next to `def`, repairing `raw` leaf by leaf. */
function coerce(schema: z.ZodType, raw: unknown, def: unknown, path: string, issues: string[]): unknown {
  const node = schema as AnyZod;
  const type = node.def.type;

  if (type === 'object' && node.shape && isPlainObject(def)) {
    if (raw === undefined) return clone(def);
    if (!isPlainObject(raw)) {
      issues.push(`${path}: expected an object, using defaults`);
      return clone(def);
    }
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(node.shape)) {
      const sub = node.shape[key] as z.ZodType;
      const v = coerce(sub, raw[key], def[key], join(path, key), issues);
      if (v !== undefined) out[key] = v;
    }
    for (const key of Object.keys(raw)) {
      if (!(key in node.shape)) issues.push(`${join(path, key)}: unknown setting ignored`);
    }
    return out;
  }

  if (type === 'array' && node.def.element) {
    if (raw === undefined) return clone(def);
    if (!Array.isArray(raw)) {
      issues.push(`${path}: expected a list, using default`);
      return clone(def);
    }
    const out: unknown[] = [];
    raw.forEach((item, i) => {
      const r = node.def.element!.safeParse(item);
      if (r.success) out.push(r.data);
      else issues.push(`${join(path, i)}: ${describe(r.error)}, entry dropped`);
    });
    return out;
  }

  if (type === 'record' && node.def.valueType) {
    if (raw === undefined) return clone(def);
    if (!isPlainObject(raw)) {
      issues.push(`${path}: expected a map, using default`);
      return clone(def);
    }
    const out: Record<string, unknown> = {};
    for (const [k, item] of Object.entries(raw)) {
      const r = node.def.valueType.safeParse(item);
      if (r.success) out[k] = r.data;
      else issues.push(`${join(path, k)}: ${describe(r.error)}, entry dropped`);
    }
    return out;
  }

  // Leaf (primitive, enum, union, nullable binding, optional field…): all or nothing.
  if (raw === undefined) return clone(def);
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  issues.push(`${path}: ${describe(r.error)}, using default`);
  return clone(def);
}

// ───────────────────────────── migration ─────────────────────────────

/** `MIGRATIONS[n]` upgrades a settings object from version n to n + 1. Add an entry when v2 appears. */
const MIGRATIONS: Record<number, (raw: Record<string, unknown>) => Record<string, unknown>> = {};

/**
 * Bring a raw settings object (any shape) to the current version. Does not validate; feed the
 * result to `parseSettings`, which calls this itself.
 */
export function migrateSettings(raw: unknown): { data: Record<string, unknown>; issues: string[] } {
  const issues: string[] = [];
  if (!isPlainObject(raw)) {
    if (raw !== undefined && raw !== null) issues.push('settings: expected an object, using defaults');
    return { data: {}, issues };
  }
  let data: Record<string, unknown> = { ...raw };
  let version = data.version;
  if (version === undefined) {
    version = SETTINGS_VERSION;
  } else if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    issues.push(`version: ${JSON.stringify(version)} is not a valid version, assuming ${SETTINGS_VERSION}`);
    version = SETTINGS_VERSION;
  }
  let v = version as number;
  if (v > SETTINGS_VERSION) {
    issues.push(`version: file was written by a newer OpenDive (v${v}), unknown settings are ignored`);
    v = SETTINGS_VERSION;
  }
  while (v < SETTINGS_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) {
      issues.push(`version: no migration from v${v}, using what can be read`);
      break;
    }
    data = step(data);
    v += 1;
  }
  data.version = SETTINGS_VERSION;
  return { data, issues };
}

// ───────────────────────────── parse ─────────────────────────────

/** Never throws. Always returns a complete, valid `Settings`. */
export function parseSettings(raw: unknown): ParseResult {
  const defaults = defaultSettings();
  try {
    const migrated = migrateSettings(raw);
    deriveAutonomy(migrated.data);
    const issues = [...migrated.issues];
    const fixed = coerce(settingsSchema, migrated.data, defaults, '', issues) as Settings;
    normalise(fixed, issues);
    // Final safety net: the walk above should always produce a valid object.
    const check = settingsSchema.safeParse(fixed);
    if (!check.success) {
      issues.push(`settings: ${describe(check.error)}, using defaults`);
      return { settings: defaults, issues };
    }
    return { settings: check.data as Settings, issues };
  } catch (e) {
    return { settings: defaults, issues: [`settings: unreadable (${e instanceof Error ? e.message : String(e)}), using defaults`] };
  }
}

/**
 * Autonomy levels (0.6.0): a file written before them only has `safety.confirm`. It keeps its exact
 * behaviour: `sensitive` (the default, almost everyone) → semi-autopilot, `always` → supervised,
 * `never` (the user turned confirmations off on purpose, after a warning) → full autopilot until
 * turned off, warning counted as read. Runs before the walk, which would fill the default instead.
 */
function deriveAutonomy(data: Record<string, unknown>): void {
  if (!isPlainObject(data.safety) || data.safety.autonomy !== undefined) return;
  // a copy: the caller's object is never changed
  const safety: Record<string, unknown> = { ...data.safety };
  data.safety = safety;
  const confirm = safety.confirm;
  if (confirm === 'always') safety.autonomy = 'supervised';
  else if (confirm === 'never') {
    safety.autonomy = 'full';
    if (safety.fullAutopilot === undefined) {
      safety.fullAutopilot = { acknowledged: true, scope: 'until-off', autoReturnMinutes: 0, keepBlockList: true, questions: 'decide' };
    }
  } else if (confirm === 'sensitive') safety.autonomy = 'semi';
}

/** Cross-field repairs that a per-field schema cannot express. */
function normalise(s: Settings, issues: string[]): void {
  // `confirm` mirrors the level (older versions read only `confirm`).
  const level = s.safety.autonomy ?? 'semi';
  s.safety.autonomy = level;
  s.safety.confirm = level === 'supervised' ? 'always' : level === 'full' ? 'never' : 'sensitive';
  // "Always allow" never keeps payment or credentials, nor duplicates.
  if (s.safety.alwaysAllow) {
    const kept = [...new Set(s.safety.alwaysAllow.filter((k) => k && k !== 'payment' && k !== 'credentials'))];
    if (kept.length !== s.safety.alwaysAllow.length) issues.push('safety.alwaysAllow: payment, credentials and duplicates removed');
    s.safety.alwaysAllow = kept;
  }
  // Interface language: "system" was the default until 0.4.1 (French on a French desktop). The
  // interface is English by default now; a "system" the user never picked becomes English, once
  // (a deliberate choice carries `languageSet` and is never touched).
  if (s.general.language === 'system' && s.general.languageSet !== true) s.general.language = 'en';
  // "pt-br" / "pt_BR" (hand-edited file, import) → the registry's spelling "pt-BR".
  if (s.general.language !== 'system') s.general.language = canonicalLanguage(s.general.language) ?? 'en';
  // Voice language: "auto" was the default until Dec 2026 and made Whisper guess (Korean for a
  // French speaker on a noisy laptop mic); "ui" (same as the interface) until 0.4.1, which would
  // send a French speaker's speech as English now that the interface is English by default.
  // Never chosen by the user → the desktop's language.
  const voiceLang = s.voice.language.trim().toLowerCase();
  if ((voiceLang === 'auto' || voiceLang === 'ui') && s.voice.languageSet !== true) s.voice.language = 'system';
  // Barge-in (interrupt the spoken answer by speaking) was on by default until Dec 2026: with laptop
  // speakers and no echo cancellation the answer interrupts itself. Never chosen → off (headset only).
  if (s.voice.bargeIn && s.voice.bargeInSet !== true) s.voice.bargeIn = false;
  // 0.3.0 saved `duringTask: 'commands'` as its default (only "arrête" / "attends" acted during a
  // task; the user found it rigid). Never chosen → the 0.3.1 default, a fluid conversation.
  if (s.voice.duringTask === 'commands' && s.voice.duringTaskSet !== true) s.voice.duringTask = 'steer';
  // The old "language hint" of the STT role (roles.stt.language) was sent verbatim ("ui" reached the
  // API) or overrode voice.language. Once: a real language code becomes voice.language unless the
  // user already chose one; the field is dropped in every case (same rule as Settings → Models).
  const stt = s.roles.stt as (typeof s.roles.stt & { language?: string }) | null;
  if (stt && stt.language !== undefined) {
    const code = stt.language.trim().toLowerCase();
    if (s.voice.languageSet !== true && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(code) && code !== 'ui') {
      s.voice.language = code;
      s.voice.languageSet = true;
    }
    const { language: _dropped, ...rest } = stt;
    s.roles.stt = rest;
  }
  const seen = new Set<string>();
  s.providers = s.providers.filter((p, i) => {
    if (seen.has(p.id)) {
      issues.push(`providers[${i}]: duplicate id "${p.id}", entry dropped`);
      return false;
    }
    seen.add(p.id);
    return true;
  });
  const c = s.capture;
  if (c.maxIntervalMs !== 0 && c.maxIntervalMs < c.minIntervalMs) {
    issues.push('capture.maxIntervalMs: lower than minIntervalMs, raised to match');
    c.maxIntervalMs = c.minIntervalMs;
  }
}

// ───────────────────────────── secrets hygiene ─────────────────────────────

const SECRET_KEY = /authori[sz]ation|api[-_ ]?key|token|secret|passw(or)?d|cookie|credential|x-auth|bearer/i;

/**
 * Settings are not supposed to hold secrets (providers only carry an `apiKeyRef`). Free-form maps
 * (`headers`, `extra`) and base URLs are user-typed, so they are scrubbed on export and import.
 */
export function stripSecrets(settings: Settings): { settings: Settings; removed: string[] } {
  const out = clone(settings);
  const removed: string[] = [];
  out.providers.forEach((p, i) => {
    for (const field of ['headers', 'extra'] as const) {
      const map = p[field];
      if (!map) continue;
      for (const k of Object.keys(map)) {
        if (SECRET_KEY.test(k)) {
          delete map[k];
          removed.push(`providers[${i}].${field}.${k}`);
        }
      }
      if (Object.keys(map).length === 0) delete p[field];
    }
    if (p.baseUrl) {
      const cleaned = scrubUrl(p.baseUrl);
      if (cleaned !== p.baseUrl) {
        p.baseUrl = cleaned;
        removed.push(`providers[${i}].baseUrl (credentials in URL)`);
      }
    }
  });
  return { settings: out, removed };
}

function scrubUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return raw;
  }
  let changed = false;
  if (u.username || u.password) {
    u.username = '';
    u.password = '';
    changed = true;
  }
  for (const k of [...u.searchParams.keys()]) {
    if (SECRET_KEY.test(k) || k.toLowerCase() === 'key') {
      u.searchParams.delete(k);
      changed = true;
    }
  }
  return changed ? u.toString() : raw;
}

// ───────────────────────────── export / import ─────────────────────────────

export interface SettingsExportHeader {
  app: 'opendive';
  kind: 'settings';
  version: number;
  exportedAt: string;
}

export function exportSettings(settings: Settings, opts: { now?: Date } = {}): string {
  const clean = stripSecrets(parseSettings(settings).settings).settings;
  const header: SettingsExportHeader = {
    app: 'opendive',
    kind: 'settings',
    version: SETTINGS_VERSION,
    exportedAt: (opts.now ?? new Date()).toISOString(),
  };
  return JSON.stringify({ header, settings: clean }, null, 2);
}

/** Accepts an export file (`{ header, settings }`) or a bare settings object. Never throws. */
export function importSettings(json: string): ParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    return {
      settings: defaultSettings(),
      issues: [`file is not valid JSON (${e instanceof Error ? e.message : String(e)}), nothing imported`],
    };
  }
  const issues: string[] = [];
  let payload: unknown = parsed;
  if (isPlainObject(parsed) && isPlainObject(parsed.header) && 'settings' in parsed) {
    const h = parsed.header;
    if (h.app !== 'opendive' || h.kind !== 'settings') {
      issues.push('header: this does not look like an OpenDive settings export');
    }
    payload = parsed.settings;
    if (isPlainObject(payload) && payload.version === undefined && typeof h.version === 'number') {
      payload = { ...payload, version: h.version };
    }
  } else if (!isPlainObject(parsed) || !('version' in parsed || 'general' in parsed)) {
    issues.push('file does not look like an OpenDive settings export');
  }
  const res = parseSettings(payload);
  const stripped = stripSecrets(res.settings);
  for (const r of stripped.removed) issues.push(`${r}: looked like a secret and was removed`);
  return { settings: stripped.settings, issues: [...issues, ...res.issues] };
}
