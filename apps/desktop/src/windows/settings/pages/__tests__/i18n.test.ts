import { describe, expect, it } from 'vitest';
import en from '@/locales/en/settingsPages.json';
import fr from '@/locales/fr/settingsPages.json';

type Tree = { [k: string]: string | Tree };

const PLURAL = /_(zero|one|two|few|many|other)$/;

function flatten(o: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out.set(key, v);
    else for (const [kk, vv] of flatten(v, key)) out.set(kk, vv);
  }
  return out;
}

const norm = (m: Map<string, string>) => new Set([...m.keys()].map((k) => k.replace(PLURAL, '')));
const placeholders = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');

const sources = import.meta.glob('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

describe('settingsPages i18n', () => {
  const enFlat = flatten(en as Tree);
  const frFlat = flatten(fr as Tree);

  it('has the same keys in English and French (plural suffixes aside)', () => {
    const a = norm(enFlat);
    const b = norm(frFlat);
    expect([...a].filter((k) => !b.has(k))).toEqual([]);
    expect([...b].filter((k) => !a.has(k))).toEqual([]);
  });

  it('uses the same interpolation variables in both languages', () => {
    const bad: string[] = [];
    for (const [k, v] of enFlat) {
      const f = frFlat.get(k);
      if (f !== undefined && placeholders(v) !== placeholders(f)) bad.push(k);
    }
    expect(bad).toEqual([]);
  });

  it('has no empty strings', () => {
    expect([...enFlat, ...frFlat].filter(([, v]) => v.trim() === '')).toEqual([]);
  });

  it('defines every literal key used in the pages', () => {
    const have = norm(enFlat);
    const used = new Set<string>();
    for (const [path, src] of Object.entries(sources)) {
      if (path.includes('__tests__')) continue;
      for (const m of src.matchAll(/\bt\(\s*'([a-zA-Z0-9_.-]+)'/g)) used.add(m[1] as string);
    }
    expect(used.size).toBeGreaterThan(100);
    expect([...used].filter((k) => !have.has(k)).sort()).toEqual([]);
  });

  it('defines every dynamic key family', () => {
    const have = norm(enFlat);
    const families: Record<string, string[]> = {
      'models.cap.': ['vision', 'visionHint', 'tools', 'toolsHint', 'reasoning', 'reasoningHint'],
      'providers.hints.': ['invalidKey', 'baseUrl', 'unreachable', 'unreachableLocal', 'quota', 'rate', 'model', 'missingKey', 'generic'],
      'providers.source.': ['live', 'cache', 'suggested', 'local'],
      'models.effort.': ['none', 'low', 'medium', 'high'],
      'models.speed.cursors.': ['deliberate', 'balanced', 'fast', 'instant'],
      'capture.strategies.': ['adaptive', 'adaptiveHint', 'fixed', 'fixedHint', 'on-demand', 'on-demandHint'],
      'capture.targets.': ['active-window', 'primary-screen', 'all-screens', 'display'],
      'voice.triggers.': ['push-to-talk', 'push-to-talkHint', 'hands-free', 'hands-freeHint', 'wake-word', 'wake-wordHint'],
      'voice.kinds.': ['stt', 'tts', 'vad', 'kws'],
      'safety.kinds.': ['send-message', 'delete', 'payment', 'credentials', 'install', 'shell', 'publish', 'system-settings'],
      'skills.autonomies.': ['guide', 'guideHint', 'confirm-each', 'confirm-eachHint', 'confirm-sensitive', 'confirm-sensitiveHint', 'autonomous', 'autonomousHint'],
      'getStarted.permissions.kinds.': ['screen-capture', 'input-control', 'accessibility', 'microphone'],
      'getStarted.permissions.states.': ['granted', 'denied', 'unknown', 'not-needed'],
      'getStarted.permissions.why.': ['screen-capture', 'input-control', 'accessibility', 'microphone'],
      'safety.confirmLevels.': ['always', 'alwaysHint', 'sensitive', 'sensitiveHint', 'never', 'neverHint'],
      'safety.policies.': ['blocklist', 'blocklistHint', 'allowlist', 'allowlistHint'],
      'safety.modes.': ['act', 'guide', 'ask'],
    };
    const missing: string[] = [];
    for (const [prefix, keys] of Object.entries(families)) for (const k of keys) if (!have.has(prefix + k)) missing.push(prefix + k);
    for (const role of ['orchestrator', 'vision', 'fast', 'realtime', 'stt', 'tts']) for (const f of ['title', 'description']) if (!have.has(`models.roles.${role}.${f}`)) missing.push(`models.roles.${role}.${f}`);
    for (const p of ['economy', 'quality', 'fast', 'local']) for (const f of ['name', 'description']) if (!have.has(`models.presets.${p}.${f}`)) missing.push(`models.presets.${p}.${f}`);
    for (const f of ['togglePanel', 'pushToTalk', 'stop', 'toggleVoiceText', 'cycleMode', 'openSettings']) for (const g of ['label', 'hint']) if (!have.has(`shortcuts.fields.${f}.${g}`)) missing.push(`shortcuts.fields.${f}.${g}`);
    for (const s of ['welcome', 'provider', 'key', 'test', 'models', 'permissions', 'autonomy', 'shortcuts', 'done']) if (!have.has(`getStarted.steps.${s}`)) missing.push(`getStarted.steps.${s}`);
    for (const e of ['replyLanguage', 'confirmBeforeSending', 'preferredApps', 'tone', 'workContext']) if (!have.has(`instructions.examples.${e}`)) missing.push(`instructions.examples.${e}`);
    expect(missing).toEqual([]);
  });
});
