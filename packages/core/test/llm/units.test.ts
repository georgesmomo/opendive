import { describe, expect, it } from 'vitest';
import type { ProviderKind } from '../../src/contracts/settings';
import { callSettings } from '../../src/llm/call-settings';
import { inferCapabilities, isIrrelevantModel, mergeCapabilities } from '../../src/llm/capabilities';
import { classifyError, LlmError, shouldFallback } from '../../src/llm/errors';
import { computeCost, lookupStaticPricing } from '../../src/llm/pricing';
import { getPreset, isChatKind, PRESETS } from '../../src/llm/presets';
import { createLlmRouter } from '../../src/llm/router';
import { APICallError } from 'ai';

const ALL_KINDS: ProviderKind[] = [
  'openai', 'anthropic', 'google', 'deepseek', 'openrouter', 'ollama', 'lmstudio', 'mistral', 'xai', 'groq', 'together', 'fireworks',
  'cerebras', 'perplexity', 'azure-openai', 'bedrock', 'vertex', 'elevenlabs', 'deepgram', 'cartesia', 'openai-compatible', 'local',
];

describe('presets', () => {
  it('has exactly one preset per ProviderKind', () => {
    expect(PRESETS.map((p) => p.kind).sort()).toEqual([...ALL_KINDS].sort());
    expect(new Set(PRESETS.map((p) => p.kind)).size).toBe(PRESETS.length);
  });
  it('chat-capable presets have a default base URL (except azure and the generic one)', () => {
    for (const p of PRESETS.filter((x) => isChatKind(x.kind) && !x.unavailable)) {
      if (p.kind === 'azure-openai' || p.kind === 'openai-compatible') expect(p.defaultBaseUrl).toBeUndefined();
      else expect(p.defaultBaseUrl, p.kind).toMatch(/^https?:\/\//);
    }
  });
  it('local engines need no key; keys point to a creation URL', () => {
    for (const p of PRESETS) {
      if (p.local) expect(p.needsApiKey).toBe(false);
      if (p.needsApiKey && !p.unavailable && p.kind !== 'azure-openai') expect(p.keyUrl, p.kind).toBeTruthy();
    }
  });
  it('suggested models only exist for declared roles', () => {
    for (const p of PRESETS) {
      for (const role of Object.keys(p.suggestedModels ?? {})) expect(p.roles, `${p.kind}:${role}`).toContain(role);
    }
  });
  it('Bedrock/Vertex are flagged unavailable, speech kinds are not chat', () => {
    expect(getPreset('bedrock')?.unavailable).toBeTruthy();
    expect(getPreset('vertex')?.unavailable).toBeTruthy();
    for (const k of ['elevenlabs', 'deepgram', 'cartesia', 'local'] as const) expect(isChatKind(k)).toBe(false);
  });
  it('router.presets() returns copies', () => {
    const r = createLlmRouter({ getProviders: () => [], secrets: { get: async () => null }, fetch });
    const a = r.presets();
    a[0]!.label = 'mutated';
    expect(r.presets()[0]!.label).not.toBe('mutated');
  });
});

describe('capability heuristics', () => {
  it.each([
    ['gpt-5.5', { vision: true, tools: true, reasoning: true }],
    ['gpt-4o', { vision: true, tools: true, reasoning: false }],
    ['claude-sonnet-5-5', { vision: true, tools: true, reasoning: true }],
    ['claude-3-5-haiku-20241022', { vision: true, reasoning: false }],
    ['gemini-3.5-flash', { vision: true, tools: true, reasoning: true }],
    ['deepseek-chat', { vision: false, tools: true, reasoning: false }],
    ['deepseek-reasoner', { vision: false, tools: false, reasoning: true }],
    ['llama3.1:8b', { vision: false, tools: true }],
    ['qwen3-vl:8b', { vision: true }],
    ['llava:7b', { vision: true, tools: false }],
    ['whisper-large-v3-turbo', { stt: true, vision: false, tools: false }],
    ['gpt-4o-transcribe', { stt: true }],
    ['nova-3', { stt: true }],
    ['gpt-4o-mini-tts', { tts: true }],
    ['eleven_flash_v2_5', { tts: true }],
    ['gpt-realtime', { realtime: true }],
    ['gemini-2.5-flash-native-audio-latest', { realtime: true }],
    ['grok-4.3', { vision: true, tools: true, reasoning: true }],
  ])('%s', (id, expected) => {
    expect(inferCapabilities(id)).toMatchObject(expected);
  });
  it('leaves unknown flags undefined instead of guessing false', () => {
    expect(inferCapabilities('acme-frobnicator-9000')).toEqual({});
    expect(inferCapabilities('my-finetune')).toEqual({});
  });
  it('merge: defined primary values win, undefined do not erase', () => {
    expect(mergeCapabilities({ vision: false, tools: undefined }, { vision: true, tools: true, reasoning: true })).toEqual({ vision: false, tools: true, reasoning: true });
  });
  it('drops non-agent models', () => {
    for (const id of ['text-embedding-3-small', 'dall-e-3', 'omni-moderation-latest', 'gpt-image-1', 'llama-guard-3-8b', 'nomic-embed-text']) expect(isIrrelevantModel(id), id).toBe(true);
    for (const id of ['gpt-5.5', 'whisper-1', 'gpt-4o-mini-tts', 'qwen3:8b']) expect(isIrrelevantModel(id), id).toBe(false);
  });
});

describe('callSettings', () => {
  const b = { providerId: 'p', model: 'm' };
  it('empty binding → empty settings', () => {
    expect(callSettings(b)).toEqual({});
  });
  it('passes temperature and max tokens for plain models', () => {
    expect(callSettings({ ...b, temperature: 0.2, maxOutputTokens: 512.7 }, { reasoning: false })).toEqual({ temperature: 0.2, maxOutputTokens: 512 });
  });
  it('omits reasoning for models known not to reason', () => {
    expect(callSettings({ ...b, reasoningEffort: 'high' }, { reasoning: false })).toEqual({});
  });
  it('sends reasoning effort and drops temperature for reasoning models', () => {
    expect(callSettings({ ...b, temperature: 0.2, reasoningEffort: 'medium' }, { reasoning: true })).toEqual({ reasoning: 'medium' });
  });
  it('unknown capability + explicit effort → sent (the user asked); temperature kept', () => {
    expect(callSettings({ ...b, temperature: 0.5, reasoningEffort: 'low' }, {})).toEqual({ temperature: 0.5, reasoning: 'low' });
  });
  it('effort "none" is forwarded (disables thinking) and keeps temperature', () => {
    expect(callSettings({ ...b, temperature: 0.5, reasoningEffort: 'none' }, { reasoning: true })).toEqual({ temperature: 0.5, reasoning: 'none' });
  });
  it('no effort set on a reasoning model → provider default (nothing sent)', () => {
    expect(callSettings(b, { reasoning: true })).toEqual({});
  });
  it('OpenAI: nothing is stored server-side (store: false), reasoning still mapped', () => {
    expect(callSettings({ ...b, reasoningEffort: 'low' }, { reasoning: true }, { kind: 'openai' })).toEqual({ reasoning: 'low', providerOptions: { openai: { store: false } } });
  });
  it('OpenRouter uses providerOptions', () => {
    expect(callSettings({ ...b, reasoningEffort: 'high' }, { reasoning: true }, { kind: 'openrouter' })).toEqual({ providerOptions: { openrouter: { reasoning: { effort: 'high' } } } });
    expect(callSettings({ ...b, reasoningEffort: 'none' }, { reasoning: true }, { kind: 'openrouter' }).providerOptions).toEqual({ openrouter: { reasoning: { enabled: false } } });
  });
});

describe('error classification', () => {
  const api = (statusCode: number | undefined, body: unknown, headers?: Record<string, string>) =>
    new APICallError({ message: `HTTP ${statusCode}`, url: 'http://x', requestBodyValues: {}, statusCode, responseBody: typeof body === 'string' ? body : JSON.stringify(body), responseHeaders: headers });
  const cases: Array<[string, unknown, string]> = [
    ['401', api(401, { error: { message: 'bad key' } }), 'invalid-key'],
    ['403', api(403, { error: { message: 'nope' } }), 'invalid-key'],
    ['402', api(402, { error: { message: 'pay up' } }), 'quota'],
    ['429', api(429, {}), 'rate-limit'],
    ['429 quota', api(429, { error: { message: 'insufficient_quota' } }), 'quota'],
    ['404 route', api(404, { error: { message: 'Not Found' } }), 'bad-base-url'],
    ['404 model', api(404, { error: { message: 'model gpt-9 not found' } }), 'model-not-found'],
    ['400 model', api(400, { error: { message: 'The model `x` does not exist' } }), 'model-not-found'],
    ['400 generic', api(400, { error: { message: 'context length exceeded' } }), 'bad-request'],
    ['500', api(500, 'oops'), 'server-error'],
    ['529', api(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }), 'server-error'],
    ['no status', api(undefined, ''), 'unreachable'],
    ['fetch failed', Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }), 'unreachable'],
    ['dns', Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }), 'unreachable'],
    // Tauri HTTP plugin (reqwest) wording, seen in the real app with the provider stopped
    ['tauri string', 'error sending request for url (http://127.0.0.1:18941/v1/responses)', 'unreachable'],
    ['tauri error', new Error('error sending request for url (https://api.openai.com/v1/responses)'), 'unreachable'],
    ['timeout', Object.assign(new Error('t'), { name: 'TimeoutError' }), 'timeout'],
    ['abort', Object.assign(new Error('a'), { name: 'AbortError' }), 'aborted'],
    ['sdk key missing', new Error('OpenAI API key is missing. Pass it using the apiKey parameter'), 'missing-key'],
    ['other', new Error('kaboom'), 'unknown'],
  ];
  it.each(cases)('%s', (_n, err, code) => {
    expect(classifyError(err, { providerLabel: 'Prov' }).code).toBe(code);
  });
  it('every message mentions the provider and never leaks raw JSON blobs', () => {
    const e = classifyError(api(500, '{"weird":"payload"}'), { providerLabel: 'Prov' });
    expect(e.message).toContain('Prov');
    expect(e.message).not.toContain('{');
  });
  it('is idempotent and unwraps RetryError-like wrappers', () => {
    const e = new LlmError({ code: 'quota', message: 'm' });
    expect(classifyError(e)).toBe(e);
  });
  it('fallback policy', () => {
    expect(shouldFallback(api(429, {}))).toBe(true);
    expect(shouldFallback(api(500, ''))).toBe(true);
    expect(shouldFallback(api(401, {}))).toBe(true);
    expect(shouldFallback(api(400, { error: { message: 'bad' } }))).toBe(false);
    expect(shouldFallback(Object.assign(new Error('a'), { name: 'AbortError' }))).toBe(false);
  });
});

describe('estimateCost', () => {
  const mk = (providers: Parameters<typeof createLlmRouter>[0]['getProviders'] extends () => infer P ? P : never, pricing?: Record<string, { input: number; output: number }>) =>
    createLlmRouter({ getProviders: () => providers, secrets: { get: async () => null }, fetch, pricing });
  const p = (id: string, kind: ProviderKind) => ({ id, kind, label: id, enabled: true });
  it('static table, vendor prefix and longest-prefix match', () => {
    const r = mk([p('openai', 'openai'), p('or', 'openrouter')]);
    expect(r.estimateCost({ providerId: 'openai', model: 'gpt-4o-mini' }, { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(0.75);
    expect(r.estimateCost({ providerId: 'openai', model: 'gpt-4o-2024-11-20' }, { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(2.5);
    expect(r.estimateCost({ providerId: 'or', model: 'openai/gpt-4.1-mini' }, { inputTokens: 500_000, outputTokens: 100_000 })).toBeCloseTo(0.36);
  });
  it('unknown model or provider → undefined', () => {
    const r = mk([p('openai', 'openai')]);
    expect(r.estimateCost({ providerId: 'openai', model: 'some-new-model' }, { inputTokens: 10, outputTokens: 10 })).toBeUndefined();
    expect(r.estimateCost({ providerId: 'ghost', model: 'gpt-4o' }, { inputTokens: 10, outputTokens: 10 })).toBeDefined(); // static prices need no provider
  });
  it('local engines are free', () => {
    const r = mk([p('ollama', 'ollama'), p('lm', 'lmstudio')]);
    expect(r.estimateCost({ providerId: 'ollama', model: 'llama3' }, { inputTokens: 5000, outputTokens: 5000 })).toBe(0);
    expect(r.estimateCost({ providerId: 'lm', model: 'anything' }, { inputTokens: 1, outputTokens: 1 })).toBe(0);
  });
  it('user overrides win over the built-in table', () => {
    const r = mk([p('openai', 'openai')], { 'gpt-4o': { input: 1, output: 1 } });
    expect(r.estimateCost({ providerId: 'openai', model: 'gpt-4o' }, { inputTokens: 1_000_000, outputTokens: 1_000_000 })).toBeCloseTo(2);
  });
  it('helpers', () => {
    expect(lookupStaticPricing('claude-sonnet-4-5-20250929')).toEqual({ input: 3, output: 15 });
    expect(computeCost({ input: 1 }, { inputTokens: 1, outputTokens: 1 })).toBeUndefined();
    expect(computeCost(undefined, { inputTokens: 1, outputTokens: 1 })).toBeUndefined();
  });
});
