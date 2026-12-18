/// <reference types="node" />
/**
 * Providers that do not speak the OpenAI chat dialect cannot be served by the mock server, so their
 * wiring (URL, auth header, custom headers, extras, reasoning mapping) is checked with a recording fetch.
 */
import { describe, expect, it } from 'vitest';
import { generateText } from 'ai';
import { createLlmRouter } from '../../src/llm/router';
import { callSettings } from '../../src/llm/call-settings';
import type { ProviderConfig } from '../../src/contracts/settings';
import { provider, stubFetch } from './helpers';

async function call(cfg: ProviderConfig, model: string, key = 'sk-secret', settings: object = {}) {
  const { f, calls } = stubFetch();
  const router = createLlmRouter({ getProviders: () => [cfg], secrets: { get: async () => key }, fetch: f });
  const m = await router.languageModel({ providerId: cfg.id, model });
  await generateText({ model: m, prompt: 'hi', maxRetries: 0, ...settings }).catch(() => undefined);
  expect(calls.length).toBe(1);
  return calls[0]!;
}

describe('provider wiring', () => {
  it('anthropic: x-api-key, /v1/messages, custom headers, reasoning → thinking', async () => {
    const cfg = provider('anthropic', undefined, { headers: { 'x-extra': '1' } });
    const b = { providerId: 'anthropic', model: 'claude-sonnet-5-5', reasoningEffort: 'medium' as const, maxOutputTokens: 4000 };
    const c = await call(cfg, b.model, 'sk-ant', callSettings(b, { reasoning: true }, { kind: 'anthropic' }));
    expect(c.url).toBe('https://api.anthropic.com/v1/messages');
    expect(c.headers['x-api-key']).toBe('sk-ant');
    expect(c.headers['x-extra']).toBe('1');
    expect(JSON.stringify(c.body)).toMatch(/thinking|effort/);
  });

  it('anthropic: base URL override', async () => {
    const c = await call(provider('anthropic', 'https://gateway.test/anthropic/v1'), 'claude-haiku-5-5');
    expect(c.url).toBe('https://gateway.test/anthropic/v1/messages');
  });

  it('google: x-goog-api-key and models/<id>:generateContent', async () => {
    const c = await call(provider('google', undefined), 'gemini-3.5-flash', 'g-key');
    expect(c.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash:generateContent');
    expect(c.headers['x-goog-api-key']).toBe('g-key');
  });

  it('openai (official URL): Responses API, bearer key, organization header', async () => {
    const c = await call(provider('openai', undefined, { extra: { organization: 'org-1' } }), 'gpt-5.4-mini', 'sk-o');
    expect(c.url).toBe('https://api.openai.com/v1/responses');
    expect(c.headers.authorization).toBe('Bearer sk-o');
    expect(c.headers['openai-organization']).toBe('org-1');
  });

  it('openai (custom gateway): Chat Completions unless extra.api says otherwise', async () => {
    expect((await call(provider('openai', 'https://gw.test/v1'), 'gpt-5.4')).url).toBe('https://gw.test/v1/chat/completions');
    expect((await call(provider('openai', 'https://gw.test/v1', { extra: { api: 'responses' } }), 'gpt-5.4')).url).toBe('https://gw.test/v1/responses');
  });

  it('azure: resource name, api-key header and api-version', async () => {
    const cfg = provider('azure-openai', undefined, { extra: { resourceName: 'my-res', apiVersion: '2025-04-01-preview', api: 'chat', useDeploymentBasedUrls: 'true' } });
    const c = await call(cfg, 'my-deployment', 'az-key');
    expect(c.url).toContain('https://my-res.openai.azure.com/openai/deployments/my-deployment/chat/completions');
    expect(c.url).toContain('api-version=2025-04-01-preview');
    expect(c.headers['api-key']).toBe('az-key');
  });

  it('azure: base URL replaces the resource name', async () => {
    const c = await call(provider('azure-openai', 'https://eu.gateway.test/openai/v1', { extra: { api: 'chat' } }), 'dep');
    expect(c.url.startsWith('https://eu.gateway.test/openai/v1/chat/completions')).toBe(true);
  });

  it('xai, mistral, groq, deepseek, openrouter, together use their documented hosts', async () => {
    expect((await call(provider('xai', undefined), 'grok-4.3')).url).toBe('https://api.x.ai/v1/responses');
    expect((await call(provider('mistral', undefined), 'mistral-large-latest')).url).toBe('https://api.mistral.ai/v1/chat/completions');
    expect((await call(provider('groq', undefined), 'llama-3.3-70b-versatile')).url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect((await call(provider('deepseek', undefined), 'deepseek-v4-pro')).url).toBe('https://api.deepseek.com/chat/completions');
    expect((await call(provider('openrouter', undefined), 'openai/gpt-5.5')).url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect((await call(provider('together', undefined), 'meta-llama/Llama-3.3-70B-Instruct-Turbo')).url).toBe('https://api.together.xyz/v1/chat/completions');
    expect((await call(provider('fireworks', undefined), 'accounts/fireworks/models/x')).url).toBe('https://api.fireworks.ai/inference/v1/chat/completions');
    expect((await call(provider('cerebras', undefined), 'llama3.1-8b')).url).toBe('https://api.cerebras.ai/v1/chat/completions');
    expect((await call(provider('perplexity', undefined), 'sonar')).url).toBe('https://api.perplexity.ai/chat/completions');
  });

  it('openrouter: custom base honoured; the key is a bearer', async () => {
    const c = await call(provider('openrouter', 'https://my-proxy.test/api/v1'), 'x/y', 'or-key');
    expect(c.url).toBe('https://my-proxy.test/api/v1/chat/completions');
    expect(c.headers.authorization).toBe('Bearer or-key');
  });
});
