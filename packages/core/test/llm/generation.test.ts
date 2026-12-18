/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateText, isStepCount, streamText, tool } from 'ai';
import { z } from 'zod';
import { classifyError, LlmError } from '../../src/llm/errors';
import { callSettings } from '../../src/llm/call-settings';
import { startMockLlm, type MockLlm } from '../support/mock-llm-server';
import { makeEnv, provider } from './helpers';
import type { ProviderKind } from '../../src/contracts/settings';

let mock: MockLlm;
beforeEach(async () => {
  mock = await startMockLlm();
});
afterEach(async () => {
  await mock.stop();
});

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('router + real AI SDK against the mock server', () => {
  it('generates text', async () => {
    mock.queue({ text: 'Hello from the mock' });
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'sk-1' });
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm1' });
    const r = await generateText({ model, prompt: 'hi', maxRetries: 0 });
    expect(r.text).toBe('Hello from the mock');
    expect(r.usage.inputTokens).toBeGreaterThan(0);
    expect(mock.chatRequests[0]?.model).toBe('m1');
    expect(mock.requests[0]?.headers.authorization).toBe('Bearer sk-1');
  });

  // Every kind served by an OpenAI-chat dialect package must reach the same endpoint and parse the answer.
  const chatKinds: ProviderKind[] = ['openai', 'openai-compatible', 'ollama', 'lmstudio', 'together', 'fireworks', 'cerebras', 'perplexity', 'groq', 'deepseek', 'mistral', 'openrouter'];
  it.each(chatKinds)('kind %s talks to a custom base URL', async (kind) => {
    mock.queue({ text: `via ${kind}` });
    const env = makeEnv([provider(kind, mock.baseUrl)], { [`key-${kind}`]: 'k' });
    const model = await env.router.languageModel({ providerId: kind, model: 'some-model' });
    const r = await generateText({ model, prompt: 'hi', maxRetries: 0 });
    expect(r.text).toBe(`via ${kind}`);
    expect(mock.requests.at(-1)?.path).toBe('/v1/chat/completions');
  });

  it('streams text and reports usage from the final chunk', async () => {
    mock.queue({ text: 'The quick brown fox jumps over the lazy dog', usage: { promptTokens: 11, completionTokens: 9 } });
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
    const result = streamText({ model, prompt: 'go', maxRetries: 0 });
    const parts: string[] = [];
    for await (const d of result.textStream) parts.push(d);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe('The quick brown fox jumps over the lazy dog');
    const usage = await result.usage;
    expect(usage.inputTokens).toBe(11);
    expect(usage.outputTokens).toBe(9);
    expect(mock.chatRequests[0]?.stream).toBe(true);
  });

  it('round-trips streamed tool calls', async () => {
    const clicks: Array<{ x: number; y: number }> = [];
    mock.queue({ text: 'Clicking.', toolCalls: [{ name: 'click', arguments: { x: 120, y: 340 } }] });
    mock.setHandler((req) => (req.lastToolResult?.includes('clicked') ? { text: 'All done.' } : undefined));
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
    const result = streamText({
      model,
      prompt: 'click the button',
      maxRetries: 0,
      stopWhen: isStepCount(4),
      tools: {
        click: tool({
          description: 'Click at a position',
          inputSchema: z.object({ x: z.number(), y: z.number() }),
          execute: async ({ x, y }) => {
            clicks.push({ x, y });
            return `clicked ${x},${y}`;
          },
        }),
      },
    });
    const text = await result.text;
    expect(clicks).toEqual([{ x: 120, y: 340 }]);
    expect(text).toContain('All done.');
    expect(mock.chatRequests).toHaveLength(2);
    // Tool definitions were sent, then the tool result came back in the conversation.
    expect(mock.chatRequests[0]?.toolNames).toEqual(['click']);
    expect(mock.chatRequests[1]?.lastToolResult).toContain('clicked 120,340');
    expect((await result.steps).length).toBe(2);
  });

  it('round-trips non-streamed tool calls with several calls in one turn', async () => {
    const seen: string[] = [];
    mock.queue({ toolCalls: [{ name: 'a', arguments: {} }, { name: 'b', arguments: { v: 2 } }] });
    mock.queue({ text: 'ok' });
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
    const r = await generateText({
      model,
      prompt: 'x',
      maxRetries: 0,
      stopWhen: isStepCount(3),
      tools: {
        a: tool({ description: 'a', inputSchema: z.object({}), execute: async () => void seen.push('a') }),
        b: tool({ description: 'b', inputSchema: z.object({ v: z.number() }), execute: async ({ v }) => void seen.push(`b${v}`) }),
      },
    });
    expect(seen).toEqual(['a', 'b2']);
    expect(r.text).toBe('ok');
  });

  it('delivers image input to the server', async () => {
    mock.queue({ text: 'I see a pixel' });
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'vision-m' });
    const r = await generateText({
      model,
      maxRetries: 0,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'file', data: PNG_1PX, mediaType: 'image/png' }] }],
    });
    expect(r.text).toBe('I see a pixel');
    const req = mock.chatRequests[0];
    expect(req?.images).toHaveLength(1);
    expect(req?.images[0]?.mediaType).toBe('image/png');
    expect(req?.images[0]?.bytes).toBe(Buffer.from(PNG_1PX, 'base64').length);
    expect(req?.lastUserText).toBe('What is this?');
  });

  it('honours custom headers and base URL path', async () => {
    const env = makeEnv(
      [provider('openai-compatible', `${mock.origin}/v1`, { headers: { 'x-team': 'opendive', 'http-referer': 'https://example.test' } })],
      { 'key-openai-compatible': 'k' },
    );
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
    await generateText({ model, prompt: 'hi', maxRetries: 0 });
    const h = mock.requests[0]?.headers ?? {};
    expect(h['x-team']).toBe('opendive');
    expect(h['http-referer']).toBe('https://example.test');
    expect(mock.requests[0]?.path).toBe('/v1/chat/completions');
  });

  it('uses the injected fetch (not the global one)', async () => {
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
    await generateText({ model, prompt: 'hi', maxRetries: 0 });
    expect(env.fetchCalls.some((c) => c.url.endsWith('/chat/completions'))).toBe(true);
  });

  it('bare Ollama host gets /v1 appended', async () => {
    const env = makeEnv([provider('ollama', mock.origin, { apiKeyRef: undefined })]);
    const model = await env.router.languageModel({ providerId: 'ollama', model: 'llama3' });
    await generateText({ model, prompt: 'hi', maxRetries: 0 });
    expect(mock.requests[0]?.path).toBe('/v1/chat/completions');
    expect(mock.requests[0]?.headers.authorization).toBeUndefined();
  });

  it('bad key → classified invalid-key error', async () => {
    mock.setApiKey('right-key');
    const env = makeEnv([provider('openai-compatible', mock.baseUrl, { label: 'My server' })], { 'key-openai-compatible': 'wrong' });
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
    const err = await generateText({ model, prompt: 'hi', maxRetries: 0 }).catch((e: unknown) => e);
    const c = classifyError(err, { providerLabel: 'My server' });
    expect(c.code).toBe('invalid-key');
    expect(c.status).toBe(401);
    expect(c.message).toMatch(/My server rejected the API key/);
    expect(c.retryable).toBe(false);
  });

  it('rate limit and server errors are classified and retryable', async () => {
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
    mock.queue({ error: { status: 429, message: 'Rate limit reached', retryAfterSec: 3 } });
    const e429 = classifyError(await generateText({ model, prompt: 'x', maxRetries: 0 }).catch((e: unknown) => e));
    expect(e429.code).toBe('rate-limit');
    expect(e429.retryable).toBe(true);
    expect(e429.retryAfterSec).toBe(3);
    mock.queue({ error: { status: 429, message: 'You exceeded your current quota, please check your plan and billing', code: 'insufficient_quota' } });
    expect(classifyError(await generateText({ model, prompt: 'x', maxRetries: 0 }).catch((e: unknown) => e)).code).toBe('quota');
    mock.queue({ error: { status: 503, message: 'overloaded' } });
    const e503 = classifyError(await generateText({ model, prompt: 'x', maxRetries: 0 }).catch((e: unknown) => e));
    expect(e503.code).toBe('server-error');
    expect(e503.retryable).toBe(true);
    mock.queue({ error: { status: 404, message: 'The model `ghost` does not exist', code: 'model_not_found' } });
    expect(classifyError(await generateText({ model, prompt: 'x', maxRetries: 0 }).catch((e: unknown) => e), { model: 'ghost' }).code).toBe('model-not-found');
  });

  it('a dropped connection is classified as unreachable', async () => {
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
    mock.queue({ dropConnection: true });
    const c = classifyError(await generateText({ model, prompt: 'x', maxRetries: 0 }).catch((e: unknown) => e));
    expect(c.code).toBe('unreachable');
  });

  it('picks up a rotated key and a changed base URL without recreating the router', async () => {
    const second = await startMockLlm();
    try {
      mock.setApiKey('new-key');
      const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'old-key' });
      let model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
      await expect(generateText({ model, prompt: 'x', maxRetries: 0 })).rejects.toBeDefined();
      env.secrets['key-openai-compatible'] = 'new-key';
      model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
      expect((await generateText({ model, prompt: 'x', maxRetries: 0 })).text).toBe('mock response');
      // base URL change
      env.providers[0] = provider('openai-compatible', second.baseUrl);
      model = await env.router.languageModel({ providerId: 'openai-compatible', model: 'm' });
      await generateText({ model, prompt: 'x', maxRetries: 0 }).catch(() => undefined);
      expect(second.requests.length).toBe(1);
    } finally {
      await second.stop();
    }
  });

  it('applies callSettings (max tokens, temperature, reasoning effort) on the wire', async () => {
    const env = makeEnv([provider('openai-compatible', mock.baseUrl)], { 'key-openai-compatible': 'k' });
    const binding = { providerId: 'openai-compatible', model: 'o4-mini', temperature: 0.3, maxOutputTokens: 321, reasoningEffort: 'low' as const };
    const model = await env.router.languageModel(binding);
    await generateText({ model, prompt: 'x', maxRetries: 0, ...(await env.router.callSettings(binding)) });
    const body = mock.chatRequests[0]?.body ?? {};
    expect(body.max_tokens).toBe(321);
    expect(body.reasoning_effort).toBe('low');
    expect(body.temperature).toBeUndefined(); // dropped for reasoning models

    mock.reset();
    const plain = { providerId: 'openai-compatible', model: 'gpt-4o', temperature: 0.3, reasoningEffort: 'high' as const };
    await generateText({ model: await env.router.languageModel(plain), prompt: 'x', maxRetries: 0, ...callSettings(plain, { reasoning: false }) });
    const body2 = mock.chatRequests[0]?.body ?? {};
    expect(body2.temperature).toBe(0.3);
    expect(body2.reasoning_effort).toBeUndefined(); // never sent to a model that does not reason
  });

  it('OpenRouter reasoning goes through its own request field', async () => {
    const env = makeEnv([provider('openrouter', mock.baseUrl)], { 'key-openrouter': 'k' });
    const binding = { providerId: 'openrouter', model: 'anthropic/claude-sonnet-5.5', reasoningEffort: 'medium' as const };
    const model = await env.router.languageModel(binding);
    await generateText({ model, prompt: 'x', maxRetries: 0, ...(await env.router.callSettings(binding)) });
    expect(mock.chatRequests[0]?.body.reasoning).toEqual({ effort: 'medium' });
  });
});

describe('error paths of languageModel()', () => {
  const env = () => makeEnv([
    provider('openai', 'https://example.test/v1', { id: 'no-key', apiKeyRef: undefined, baseUrl: undefined }),
    provider('openai', undefined, { id: 'off', enabled: false }),
    provider('bedrock', undefined, { id: 'bedrock' }),
    provider('vertex', undefined, { id: 'vertex' }),
    provider('local', undefined, { id: 'local' }),
    provider('elevenlabs', undefined, { id: 'eleven' }),
    provider('deepgram', undefined, { id: 'dg' }),
    provider('cartesia', undefined, { id: 'cart' }),
    provider('azure-openai', undefined, { id: 'azure' }),
    provider('openai-compatible', undefined, { id: 'nobase', apiKeyRef: undefined }),
    provider('openai', undefined, { id: 'empty-secret' }),
  ]);
  const code = async (e: ReturnType<typeof env>, id: string, model = 'm') => {
    const err = await e.router.languageModel({ providerId: id, model }).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(LlmError);
    return err as LlmError;
  };

  it('unsupported and non-chat kinds fail with a presentable message', async () => {
    const e = env();
    expect((await code(e, 'bedrock')).code).toBe('unsupported-provider');
    expect((await code(e, 'bedrock')).message).toMatch(/Bedrock is not supported yet/);
    expect((await code(e, 'vertex')).code).toBe('unsupported-provider');
    for (const id of ['local', 'eleven', 'dg', 'cart']) {
      const err = await code(e, id);
      expect(err.code).toBe('not-a-chat-provider');
      expect(err.message).toMatch(/speech provider/);
    }
  });

  it('unknown / disabled / keyless / misconfigured providers', async () => {
    const e = env();
    expect((await code(e, 'ghost')).code).toBe('unknown-provider');
    expect((await code(e, 'off')).code).toBe('provider-disabled');
    expect((await code(e, 'no-key')).code).toBe('missing-key');
    expect((await code(e, 'empty-secret')).code).toBe('missing-key');
    expect((await code(e, 'azure')).code).toBe('missing-key');
    expect((await code(e, 'nobase')).code).toBe('invalid-config');
    expect((await code(e, 'nobase', '')).code).toBe('invalid-config');
  });

  it('azure needs a resource name or base URL', async () => {
    const e = makeEnv([provider('azure-openai', undefined, { id: 'azure' })], { 'key-azure': 'k' });
    const err = await e.router.languageModel({ providerId: 'azure', model: 'dep' }).catch((x: unknown) => x);
    expect((err as LlmError).code).toBe('invalid-config');
    expect((err as LlmError).message).toMatch(/resource name/);
  });
});
