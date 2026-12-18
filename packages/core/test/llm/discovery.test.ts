/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMockLlm, type MockLlm } from '../support/mock-llm-server';
import {
  parseAnthropicModels, parseGoogleModels, parseLmStudioModels, parseOllamaTags, parseOpenAiStyleModels, parseOpenRouterModels, applyOllamaShow,
} from '../../src/llm/discovery';
import { makeEnv, provider } from './helpers';

let mock: MockLlm;
beforeEach(async () => {
  mock = await startMockLlm();
});
afterEach(async () => {
  await mock.stop();
});

const ollamaTags = {
  models: [
    { name: 'qwen3-vl:8b', model: 'qwen3-vl:8b', size: 6_100_000_000, details: { family: 'qwen3vl', families: ['qwen3vl'], parameter_size: '8B' } },
    { name: 'llama3.2:3b', model: 'llama3.2:3b', details: { family: 'llama', families: ['llama'] } },
    { name: 'nomic-embed-text:latest', model: 'nomic-embed-text:latest', details: { family: 'nomic-bert' } },
    { name: 'llava:7b', model: 'llava:7b', details: { family: 'llama', families: ['llama', 'clip'] } },
  ],
};
const ollamaShow: Record<string, unknown> = {
  'qwen3-vl:8b': { capabilities: ['completion', 'vision', 'tools', 'thinking'], model_info: { 'general.architecture': 'qwen3vl', 'qwen3vl.context_length': 262144 } },
  'llama3.2:3b': { capabilities: ['completion', 'tools'], model_info: { 'llama.context_length': 131072 } },
  'nomic-embed-text:latest': { capabilities: ['embedding'] },
  'llava:7b': { capabilities: ['completion', 'vision'], model_info: { 'llama.context_length': 4096 } },
};

const openRouterPayload = {
  data: [
    {
      id: 'anthropic/claude-sonnet-5.5',
      name: 'Anthropic: Claude Sonnet 5.5',
      context_length: 1_000_000,
      architecture: { modality: 'text+image->text', input_modalities: ['text', 'image'], output_modalities: ['text'] },
      pricing: { prompt: '0.000003', completion: '0.000015', image: '0.0048' },
      supported_parameters: ['tools', 'tool_choice', 'reasoning', 'temperature'],
    },
    {
      id: 'meta-llama/llama-3.3-70b-instruct:free',
      name: 'Llama 3.3 70B (free)',
      context_length: 131072,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      pricing: { prompt: '0', completion: '0' },
      supported_parameters: ['temperature', 'max_tokens'],
    },
    { id: 'openrouter/auto', name: 'Auto Router', context_length: 2_000_000, pricing: { prompt: '-1', completion: '-1' }, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
    { id: 'black-forest-labs/flux-2', name: 'FLUX', architecture: { input_modalities: ['text'], output_modalities: ['image'] }, pricing: { prompt: '0', completion: '0' } },
    { id: 'openai/text-embedding-3-small', name: 'emb', architecture: { input_modalities: ['text'], output_modalities: ['embeddings'] } },
  ],
};

describe('payload parsers', () => {
  it('OpenAI style: drops embeddings/images, infers capabilities, keeps unknowns undefined', () => {
    const models = parseOpenAiStyleModels('p', {
      object: 'list',
      data: [
        { id: 'gpt-4o', object: 'model' },
        { id: 'text-embedding-3-large' },
        { id: 'dall-e-3' },
        { id: 'whisper-1' },
        { id: 'gpt-4o-mini-tts' },
        { id: 'gpt-realtime' },
        { id: 'my-finetune-7b' },
        { id: 'mistral-small-latest', max_context_length: 131072, capabilities: { completion_chat: true, function_calling: true, vision: true } },
      ],
    });
    const ids = models.map((m) => m.id);
    expect(ids).toEqual(['gpt-4o', 'whisper-1', 'gpt-4o-mini-tts', 'gpt-realtime', 'my-finetune-7b', 'mistral-small-latest']);
    const by = Object.fromEntries(models.map((m) => [m.id, m]));
    expect(by['gpt-4o']?.capabilities.vision).toBe(true);
    expect(by['gpt-4o']?.capabilities.tools).toBe(true);
    expect(by['whisper-1']?.capabilities).toMatchObject({ stt: true, vision: false, tools: false });
    expect(by['gpt-4o-mini-tts']?.capabilities.tts).toBe(true);
    expect(by['gpt-realtime']?.capabilities.realtime).toBe(true);
    expect(by['my-finetune-7b']?.capabilities).toEqual({}); // unknown stays undefined, never guessed false
    expect(by['mistral-small-latest']?.contextWindow).toBe(131072);
    expect(by['mistral-small-latest']?.capabilities).toMatchObject({ vision: true, tools: true });
  });

  it('OpenAI style: bare arrays with per-1M pricing (Together) and chat-only filtering', () => {
    const models = parseOpenAiStyleModels('t', [
      { id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', display_name: 'Llama 3.3 70B', type: 'chat', context_length: 131072, pricing: { input: 0.88, output: 0.88 } },
      { id: 'BAAI/bge-large', type: 'embedding' },
      { id: 'black-forest-labs/FLUX.1', type: 'image' },
    ]);
    expect(models).toHaveLength(1);
    expect(models[0]).toMatchObject({ label: 'Llama 3.3 70B', contextWindow: 131072, pricing: { input: 0.88, output: 0.88 } });
  });

  it('OpenRouter: pricing per 1M, context, modalities, supported_parameters', () => {
    const models = parseOpenRouterModels('or', openRouterPayload);
    expect(models.map((m) => m.id)).toEqual(['anthropic/claude-sonnet-5.5', 'meta-llama/llama-3.3-70b-instruct:free', 'openrouter/auto']);
    const sonnet = models[0]!;
    expect(sonnet.label).toBe('Anthropic: Claude Sonnet 5.5');
    expect(sonnet.pricing).toEqual({ input: 3, output: 15 });
    expect(sonnet.contextWindow).toBe(1_000_000);
    expect(sonnet.capabilities).toMatchObject({ vision: true, tools: true, reasoning: true });
    const free = models[1]!;
    expect(free.pricing).toEqual({ input: 0, output: 0 });
    expect(free.capabilities).toMatchObject({ vision: false, tools: false, reasoning: false });
    // negative = variable pricing → unknown
    expect(models[2]!.pricing).toBeUndefined();
  });

  it('Ollama tags + /api/show enrichment', () => {
    const tags = parseOllamaTags('o', ollamaTags);
    expect(tags.map((m) => m.id)).toEqual(['qwen3-vl:8b', 'llama3.2:3b', 'llava:7b']); // embedding dropped by name
    expect(tags.find((m) => m.id === 'llava:7b')?.capabilities.vision).toBe(true); // clip family
    const shown = applyOllamaShow(tags[0]!, ollamaShow['qwen3-vl:8b']);
    expect(shown.capabilities).toMatchObject({ vision: true, tools: true, reasoning: true });
    expect(shown.contextWindow).toBe(262144);
  });

  it('Anthropic with and without the capabilities tree', () => {
    const models = parseAnthropicModels('a', {
      data: [
        { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', type: 'model', max_input_tokens: 1_000_000, capabilities: { image_input: { supported: true }, thinking: { supported: true } } },
        { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', type: 'model' },
      ],
      has_more: false,
    });
    expect(models[0]).toMatchObject({ label: 'Claude Sonnet 5.5', contextWindow: 1_000_000, capabilities: { vision: true, reasoning: true } });
    expect(models[1]?.capabilities.vision).toBe(true); // heuristic
  });

  it('Google: keeps generateContent models, strips the models/ prefix, flags live models', () => {
    const models = parseGoogleModels('g', {
      models: [
        { name: 'models/gemini-3.5-flash', displayName: 'Gemini 3.5 Flash', inputTokenLimit: 1048576, supportedGenerationMethods: ['generateContent', 'countTokens'], thinking: true },
        { name: 'models/gemini-2.5-flash-native-audio-latest', supportedGenerationMethods: ['bidiGenerateContent'] },
        { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
        { name: 'models/aqa', supportedGenerationMethods: ['generateAnswer'] },
      ],
    });
    expect(models.map((m) => m.id)).toEqual(['gemini-3.5-flash', 'gemini-2.5-flash-native-audio-latest']);
    expect(models[0]).toMatchObject({ label: 'Gemini 3.5 Flash', contextWindow: 1048576, capabilities: { reasoning: true, vision: true } });
    expect(models[1]?.capabilities.realtime).toBe(true);
  });

  it('LM Studio native payload', () => {
    const models = parseLmStudioModels('l', {
      data: [
        { id: 'qwen2.5-vl-7b', type: 'vlm', max_context_length: 32768, capabilities: ['tool_use'] },
        { id: 'text-embedding-nomic', type: 'embeddings' },
        { id: 'gemma-3-4b', type: 'llm' },
      ],
    });
    expect(models.map((m) => m.id)).toEqual(['qwen2.5-vl-7b', 'gemma-3-4b']);
    expect(models[0]?.capabilities).toMatchObject({ vision: true, tools: true });
    expect(models[0]?.contextWindow).toBe(32768);
  });
});

describe('router.listModels over HTTP', () => {
  it('OpenAI-style GET /v1/models with bearer key', async () => {
    mock.setApiKey('k1');
    mock.setModels(['gpt-4o', 'text-embedding-3-small', { id: 'o4-mini', object: 'model' }]);
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k1' });
    const models = await env.router.listModels(env.providers[0]!);
    expect(models.map((m) => m.id)).toEqual(['gpt-4o', 'o4-mini']);
    expect(models[0]?.providerId).toBe('openai-compatible');
    expect(mock.requests[0]?.headers.authorization).toBe('Bearer k1');
  });

  it('Ollama: /api/tags on the host derived from the /v1 base URL + /api/show', async () => {
    mock.setRoute('GET /api/tags', () => ({ json: ollamaTags }));
    mock.setRoute('POST /api/show', (r) => ({ json: ollamaShow[(r.json as { model: string }).model] ?? {} }));
    const env = makeEnv([provider('ollama', mock.baseUrl, { apiKeyRef: undefined })]);
    const listing = await env.router.listModelsDetailed(env.providers[0]!);
    expect(listing.source).toBe('live');
    expect(listing.models.map((m) => m.id)).toEqual(['qwen3-vl:8b', 'llama3.2:3b', 'llava:7b']);
    expect(listing.models[0]).toMatchObject({ contextWindow: 262144, capabilities: { vision: true, tools: true, reasoning: true } });
    expect(mock.requests.some((r) => r.path === '/api/tags')).toBe(true);
    expect(mock.requests.filter((r) => r.path === '/api/show')).toHaveLength(3);
  });

  it('Ollama: still lists models when /api/show fails', async () => {
    mock.setRoute('GET /api/tags', () => ({ json: ollamaTags }));
    mock.setRoute('POST /api/show', () => ({ status: 500, json: { error: 'boom' } }));
    const env = makeEnv([provider('ollama', mock.origin, { apiKeyRef: undefined })]);
    const models = await env.router.listModels(env.providers[0]!);
    expect(models.map((m) => m.id)).toContain('qwen3-vl:8b');
  });

  it('OpenRouter: /api/v1/models fills pricing, context window, capabilities', async () => {
    mock.setRoute('GET /api/v1/models', () => ({ json: openRouterPayload }));
    const env = makeEnv([provider('openrouter', `${mock.origin}/api/v1`)], { 'key-openrouter': 'or' });
    const models = await env.router.listModels(env.providers[0]!);
    expect(models[0]).toMatchObject({ id: 'anthropic/claude-sonnet-5.5', pricing: { input: 3, output: 15 }, contextWindow: 1_000_000, capabilities: { vision: true, tools: true, reasoning: true } });
    // and the router can now price a call from the discovered data
    const cost = env.router.estimateCost({ providerId: 'openrouter', model: 'anthropic/claude-sonnet-5.5' }, { inputTokens: 1000, outputTokens: 500 });
    expect(cost).toBeCloseTo(0.0105, 6);
    const caps = await env.router.capabilities({ providerId: 'openrouter', model: 'meta-llama/llama-3.3-70b-instruct:free' });
    expect(caps).toMatchObject({ vision: false, tools: false });
  });

  it('Anthropic: x-api-key + anthropic-version, /v1/models', async () => {
    mock.setRoute('GET /v1/models', () => ({ json: { data: [{ id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }], has_more: false } }));
    const env = makeEnv([provider('anthropic', mock.baseUrl)], { 'key-anthropic': 'ant-key' });
    const models = await env.router.listModels(env.providers[0]!);
    expect(models[0]?.label).toBe('Claude Sonnet 5.5');
    const h = mock.requests[0]?.headers ?? {};
    expect(h['x-api-key']).toBe('ant-key');
    expect(h['anthropic-version']).toBe('2023-06-01');
    expect(h.authorization).toBeUndefined();
  });

  it('Google: paginates /v1beta/models with x-goog-api-key', async () => {
    mock.setRoute('GET /v1beta/models', (r) =>
      r.query.pageToken
        ? { json: { models: [{ name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] }] } }
        : { json: { models: [{ name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] }], nextPageToken: 'p2' } },
    );
    const env = makeEnv([provider('google', `${mock.origin}/v1beta`)], { 'key-google': 'g' });
    const models = await env.router.listModels(env.providers[0]!);
    expect(models.map((m) => m.id)).toEqual(['gemini-3.5-flash', 'gemini-3.5-flash-lite']);
    expect(mock.requests[0]?.headers['x-goog-api-key']).toBe('g');
  });

  it('LM Studio: prefers the native API, falls back to /v1/models', async () => {
    mock.setRoute('GET /api/v0/models', () => ({ json: { data: [{ id: 'qwen-vl', type: 'vlm', max_context_length: 8192 }] } }));
    const env = makeEnv([provider('lmstudio', mock.baseUrl, { apiKeyRef: undefined })]);
    expect((await env.router.listModels(env.providers[0]!))[0]).toMatchObject({ id: 'qwen-vl', contextWindow: 8192, capabilities: { vision: true } });
    mock.setRoute('GET /api/v0/models', undefined);
    mock.setModels(['plain-model']);
    env.router.invalidate();
    expect((await env.router.listModels(env.providers[0]!)).map((m) => m.id)).toEqual(['plain-model']);
  });

  it('kinds without a listing endpoint use suggested models (no request made)', async () => {
    const env = makeEnv([provider('perplexity', mock.baseUrl)], { 'key-perplexity': 'k' });
    const listing = await env.router.listModelsDetailed(env.providers[0]!);
    expect(listing.source).toBe('suggested');
    expect(listing.error).toBeUndefined();
    expect(listing.models.map((m) => m.id)).toContain('sonar');
    expect(mock.requests).toHaveLength(0);
  });
});

describe('model list cache and fallback', () => {
  it('serves from cache within the TTL and refetches after it', async () => {
    mock.setModels(['m-1']);
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' }, { modelListTtlMs: 60_000 });
    const p = env.providers[0]!;
    expect((await env.router.listModelsDetailed(p)).source).toBe('live');
    mock.setModels(['m-2']);
    env.clock.t += 59_000;
    const cached = await env.router.listModelsDetailed(p);
    expect(cached.source).toBe('cache');
    expect(cached.models.map((m) => m.id)).toEqual(['m-1']);
    expect(mock.requests).toHaveLength(1);
    env.clock.t += 2_000;
    const fresh = await env.router.listModelsDetailed(p);
    expect(fresh.source).toBe('live');
    expect(fresh.models.map((m) => m.id)).toEqual(['m-2']);
    expect(mock.requests).toHaveLength(2);
  });

  it('refresh bypasses the cache; invalidate() clears it; a changed key or URL is a miss', async () => {
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const p = env.providers[0]!;
    await env.router.listModels(p);
    await env.router.listModels(p);
    expect(mock.requests).toHaveLength(1);
    await env.router.listModelsDetailed(p, { refresh: true });
    expect(mock.requests).toHaveLength(2);
    env.router.invalidate(p.id);
    await env.router.listModels(p);
    expect(mock.requests).toHaveLength(3);
    env.secrets['key-openai-compatible'] = 'k2';
    await env.router.listModels(p);
    expect(mock.requests).toHaveLength(4);
    await env.router.listModels({ ...p, headers: { 'x-a': '1' } });
    expect(mock.requests).toHaveLength(5);
  });

  it('concurrent calls share one request', async () => {
    mock.setLatency(50);
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const p = env.providers[0]!;
    const [a, b] = await Promise.all([env.router.listModels(p), env.router.listModels(p)]);
    expect(a).toEqual(b);
    expect(mock.requests).toHaveLength(1);
  });

  it('falls back to suggested models with the classified error when discovery fails', async () => {
    mock.setApiKey('right');
    const env = makeEnv([provider('openai', mock.baseUrl, { label: 'OpenAI' })], { 'key-openai': 'wrong' });
    const listing = await env.router.listModelsDetailed(env.providers[0]!);
    expect(listing.source).toBe('suggested');
    expect(listing.error?.code).toBe('invalid-key');
    expect(listing.models.map((m) => m.id)).toContain('gpt-5.5');
    expect(listing.models.find((m) => m.id === 'gpt-4o-transcribe')?.capabilities.stt).toBe(true);
    // listModels (contract) just returns the models
    expect((await env.router.listModels(env.providers[0]!)).length).toBeGreaterThan(3);
  });

  it('keeps serving the stale list when the network blips', async () => {
    mock.setModels(['stale-ok']);
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' }, { modelListTtlMs: 1000 });
    const p = env.providers[0]!;
    await env.router.listModels(p);
    mock.failNext(1, 503, 'down');
    env.clock.t += 5000;
    const l = await env.router.listModelsDetailed(p);
    expect(l.source).toBe('cache');
    expect(l.models.map((m) => m.id)).toEqual(['stale-ok']);
    expect(l.error?.code).toBe('server-error');
  });

  it('missing key → suggested models with a missing-key error, no request', async () => {
    const env = makeEnv([provider('anthropic', undefined)]);
    const l = await env.router.listModelsDetailed(env.providers[0]!);
    expect(l.source).toBe('suggested');
    expect(l.error?.code).toBe('missing-key');
  });
});
