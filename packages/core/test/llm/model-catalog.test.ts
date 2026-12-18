import { describe, expect, it } from 'vitest';
import type { ModelInfo } from '../../src/contracts/llm';
import type { ProviderConfig, RoleSettings } from '../../src/contracts/settings';
import { checkRoleBindings, defaultRolesFor, describeIssue, profileModel, rankForRole, roleFit } from '../../src/llm/model-catalog';
import { lookupStaticPricing } from '../../src/llm/pricing';
import { getRolePreset } from '../../src/settings/presets';
import { inferCapabilities } from '../../src/llm/capabilities';

const openai: ProviderConfig = { id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, apiKeyRef: 'k' };
const info = (id: string, providerId = 'openai'): ModelInfo => ({ id, label: id, providerId, capabilities: inferCapabilities(id) });

/** What /v1/models returns for the user's key (subset). */
const OPENAI_IDS = [
  'gpt-realtime-mini-2025-12-15', 'gpt-realtime-mini', 'gpt-realtime', 'gpt-live-1', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o', 'gpt-4o-mini',
  'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-mini-2026-03-17', 'gpt-5.4-nano', 'gpt-5.5', 'gpt-5.5-pro', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol',
  'gpt-6.1-sol-healthcare', 'gpt-5.3-codex', 'gpt-5-search-api', 'gpt-audio', 'gpt-4o-audio-preview', 'whisper-1', 'gpt-4o-transcribe',
  'gpt-4o-mini-transcribe', 'gpt-live-transcribe', 'tts-1', 'tts-1-hd-1106', 'gpt-4o-mini-tts',
];

describe('profileModel', () => {
  it.each([
    ['gpt-realtime-mini-2025-12-15', 'realtime'],
    ['gpt-realtime', 'realtime'],
    ['gpt-live-1', 'realtime'],
    ['gpt-live-transcribe', 'stt'],
    ['whisper-1', 'stt'],
    ['tts-1-hd-1106', 'tts'],
    ['gpt-4o-mini-tts', 'tts'],
    ['gpt-audio', 'audio-chat'],
    ['gpt-4o-audio-preview', 'audio-chat'],
    ['gpt-5-search-api', 'search'],
    ['gpt-image-2', 'image'],
    ['text-embedding-3-small', 'embedding'],
    ['omni-moderation-latest', 'moderation'],
    ['gpt-6.1-terra', 'chat'],
    ['gpt-5.4-mini-2026-03-17', 'chat'],
  ])('openai %s is %s', (id, family) => {
    expect(profileModel(id, 'openai').family).toBe(family);
  });

  it('uses the OpenAI matrix for capabilities', () => {
    const p = profileModel('gpt-6.2-sol', 'openai');
    expect(p.known).toBe(true);
    expect(p.caps).toMatchObject({ chat: true, vision: true, tools: true, reasoning: true });
    expect(profileModel('gpt-4.1', 'openai').caps.reasoning).toBe(false);
  });

  it('works with heuristics for other providers and gateways', () => {
    expect(profileModel('anthropic/claude-sonnet-5.5', 'openrouter').family).toBe('chat');
    expect(profileModel('openai/gpt-realtime-mini', 'openrouter').family).toBe('realtime');
    expect(profileModel('gemini-2.5-flash-native-audio-latest', 'google').family).toBe('realtime');
    expect(profileModel('whisper-large-v3-turbo', 'groq').family).toBe('stt');
    expect(profileModel('qwen3:4b', 'ollama').flags.small).toBe(true);
    expect(profileModel('deepseek-v4-flash', 'deepseek').family).toBe('chat');
    expect(profileModel('mistral-embed', 'mistral').family).toBe('embedding');
    expect(profileModel('acme-frobnicator', 'openai-compatible').family).toBe('unknown');
  });

  it('discovered capabilities win', () => {
    const p = profileModel('my-finetune', 'openai-compatible', { vision: true, tools: true });
    expect(p.family).toBe('chat');
    expect(roleFit('orchestrator', p).fit).toBe('recommended');
  });
});

describe('roleFit', () => {
  const fit = (role: Parameters<typeof roleFit>[0], id: string) => roleFit(role, profileModel(id, 'openai'));
  it('rejects a realtime model for every chat role (the reported bug)', () => {
    for (const r of ['orchestrator', 'vision', 'fast'] as const) {
      expect(fit(r, 'gpt-realtime-mini-2025-12-15')).toEqual({ fit: 'incompatible', reasons: ['realtime-only'] });
    }
    expect(fit('realtime', 'gpt-realtime-mini-2025-12-15').fit).not.toBe('incompatible');
  });
  it('speech roles only take speech models', () => {
    expect(fit('stt', 'whisper-1').fit).toBe('recommended');
    expect(fit('stt', 'gpt-5.4-mini').fit).toBe('incompatible');
    expect(fit('tts', 'tts-1-hd-1106').fit).toBe('compatible'); // dated snapshot: fine, not recommended
    expect(fit('tts', 'whisper-1').fit).toBe('incompatible');
  });
  it('discourages pro / codex / search / healthcare / small models for the orchestrator', () => {
    expect(fit('orchestrator', 'gpt-5.5-pro')).toMatchObject({ fit: 'compatible', reasons: expect.arrayContaining(['pro-expensive']) });
    expect(fit('orchestrator', 'gpt-5.3-codex').reasons).toContain('codex');
    expect(fit('orchestrator', 'gpt-5-search-api').fit).toBe('incompatible');
    expect(fit('orchestrator', 'gpt-6.1-sol-healthcare').reasons).toContain('specialized');
    expect(fit('orchestrator', 'gpt-5.4-nano').reasons).toContain('small');
    expect(fit('orchestrator', 'gpt-6.1-terra').fit).toBe('recommended');
  });
  it('unknown ids stay selectable but are not recommended', () => {
    expect(roleFit('orchestrator', profileModel('acme-frobnicator', 'openai-compatible')).fit).toBe('unknown');
  });
});

describe('rankForRole', () => {
  const models = OPENAI_IDS.map((id) => info(id));
  it('puts the provider defaults first and incompatible models last', () => {
    const r = rankForRole('orchestrator', models, 'openai');
    expect(r[0]!.model.id).toBe('gpt-6.1-terra');
    expect(r[0]!.reasons).toEqual(['default']);
    const realtime = r.find((x) => x.model.id === 'gpt-realtime-mini-2025-12-15')!;
    expect(realtime.fit).toBe('incompatible');
    expect(r.indexOf(realtime)).toBeGreaterThan(r.findIndex((x) => x.model.id === 'gpt-5.5-pro'));
  });
  it('fast / stt / tts / realtime defaults', () => {
    expect(rankForRole('fast', models, 'openai')[0]!.model.id).toBe('gpt-5.4-mini');
    expect(rankForRole('stt', models, 'openai')[0]!.model.id).toBe('gpt-4o-mini-transcribe');
    expect(rankForRole('tts', models, 'openai')[0]!.model.id).toBe('gpt-4o-mini-tts');
    expect(rankForRole('realtime', models, 'openai')[0]!.model.id).toBe('gpt-realtime-mini');
  });
});

describe('defaultRolesFor', () => {
  it('fills every OpenAI role from the discovered list', () => {
    const roles = defaultRolesFor(openai, OPENAI_IDS.map((id) => info(id)));
    expect(roles).toEqual({
      orchestrator: { providerId: 'openai', model: 'gpt-6.1-terra' },
      vision: null,
      fast: { providerId: 'openai', model: 'gpt-5.4-mini' },
      realtime: { providerId: 'openai', model: 'gpt-realtime-mini' },
      stt: { providerId: 'openai', model: 'gpt-4o-mini-transcribe' },
      tts: { providerId: 'openai', model: 'gpt-4o-mini-tts' },
    });
  });
  it('uses static defaults before the key is known, and only roles the provider offers', () => {
    const anthropic: ProviderConfig = { id: 'a', kind: 'anthropic', label: 'Claude', enabled: true };
    const roles = defaultRolesFor(anthropic);
    expect(roles.orchestrator?.model).toMatch(/^claude-/);
    expect(roles.stt).toBeUndefined();
    expect(roles.realtime).toBeUndefined();
    expect(defaultRolesFor(openai).orchestrator?.model).toBe('gpt-6.1-terra');
  });
  it('picks the newest dated id when only snapshots are listed', () => {
    const roles = defaultRolesFor(openai, [info('gpt-6.1-terra-2026-10-20'), info('gpt-5.4-mini')], ['orchestrator']);
    expect(roles.orchestrator?.model).toBe('gpt-6.1-terra-2026-10-20');
  });
});

describe('checkRoleBindings', () => {
  const roles: RoleSettings = {
    orchestrator: { providerId: 'openai', model: 'gpt-realtime-mini-2025-12-15' },
    vision: { providerId: 'openai', model: 'gpt-realtime-mini-2025-12-15' },
    fast: { providerId: 'openai', model: 'gpt-realtime-mini-2025-12-15' },
    realtime: null,
    stt: { providerId: 'openai', model: 'whisper-1' },
    tts: { providerId: 'openai', model: 'tts-1-hd-1106' },
  };
  it('flags the user settings with a one-click fix', () => {
    const issues = checkRoleBindings({ providers: [openai], roles });
    expect(issues.map((i) => [i.role, i.reason, i.suggestion?.model])).toEqual([
      ['orchestrator', 'realtime-only', 'gpt-6.1-terra'],
      ['vision', 'realtime-only', 'gpt-6.1-terra'],
      ['fast', 'realtime-only', 'gpt-5.4-mini'],
    ]);
    expect(describeIssue(issues[0]!)).toMatch(/realtime speech-to-speech model.*gpt-6\.1-terra/);
  });
  it('leaves unknown ids alone', () => {
    const custom: ProviderConfig = { id: 'c', kind: 'openai-compatible', label: 'Mine', enabled: true, baseUrl: 'http://x/v1' };
    expect(checkRoleBindings({ providers: [custom], roles: { ...roles, orchestrator: { providerId: 'c', model: 'my-model' }, vision: null, fast: null } })).toEqual([]);
  });
});

describe('role presets never pick realtime / pro / dated models', () => {
  it('economy on an OpenAI account', () => {
    const res = getRolePreset('economy').apply([openai], OPENAI_IDS.map((id) => info(id)));
    expect(res.roles.orchestrator?.model).toBe('gpt-5.4-mini');
    expect(res.roles.fast?.model).not.toMatch(/realtime/);
  });
  it('quality on an OpenAI account picks the newest Sol', () => {
    const res = getRolePreset('quality').apply([openai], OPENAI_IDS.map((id) => info(id)));
    expect(res.roles.orchestrator?.model).toBe('gpt-6.2-sol');
  });
});

describe('static pricing', () => {
  it('knows current OpenAI models and does not price variants as their base', () => {
    expect(lookupStaticPricing('gpt-5.4-mini')).toEqual({ input: 0.75, output: 4.5 });
    expect(lookupStaticPricing('gpt-5.4-mini-2026-03-17')).toEqual({ input: 0.75, output: 4.5 });
    expect(lookupStaticPricing('gpt-6.1-terra')).toEqual({ input: 1, output: 5 });
    expect(lookupStaticPricing('gpt-6.1-sol-healthcare')).toBeUndefined();
    expect(lookupStaticPricing('gpt-5.3-codex')).toBeUndefined();
    expect(lookupStaticPricing('claude-sonnet-4-5-20250929')).toEqual({ input: 3, output: 15 });
  });
});
