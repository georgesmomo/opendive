/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startMockLlm, type MockLlm } from '../support/mock-llm-server';
import { makeEnv, provider } from './helpers';

let mock: MockLlm;
beforeEach(async () => {
  mock = await startMockLlm();
});
afterEach(async () => {
  await mock.stop();
});

describe('testConnection', () => {
  it('ok: lists models, reports latency and count', async () => {
    mock.setModels(['a', 'b', 'c']);
    mock.setLatency(20);
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' }, { now: () => Date.now() });
    const r = await env.router.testConnection(env.providers[0]!);
    expect(r).toMatchObject({ ok: true, models: 3 });
    expect(r.latencyMs).toBeGreaterThanOrEqual(15);
    expect(r.error).toBeUndefined();
  });

  it('invalid key (401)', async () => {
    mock.setApiKey('right');
    const env = makeEnv([provider('openai', mock.baseUrl, { label: 'OpenAI' })], { 'key-openai': 'wrong' });
    const r = await env.router.testConnection(env.providers[0]!);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/OpenAI rejected the API key \(HTTP 401\)/);
  });

  it('forbidden (403)', async () => {
    mock.setRoute('GET /v1/models', () => ({ status: 403, json: { error: { message: 'Forbidden' } } }));
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const r = await env.router.testConnection(env.providers[0]!);
    expect(r.error).toMatch(/rejected the API key \(HTTP 403\)/);
  });

  it('wrong base URL (404 on both the model list and the chat route)', async () => {
    const env = makeEnv([provider('openai-compatible', `${mock.origin}/wrong`, { label: 'Proxy' })], { 'key-openai-compatible': 'k' });
    env.providers[0]!.extra = { testModel: 'm' };
    const r = await env.router.testConnection(env.providers[0]!);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/404/);
    expect(r.error).toMatch(/base URL is probably wrong/);
  });

  it('server without /models but a working chat route: falls back to a 1-token generation', async () => {
    mock.setRoute('GET /v1/models', () => ({ status: 404, json: { error: { message: 'Not found' } } }));
    mock.queue({ text: 'ok' });
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const r = await env.router.testConnection(env.providers[0]!, { model: 'my-model' });
    expect(r.ok).toBe(true);
    expect(r.models).toBeUndefined();
    expect(mock.chatRequests[0]).toMatchObject({ model: 'my-model' });
    expect(mock.chatRequests[0]?.body.max_tokens).toBe(16);
  });

  it('no /models and no model to try → asks for a model', async () => {
    mock.setRoute('GET /v1/models', () => ({ status: 404, json: {} }));
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const r = await env.router.testConnection(env.providers[0]!);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/choose a model first/);
  });

  it('kinds without a model list (Perplexity) are probed with a real generation', async () => {
    mock.queue({ text: 'ok' });
    const env = makeEnv([provider('perplexity', mock.baseUrl)], { 'key-perplexity': 'k' });
    const r = await env.router.testConnection(env.providers[0]!);
    expect(r.ok).toBe(true);
    expect(mock.chatRequests[0]?.model).toBe('sonar');
  });

  it('model not found on the generation probe', async () => {
    mock.queue({ error: { status: 404, message: 'The model `nope` does not exist or you do not have access to it.', code: 'model_not_found' } });
    const env = makeEnv([provider('perplexity', mock.baseUrl, { label: 'Pplx' })], { 'key-perplexity': 'k' });
    const r = await env.router.testConnection(env.providers[0]!, { model: 'nope' });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Pplx does not know the model "nope"/);
  });

  it('rate limit and quota', async () => {
    mock.setRoute('GET /v1/models', () => ({ status: 429, json: { error: { message: 'Too many requests' } }, headers: { 'retry-after': '7' } }));
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    expect((await env.router.testConnection(env.providers[0]!)).error).toMatch(/rate limiting.*7 s/);
    mock.setRoute('GET /v1/models', () => ({ status: 429, json: { error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } } }));
    expect((await env.router.testConnection(env.providers[0]!)).error).toMatch(/out of credit or over its quota/);
  });

  it('unreachable host (connection refused)', async () => {
    const dead = await startMockLlm();
    const url = dead.baseUrl;
    await dead.stop();
    const env = makeEnv([provider('openai-compatible', url, { label: 'Home server' })], { 'key-openai-compatible': 'k' });
    const r = await env.router.testConnection(env.providers[0]!);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/Cannot connect to Home server.*connection refused/);
  });

  it('unknown host name', async () => {
    const env = makeEnv([provider('openai-compatible', 'http://no-such-host.invalid/v1')], { 'key-openai-compatible': 'k' });
    const r = await env.router.testConnection(env.providers[0]!);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/host name does not resolve|Cannot reach/);
  });

  it('timeout', async () => {
    mock.setLatency(400);
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' }, { probeTimeoutMs: 60 });
    const r = await env.router.testConnection(env.providers[0]!);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/did not answer in time/);
  });

  it('server error and non-JSON answers', async () => {
    mock.failNext(1, 502, 'bad gateway');
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    expect((await env.router.testConnection(env.providers[0]!)).error).toMatch(/server error \(HTTP 502\)/);
    mock.setRoute('GET /v1/models', () => ({ text: '<html>login</html>' }));
    mock.queue({ text: 'x' });
    const r = await env.router.testConnection(env.providers[0]!, { model: 'm' });
    // listing answered garbage: base URL smell → tries generation, which works on the mock
    expect(r.ok).toBe(true);
  });

  it('missing key, disabled-free kinds, unsupported and speech kinds', async () => {
    const env = makeEnv([
      provider('openai', undefined, { id: 'noKey', apiKeyRef: undefined }),
      provider('bedrock', undefined, { id: 'bedrock' }),
      provider('elevenlabs', undefined, { id: 'el' }),
    ]);
    expect((await env.router.testConnection(env.providers[0]!)).error).toMatch(/needs an API key/);
    expect((await env.router.testConnection(env.providers[1]!)).error).toMatch(/not supported yet/);
    expect((await env.router.testConnection(env.providers[2]!)).error).toMatch(/speech provider/);
  });

  it('Ollama: a model typed without the implicit ":latest" tag still gets its listed capabilities (no vision → no images sent)', async () => {
    mock.setRoute('GET /api/tags', () => ({ json: { models: [{ name: 'my-model:latest' }] } }));
    mock.setRoute('POST /api/show', () => ({ json: { capabilities: ['completion', 'tools'] } }));
    const env = makeEnv([provider('ollama', mock.baseUrl, { apiKeyRef: undefined })]);
    const caps = await env.router.capabilities({ providerId: 'ollama', model: 'my-model' });
    expect(caps.vision).toBe(false);
    expect(caps.tools).toBe(true);
    expect((await env.router.capabilities({ providerId: 'ollama', model: 'my-model:latest' })).vision).toBe(false);
  });

  it('keyless local server (Ollama-like) needs no key', async () => {
    mock.setRoute('GET /api/tags', () => ({ json: { models: [{ name: 'llama3.2:3b' }] } }));
    mock.setRoute('POST /api/show', () => ({ json: { capabilities: ['completion'] } }));
    const env = makeEnv([provider('ollama', mock.baseUrl, { apiKeyRef: undefined })]);
    expect(await env.router.testConnection(env.providers[0]!)).toMatchObject({ ok: true, models: 1 });
    expect(mock.requests[0]?.headers.authorization).toBeUndefined();
  });
});
