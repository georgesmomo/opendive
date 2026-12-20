import { describe, expect, it } from 'vitest';
import type { ModelInfo } from '../contracts/llm';
import type { ProviderConfig, Settings } from '../contracts/settings';
import {
  defaultSettings, defaultShortcuts, detectHostOs, exportSettings, getRolePreset, importSettings, migrateSettings, normalizeAccelerator,
  parseSettings, rolePresets, settingsSchema, updateSettings, validateShortcuts,
} from './index';

describe('interface language', () => {
  it('is English for a fresh profile, whatever the desktop locale', () => {
    expect(parseSettings(undefined).settings.general.language).toBe('en');
    expect(parseSettings({}).settings.general.language).toBe('en');
    expect(parseSettings({ version: 1, general: { theme: 'dark' } }).settings.general.language).toBe('en');
  });

  it('migrates the pre-0.4.2 default "system" (never chosen) to English, once', () => {
    const r = parseSettings({ version: 1, general: { language: 'system' } });
    expect(r.settings.general.language).toBe('en');
    expect(r.settings.general.languageSet).toBeUndefined();
    // the migrated profile reads back the same
    expect(parseSettings(r.settings).settings.general.language).toBe('en');
  });

  it('never overrides an explicit choice', () => {
    for (const language of ['system', 'en', 'fr'] as const) {
      const r = parseSettings({ version: 1, general: { language, languageSet: true } });
      expect(r.settings.general).toMatchObject({ language, languageSet: true });
      // still kept after a save/reload round trip and an update of another field
      const again = parseSettings(updateSettings(r.settings, { general: { theme: 'dark' } }));
      expect(again.settings.general).toMatchObject({ language, languageSet: true });
    }
    // "fr" saved by 0.4.1 (no marker existed) is a choice too: only "system" was a default
    expect(parseSettings({ version: 1, general: { language: 'fr' } }).settings.general.language).toBe('fr');
  });

  it('survives export / import with the marker', () => {
    const s = updateSettings(defaultSettings(), { general: { language: 'system', languageSet: true } });
    const back = importSettings(exportSettings(s)).settings;
    expect(back.general).toMatchObject({ language: 'system', languageSet: true });
  });
});

describe('autonomy levels (0.6.0)', () => {
  it('a fresh profile is semi-autopilot, full autopilot off and never acknowledged, "this task only"', () => {
    const s = parseSettings(undefined).settings.safety;
    expect(s.autonomy).toBe('semi');
    expect(s.confirm).toBe('sensitive');
    expect(s.fullAutopilot).toEqual({ acknowledged: false, scope: 'task', autoReturnMinutes: 0, keepBlockList: true, questions: 'decide' });
    expect(s.alwaysAllow).toEqual([]);
    expect(s.skillsMayRaise).toBe(false);
  });

  it('an existing user keeps today\'s behaviour: a 0.5.0 file (confirm "sensitive") becomes semi-autopilot', () => {
    const raw = { version: 1, safety: { confirm: 'sensitive', sensitiveKinds: ['delete', 'payment'], appPolicy: 'blocklist', allowedApps: [], blockedApps: ['keepassxc'], pauseOnUserInput: true, maxStepsPerTask: 80, allowShell: false } };
    const r = parseSettings(raw);
    expect(r.settings.safety).toMatchObject({ autonomy: 'semi', confirm: 'sensitive', sensitiveKinds: ['delete', 'payment'], maxStepsPerTask: 80, blockedApps: ['keepassxc'] });
    expect(r.issues).toEqual([]);
    // the caller's object is not changed
    expect((raw.safety as Record<string, unknown>).autonomy).toBeUndefined();
  });

  it('"always" becomes supervised; "never" (chosen after a warning) becomes full autopilot until turned off', () => {
    expect(parseSettings({ version: 1, safety: { confirm: 'always' } }).settings.safety.autonomy).toBe('supervised');
    const never = parseSettings({ version: 1, safety: { confirm: 'never' } }).settings.safety;
    expect(never.autonomy).toBe('full');
    expect(never.fullAutopilot).toMatchObject({ acknowledged: true, scope: 'until-off', autoReturnMinutes: 0, keepBlockList: true });
  });

  it('keeps confirm in step with the level, and never keeps "always allow" for payment or credentials', () => {
    const r = parseSettings({ version: 1, safety: { confirm: 'sensitive', autonomy: 'supervised', alwaysAllow: ['shell', 'payment', 'credentials', 'shell', 'action:click'] } });
    expect(r.settings.safety.confirm).toBe('always');
    expect(r.settings.safety.alwaysAllow).toEqual(['shell', 'action:click']);
    expect(parseSettings({ version: 1, safety: { autonomy: 'reckless' } }).settings.safety.autonomy).toBe('semi');
  });

  it('reads back what it writes', () => {
    const s = parseSettings({ version: 1, safety: { autonomy: 'full', confirm: 'never', fullAutopilot: { acknowledged: true, scope: 'conversation', autoReturnMinutes: 60, keepBlockList: false, questions: 'ask', since: 123, conversationId: 'abc' } } }).settings;
    expect(parseSettings(JSON.parse(JSON.stringify(s))).settings.safety).toEqual(s.safety);
    expect(s.safety.fullAutopilot).toMatchObject({ scope: 'conversation', autoReturnMinutes: 60, keepBlockList: false, questions: 'ask', since: 123, conversationId: 'abc' });
  });
});

describe('defaults', () => {
  it('validate against the schema', () => {
    expect(settingsSchema.safeParse(defaultSettings()).success).toBe(true);
  });

  it('match the owner decisions', () => {
    const d = defaultSettings();
    expect(d.general).toMatchObject({ language: 'en', theme: 'system', defaultMode: 'act', telemetry: false });
    expect(d.general.languageSet).toBeUndefined();
    expect(d.voice.language).toBe('system');
    expect(d.capture).toMatchObject({
      mode: 'capture', strategy: 'adaptive', minIntervalMs: 500, maxIntervalMs: 5000, fixedIntervalMs: 2000,
      changeThreshold: 0.03, target: 'active-window', maxWidth: 1280, format: 'jpeg', quality: 70,
    });
    expect(d.capture.video).toEqual({ fps: 1, autoOffIdleSec: 120, costWarningAcknowledged: false });
    expect(d.voice).toMatchObject({ engine: 'pipeline', trigger: 'push-to-talk', wakePhrase: 'hey dive', endOfSpeechMs: 700 });
    expect(d.safety.confirm).toBe('sensitive');
    expect(d.safety.sensitiveKinds).toHaveLength(8);
    expect(d.safety.blockedApps).toEqual(expect.arrayContaining(['keepassxc', 'bitwarden', '1password']));
    expect(d.safety.allowShell).toBe(false);
    expect(d.shortcuts.togglePanel).toBe('Ctrl+Space');
    expect(d.roles.orchestrator).toBeNull();
    expect(d.onboardingDone).toBe(false);
    expect(d.lastSeenVersion).toBe('');
  });

  it('default shortcuts avoid the ones each system reserves; Linux keeps the original ones', () => {
    expect(defaultSettings('linux').shortcuts).toMatchObject({ togglePanel: 'Ctrl+Space', pushToTalk: 'Ctrl+Shift+Space', stop: 'Ctrl+Shift+Escape' });
    // Windows: Ctrl+Shift+Esc opens Task Manager and can never be registered.
    expect(defaultSettings('windows').shortcuts).toMatchObject({ togglePanel: 'Ctrl+Space', pushToTalk: 'Ctrl+Shift+Space', stop: 'Ctrl+Alt+Escape' });
    // macOS: Control+Space switches the input source.
    expect(defaultSettings('macos').shortcuts).toMatchObject({ togglePanel: 'Alt+Space', pushToTalk: 'Ctrl+Shift+Space', stop: 'Ctrl+Shift+Escape' });
    for (const os of ['linux', 'windows', 'macos'] as const) {
      const s = defaultSettings(os);
      expect(settingsSchema.safeParse(s).success).toBe(true);
      expect(validateShortcuts(s.shortcuts, {})).toEqual([]);
      expect(defaultShortcuts(os)).toEqual(s.shortcuts);
    }
  });

  it('reads the system from the webview user agent, anything else is Linux', () => {
    const real = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const withUa = (userAgent: string) => {
      Object.defineProperty(globalThis, 'navigator', { value: { userAgent }, configurable: true });
      return detectHostOs();
    };
    try {
      expect(withUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0')).toBe('windows');
      expect(withUa('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe('linux');
      expect(withUa('Node.js/22')).toBe('linux');
      expect(withUa('Mozilla/5.0 (win32) AppleWebKit/537.36 (KHTML, like Gecko) jsdom/26.1.0')).toBe('linux');
      expect(withUa('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)')).toBe('macos');
      // With no argument, the defaults follow the detected system.
      expect(defaultSettings().shortcuts.togglePanel).toBe('Alt+Space');
      // A saved shortcut is never replaced by the system's default; a missing one gets it.
      const saved = parseSettings({ shortcuts: { togglePanel: 'Ctrl+Space' } }).settings.shortcuts;
      expect(saved.togglePanel).toBe('Ctrl+Space');
      withUa('Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
      const win = parseSettings({ shortcuts: { stop: 'Ctrl+Shift+Escape' } }).settings.shortcuts;
      expect(win.stop).toBe('Ctrl+Shift+Escape');
      expect(parseSettings({}).settings.shortcuts.stop).toBe('Ctrl+Alt+Escape');
    } finally {
      if (real) Object.defineProperty(globalThis, 'navigator', real);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  it('a settings file from before versioning gets an empty lastSeenVersion without any repair message', () => {
    const { settings, issues } = parseSettings({ onboardingDone: true });
    expect(settings.lastSeenVersion).toBe('');
    expect(issues.filter((i) => i.includes('lastSeenVersion'))).toEqual([]);
    expect(parseSettings({ lastSeenVersion: '0.2.0' }).settings.lastSeenVersion).toBe('0.2.0');
    expect(parseSettings({ lastSeenVersion: 42 }).settings.lastSeenVersion).toBe('');
  });

  it('are fresh objects on each call', () => {
    const a = defaultSettings();
    a.safety.blockedApps.push('x');
    expect(defaultSettings().safety.blockedApps).not.toContain('x');
  });

  it('have no shortcut conflict', () => {
    const d = defaultSettings();
    expect(validateShortcuts(d.shortcuts, d.skills.hotkeys)).toEqual([]);
  });
});

describe('general.window (panel as a normal application window)', () => {
  it('defaults to on top and in the taskbar', () => {
    expect(defaultSettings().general.window).toEqual({ alwaysOnTop: true, showInTaskbar: true });
  });

  it('loads settings files written before the block existed, unchanged and without issues', () => {
    const old = defaultSettings() as unknown as { general: Record<string, unknown> };
    delete old.general.window;
    const r = parseSettings({ ...old, general: { ...old.general, theme: 'dark' } });
    expect(r.issues).toEqual([]);
    expect(r.settings.general.theme).toBe('dark');
    expect(r.settings.general.window).toEqual({ alwaysOnTop: true, showInTaskbar: true });
    expect(settingsSchema.safeParse(r.settings).success).toBe(true);
  });

  it('keeps valid values, repairs only the wrong field and reports it', () => {
    const r = parseSettings({ general: { window: { alwaysOnTop: false, showInTaskbar: 'yes', extra: 1 } } });
    expect(r.settings.general.window).toEqual({ alwaysOnTop: false, showInTaskbar: true });
    const text = r.issues.join('\n');
    expect(text).toContain('general.window.showInTaskbar');
    expect(text).toContain('general.window.extra');
    expect(parseSettings({ general: { window: 'big' } }).settings.general.window).toEqual({ alwaysOnTop: true, showInTaskbar: true });
  });

  it('can be patched one flag at a time', () => {
    const s = updateSettings(defaultSettings(), { general: { window: { alwaysOnTop: false } } });
    expect(s.general.window).toEqual({ alwaysOnTop: false, showInTaskbar: true });
    expect(settingsSchema.safeParse(s).success).toBe(true);
  });

  it('survives an export / import round trip', () => {
    const s = updateSettings(defaultSettings(), { general: { window: { alwaysOnTop: false, showInTaskbar: false } } });
    expect(importSettings(exportSettings(s)).settings.general.window).toEqual({ alwaysOnTop: false, showInTaskbar: false });
  });
});

describe('parseSettings (lenient)', () => {
  it('returns defaults without issues for undefined / null / empty object', () => {
    for (const raw of [undefined, null, {}]) {
      const r = parseSettings(raw);
      expect(r.settings).toEqual(defaultSettings());
      expect(r.issues).toEqual([]);
    }
  });

  it('never throws on garbage', () => {
    for (const raw of ['x', 42, true, [], [1, 2], () => 1, Symbol('s'), { general: 'oops' }, { providers: 5 }]) {
      const r = parseSettings(raw);
      expect(settingsSchema.safeParse(r.settings).success).toBe(true);
    }
    expect(parseSettings('x').issues.length).toBeGreaterThan(0);
  });

  it('does not throw on circular or exotic input', () => {
    const o: Record<string, unknown> = { general: {} };
    o.self = o;
    expect(() => parseSettings(o)).not.toThrow();
  });

  it('fills missing fields from defaults at any depth, keeping what is valid', () => {
    const r = parseSettings({ capture: { quality: 55, video: { fps: 2 } }, voice: { wakePhrase: 'salut dive' } });
    expect(r.issues).toEqual([]);
    expect(r.settings.capture.quality).toBe(55);
    expect(r.settings.capture.maxWidth).toBe(1280);
    expect(r.settings.capture.video).toEqual({ fps: 2, autoOffIdleSec: 120, costWarningAcknowledged: false });
    expect(r.settings.voice.wakePhrase).toBe('salut dive');
    expect(r.settings.voice.endOfSpeechMs).toBe(700);
  });

  it('replaces wrong types by defaults and reports each one', () => {
    const r = parseSettings({
      general: { theme: 'neon', launchAtLogin: 'yes', language: 'fr' },
      capture: { quality: 500, minIntervalMs: 'fast' },
      voice: 'loud',
    });
    expect(r.settings.general.theme).toBe('system');
    expect(r.settings.general.launchAtLogin).toBe(false);
    expect(r.settings.general.language).toBe('fr');
    expect(r.settings.capture.quality).toBe(70);
    expect(r.settings.capture.minIntervalMs).toBe(500);
    expect(r.settings.voice).toEqual(defaultSettings().voice);
    const text = r.issues.join('\n');
    for (const p of ['general.theme', 'general.launchAtLogin', 'capture.quality', 'capture.minIntervalMs', 'voice:']) {
      expect(text).toContain(p);
    }
    expect(r.issues).toHaveLength(5);
  });

  it('drops unknown keys and reports them', () => {
    const r = parseSettings({ general: { theme: 'dark', surprise: 1 }, extraTop: {} });
    expect(r.settings.general).not.toHaveProperty('surprise');
    expect(r.settings).not.toHaveProperty('extraTop');
    expect(r.issues.join('\n')).toContain('general.surprise');
    expect(r.issues.join('\n')).toContain('extraTop');
  });

  it('keeps valid list entries and drops invalid ones', () => {
    const r = parseSettings({
      providers: [
        { id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, apiKeyRef: 'openai-key' },
        { id: 'bad', kind: 'nonsense', label: 'x', enabled: true },
        { id: 'openai', kind: 'openai', label: 'dup', enabled: true },
      ],
      safety: { sensitiveKinds: ['delete', 'teleport', 'payment'] },
    });
    expect(r.settings.providers.map((p) => p.id)).toEqual(['openai']);
    expect(r.settings.safety.sensitiveKinds).toEqual(['delete', 'payment']);
    expect(r.issues).toHaveLength(3);
  });

  it('repairs bindings, telemetry and cross-field constraints', () => {
    const r = parseSettings({
      general: { telemetry: true },
      roles: { orchestrator: { providerId: 'openai', model: 'm' }, vision: { providerId: 1 } },
      capture: { minIntervalMs: 3000, maxIntervalMs: 1000 },
    });
    expect(r.settings.general.telemetry).toBe(false);
    expect(r.settings.roles.orchestrator).toEqual({ providerId: 'openai', model: 'm' });
    expect(r.settings.roles.vision).toBeNull();
    expect(r.settings.capture.maxIntervalMs).toBe(3000);
    expect(r.issues.length).toBe(3);
  });

  it('accepts display-index capture targets', () => {
    expect(parseSettings({ capture: { target: { display: 1 } } }).settings.capture.target).toEqual({ display: 1 });
    expect(parseSettings({ capture: { target: { display: -1 } } }).settings.capture.target).toBe('active-window');
  });

  it('is idempotent', () => {
    const once = parseSettings({ general: { theme: 'dark' }, junk: 1 }).settings;
    const twice = parseSettings(once);
    expect(twice.settings).toEqual(once);
    expect(twice.issues).toEqual([]);
  });
});

describe('migrateSettings', () => {
  it('stamps the current version and reports newer / invalid ones', () => {
    expect(migrateSettings({}).data.version).toBe(1);
    expect(migrateSettings({ version: 1 }).issues).toEqual([]);
    expect(migrateSettings({ version: 7 }).issues[0]).toContain('newer');
    expect(migrateSettings({ version: 'x' }).issues[0]).toContain('version');
    expect(migrateSettings('nope').data).toEqual({});
  });

  it('does not mutate its input', () => {
    const raw = { version: 9, general: {} };
    migrateSettings(raw);
    expect(raw.version).toBe(9);
  });
});

describe('export / import', () => {
  const withProvider = (): Settings => {
    const s = defaultSettings();
    s.providers.push({
      id: 'my-vllm', kind: 'openai-compatible', label: 'vLLM', enabled: true,
      baseUrl: 'https://user:hunter2@llm.example.com/v1?api_key=SECRET123&x=1',
      apiKeyRef: 'my-vllm-key',
      headers: { Authorization: 'Bearer SECRET123', 'X-Team': 'blue' },
      extra: { region: 'eu', apiKey: 'SECRET123' },
    });
    s.roles.orchestrator = { providerId: 'my-vllm', model: 'qwen' };
    s.voice.wakePhrase = 'oh dive';
    return s;
  };

  it('round-trips', () => {
    const s = defaultSettings();
    s.general.theme = 'dark';
    s.skills.hotkeys = { 'weekly-report': 'Ctrl+Alt+R' };
    s.roles.orchestrator = { providerId: 'p', model: 'm', temperature: 0.2 };
    const json = exportSettings(s, { now: new Date('2026-12-17T10:00:00Z') });
    const parsed = JSON.parse(json);
    expect(parsed.header).toEqual({ app: 'opendive', kind: 'settings', version: 1, exportedAt: '2026-12-17T10:00:00.000Z' });
    const back = importSettings(json);
    expect(back.issues).toEqual([]);
    expect(back.settings).toEqual(s);
  });

  it('never contains a secret, only key references', () => {
    const json = exportSettings(withProvider());
    expect(json).not.toContain('SECRET123');
    expect(json).not.toContain('hunter2');
    expect(json).toContain('my-vllm-key');
    expect(json).toContain('X-Team');
    const p = importSettings(json).settings.providers[0] as ProviderConfig;
    expect(p.baseUrl).toBe('https://llm.example.com/v1?x=1');
    expect(p.extra).toEqual({ region: 'eu' });
  });

  it('scrubs secrets from files written by hand', () => {
    const raw = JSON.stringify({ version: 1, providers: withProvider().providers });
    const r = importSettings(raw);
    expect(JSON.stringify(r.settings)).not.toContain('SECRET123');
    expect(r.issues.join('\n')).toContain('removed');
  });

  it('accepts a bare settings object and rejects non-settings JSON gracefully', () => {
    expect(importSettings(JSON.stringify(defaultSettings())).issues).toEqual([]);
    expect(importSettings('{not json').settings).toEqual(defaultSettings());
    expect(importSettings('{not json').issues).toHaveLength(1);
    expect(importSettings('[1,2]').issues.length).toBeGreaterThan(0);
    const foreign = importSettings(JSON.stringify({ header: { app: 'other', kind: 'x' }, settings: {} }));
    expect(foreign.issues[0]).toContain('header');
  });
});

describe('updateSettings', () => {
  it('merges deeply without mutating', () => {
    const s = defaultSettings();
    const frozen = JSON.stringify(s);
    const next = updateSettings(s, { capture: { quality: 40, video: { fps: 3 } }, general: { theme: 'dark' } });
    expect(JSON.stringify(s)).toBe(frozen);
    expect(next.capture.quality).toBe(40);
    expect(next.capture.video).toEqual({ fps: 3, autoOffIdleSec: 120, costWarningAcknowledged: false });
    expect(next.capture.maxWidth).toBe(1280);
    expect(next.general.theme).toBe('dark');
    expect(next.voice).toBe(s.voice); // untouched branches are shared
  });

  it('replaces arrays, bindings, hotkeys and targets wholesale; skips undefined', () => {
    let s = defaultSettings();
    s = updateSettings(s, { roles: { orchestrator: { providerId: 'a', model: 'm', temperature: 0.5 } }, skills: { hotkeys: { x: 'Ctrl+1', y: 'Ctrl+2' } } });
    const next = updateSettings(s, {
      roles: { orchestrator: { providerId: 'b', model: 'n' } },
      skills: { hotkeys: { y: 'Ctrl+3' } },
      safety: { blockedApps: ['foo'] },
      capture: { target: { display: 2 }, quality: undefined },
      general: { defaultMode: 'ask' },
    });
    expect(next.roles.orchestrator).toEqual({ providerId: 'b', model: 'n' });
    expect(next.skills.hotkeys).toEqual({ y: 'Ctrl+3' });
    expect(next.safety.blockedApps).toEqual(['foo']);
    expect(next.capture.target).toEqual({ display: 2 });
    expect(next.capture.quality).toBe(70);
    expect(updateSettings(next, { roles: { orchestrator: null } }).roles.orchestrator).toBeNull();
  });
});

describe('validateShortcuts', () => {
  const base = () => defaultSettings().shortcuts;

  it('finds the same accelerator bound twice, ignoring case, order and aliases', () => {
    const s = { ...base(), cycleMode: 'shift+ctrl+SPACE', openSettings: 'Control+Shift+Space' };
    const c = validateShortcuts(s, {});
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ kind: 'duplicate', accelerator: 'ctrl+shift+space' });
    expect(c[0]?.owners.sort()).toEqual(['shortcuts.cycleMode', 'shortcuts.openSettings', 'shortcuts.pushToTalk']);
  });

  it('covers skill hotkeys and ignores empty bindings', () => {
    const c = validateShortcuts(base(), { 'weekly-report': 'Ctrl+Space', a: '', b: '' });
    expect(c).toEqual([{ kind: 'duplicate', accelerator: 'ctrl+space', owners: ['shortcuts.togglePanel', 'skills.weekly-report'] }]);
  });

  it('treats CmdOrCtrl as Ctrl or Cmd', () => {
    const s = { ...base(), cycleMode: 'CmdOrCtrl+Space' };
    expect(validateShortcuts(s, {})).toHaveLength(1);
    expect(validateShortcuts(s, {}, 'macos')).toEqual([]);
    expect(validateShortcuts(s, {}, 'linux')).toHaveLength(1);
    expect(validateShortcuts({ ...base(), cycleMode: 'Cmd+Space' }, {}, 'linux')).toEqual([]);
    expect(validateShortcuts({ ...base(), cycleMode: 'CommandOrControl+Alt+Left', openSettings: 'ctrl+option+arrowleft' }, {})).toHaveLength(1);
  });

  it('flags unparseable accelerators', () => {
    const c = validateShortcuts({ ...base(), cycleMode: 'Ctrl+', openSettings: 'A+B' }, {});
    expect(c.filter((x) => x.kind === 'invalid').map((x) => x.accelerator).sort()).toEqual(['A+B', 'Ctrl+']);
  });

  it('normalises', () => {
    expect(normalizeAccelerator('Esc')).toBe('escape');
    expect(normalizeAccelerator('Alt+Ctrl+Shift+Esc')).toBe('ctrl+alt+shift+escape');
    expect(normalizeAccelerator('Ctrl++')).toBe('ctrl++');
    expect(normalizeAccelerator('Ctrl+')).toBeNull();
  });
});

describe('role presets', () => {
  const provider = (id: string, kind: ProviderConfig['kind'], enabled = true): ProviderConfig => ({ id, kind, label: id, enabled });
  const model = (providerId: string, id: string, capabilities: ModelInfo['capabilities'] = {}): ModelInfo => ({ id, label: id, providerId, capabilities });

  it('exposes the four profiles', () => {
    expect(rolePresets.map((p) => p.id)).toEqual(['economy', 'quality', 'fast', 'local']);
    expect(getRolePreset('local').label).toBe('100 % local');
  });

  it('with no provider fills nothing and lists everything as missing', () => {
    for (const p of rolePresets) {
      const r = p.apply([], []);
      expect(r.roles).toEqual({});
      expect(r.missing).toEqual(['orchestrator', 'vision', 'fast', 'stt', 'tts']);
    }
  });

  it('ignores disabled providers', () => {
    const r = getRolePreset('quality').apply([provider('anthropic', 'anthropic', false)], [model('anthropic', 'claude-sonnet-4')]);
    expect(r.roles.orchestrator).toBeUndefined();
  });

  it('picks the newest matching model of an enabled provider and only binds enabled providers', () => {
    const providers = [provider('anthropic', 'anthropic'), provider('openai', 'openai', false)];
    const models = [
      model('anthropic', 'claude-sonnet-4', { vision: true, tools: true }),
      model('anthropic', 'claude-sonnet-4-5', { vision: true, tools: true }),
      model('anthropic', 'claude-haiku-4-5', { vision: true, tools: true }),
      model('openai', 'gpt-5', { vision: true, tools: true }),
    ];
    const r = getRolePreset('quality').apply(providers, models);
    expect(r.roles.orchestrator).toEqual({ providerId: 'anthropic', model: 'claude-sonnet-4-5' });
    expect(r.roles.vision).toBeNull(); // orchestrator sees images itself
    expect(r.roles.fast).toEqual({ providerId: 'anthropic', model: 'claude-haiku-4-5' });
    expect(r.missing).toEqual(['stt', 'tts']);
    for (const b of [r.roles.orchestrator, r.roles.fast]) expect(b?.providerId).not.toBe('openai');
  });

  it('respects capabilities and skips non-chat models', () => {
    const providers = [provider('openai', 'openai')];
    const models = [
      model('openai', 'gpt-5-mini', { tools: false }),
      model('openai', 'gpt-4o-mini', { tools: true }),
      model('openai', 'gpt-4o-mini-tts', { tts: true }),
      model('openai', 'gpt-4o-mini-transcribe', { stt: true }),
    ];
    const r = getRolePreset('economy').apply(providers, models);
    expect(r.roles.orchestrator).toEqual({ providerId: 'openai', model: 'gpt-4o-mini' });
    expect(r.roles.stt).toEqual({ providerId: 'openai', model: 'gpt-4o-mini-transcribe' });
    expect(r.roles.tts).toEqual({ providerId: 'openai', model: 'gpt-4o-mini-tts' });
  });

  it('needs a separate vision model when the orchestrator cannot see', () => {
    const providers = [provider('deepseek', 'deepseek'), provider('google', 'google')];
    const models = [
      model('deepseek', 'deepseek-chat', { tools: true, vision: false }),
      model('google', 'gemini-2.5-flash', { tools: true, vision: true }),
    ];
    const r = getRolePreset('economy').apply(providers, models);
    expect(r.roles.orchestrator).toEqual({ providerId: 'deepseek', model: 'deepseek-chat' });
    expect(r.roles.vision).toEqual({ providerId: 'google', model: 'gemini-2.5-flash' });
  });

  it('uses family fallbacks only when a provider has no discovered models', () => {
    const r = getRolePreset('economy').apply([provider('deepseek', 'deepseek')], []);
    expect(r.roles.orchestrator).toEqual({ providerId: 'deepseek', model: 'deepseek-chat' });
    const r2 = getRolePreset('economy').apply([provider('deepseek', 'deepseek')], [model('deepseek', 'something-else')]);
    expect(r2.roles.orchestrator).toBeUndefined();
  });

  it('100 % local only ever binds local providers', () => {
    const providers = [provider('ollama', 'ollama'), provider('openai', 'openai'), provider('local', 'local')];
    const models = [
      model('ollama', 'qwen3:8b'),
      model('ollama', 'qwen2.5vl:7b'),
      model('openai', 'gpt-5'),
      model('local', 'whisper-small', { stt: true }),
      model('local', 'kokoro-82m', { tts: true }),
    ];
    const r = getRolePreset('local').apply(providers, models);
    expect(r.missing).toEqual([]);
    const ids = [r.roles.orchestrator, r.roles.vision, r.roles.fast, r.roles.stt, r.roles.tts].map((b) => b?.providerId);
    expect(ids.every((id) => id === 'ollama' || id === 'local')).toBe(true);
    expect(r.roles.orchestrator?.model).toBe('qwen3:8b');
    expect(r.roles.vision?.model).toBe('qwen2.5vl:7b');
  });

  it('results can be applied with updateSettings and stay valid', () => {
    const r = getRolePreset('quality').apply([provider('anthropic', 'anthropic')], [model('anthropic', 'claude-sonnet-4-5')]);
    const next = updateSettings(defaultSettings(), { roles: r.roles });
    expect(settingsSchema.safeParse(next).success).toBe(true);
    expect(next.roles.orchestrator?.model).toBe('claude-sonnet-4-5');
  });
});
