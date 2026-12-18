/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateText, isStepCount, streamText, tool } from 'ai';
import { z } from 'zod';
import { withFallback } from '../../src/llm/fallback';
import { startMockLlm, type MockLlm } from '../support/mock-llm-server';
import { makeEnv, provider } from './helpers';

let primary: MockLlm;
let backup: MockLlm;
beforeEach(async () => {
  primary = await startMockLlm();
  backup = await startMockLlm();
});
afterEach(async () => {
  await primary.stop();
  await backup.stop();
});

const setup = () =>
  makeEnv(
    [provider('openai-compatible', primary.baseUrl, { id: 'main' }), provider('openai-compatible', backup.baseUrl, { id: 'spare' })],
    { 'key-main': 'k', 'key-spare': 'k' },
  );
const A = { providerId: 'main', model: 'big' };
const B = { providerId: 'spare', model: 'small' };

describe('withFallback', () => {
  it('uses the primary when it works', async () => {
    primary.queue({ text: 'from primary' });
    const env = setup();
    const r = await generateText({ model: withFallback(env.router, A, [B]), prompt: 'x', maxRetries: 0 });
    expect(r.text).toBe('from primary');
    expect(backup.chatRequests).toHaveLength(0);
  });

  it.each([
    ['rate limit', { error: { status: 429, message: 'slow' } }],
    ['server error', { error: { status: 503, message: 'down' } }],
    ['bad key', { error: { status: 401, message: 'no' } }],
    ['dropped connection', { dropConnection: true }],
  ])('generateText falls back on %s', async (_n, turn) => {
    primary.queue(turn);
    backup.queue({ text: 'from backup' });
    const env = setup();
    const events: string[] = [];
    const model = withFallback(env.router, A, [B], { onFallback: (e) => events.push(`${e.from.providerId}->${e.to.providerId}:${e.error.code}`) });
    const r = await generateText({ model, prompt: 'x', maxRetries: 0 });
    expect(r.text).toBe('from backup');
    expect(backup.chatRequests[0]?.model).toBe('small');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatch(/^main->spare:/);
  });

  it('streamText falls back on an HTTP error before any output', async () => {
    primary.queue({ error: { status: 500, message: 'boom' } });
    backup.queue({ text: 'stream from backup' });
    const env = setup();
    const result = streamText({ model: withFallback(env.router, A, [B]), prompt: 'x', maxRetries: 0 });
    expect(await result.text).toBe('stream from backup');
  });

  it('does not fall back on request errors (400) or when the user cancels', async () => {
    primary.queue({ error: { status: 400, message: 'context length exceeded' } });
    backup.queue({ text: 'should not be used' });
    const env = setup();
    await expect(generateText({ model: withFallback(env.router, A, [B]), prompt: 'x', maxRetries: 0 })).rejects.toBeDefined();
    expect(backup.chatRequests).toHaveLength(0);

    const ctrl = new AbortController();
    primary.queue({ delayMs: 300, text: 'late' });
    const p = generateText({ model: withFallback(env.router, A, [B]), prompt: 'x', maxRetries: 0, abortSignal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 30);
    await expect(p).rejects.toBeDefined();
    expect(backup.chatRequests).toHaveLength(0);
  });

  it('tries the whole chain and throws the last error when everything fails', async () => {
    primary.queue({ error: { status: 503, message: 'a' } });
    backup.queue({ error: { status: 502, message: 'b' } });
    const env = setup();
    const err = await generateText({ model: withFallback(env.router, A, [B]), prompt: 'x', maxRetries: 0 }).catch((e: unknown) => e);
    expect((err as { statusCode?: number }).statusCode).toBe(502);
  });

  it('skips a failed binding during the cooldown, then retries it', async () => {
    const env = setup();
    const model = withFallback(env.router, A, [B], { cooldownMs: 10_000, now: () => env.clock.t });
    primary.queue({ error: { status: 503, message: 'down' } });
    backup.queue({ text: 'b1' }, { text: 'b2' }, { text: 'b3' });
    expect((await generateText({ model, prompt: 'x', maxRetries: 0 })).text).toBe('b1');
    const primaryHits = primary.chatRequests.length;
    expect((await generateText({ model, prompt: 'x', maxRetries: 0 })).text).toBe('b2');
    expect(primary.chatRequests.length).toBe(primaryHits); // skipped
    env.clock.t += 11_000;
    primary.queue({ text: 'primary is back' });
    expect((await generateText({ model, prompt: 'x', maxRetries: 0 })).text).toBe('primary is back');
  });

  it('works inside a multi-step tool loop and keeps tool semantics', async () => {
    primary.queue({ error: { status: 503, message: 'down' } });
    backup.queue({ toolCalls: [{ name: 'ping', arguments: {} }] }, { text: 'pong received' });
    const env = setup();
    const r = await generateText({
      model: withFallback(env.router, A, [B]),
      prompt: 'x',
      maxRetries: 0,
      stopWhen: isStepCount(3),
      tools: { ping: tool({ description: 'ping', inputSchema: z.object({}), execute: async () => 'pong' }) },
    });
    expect(r.text).toBe('pong received');
    expect(backup.chatRequests[1]?.lastToolResult).toBe('pong');
  });

  it('a misconfigured fallback binding does not mask the primary success', async () => {
    primary.queue({ text: 'ok' });
    const env = setup();
    const r = await generateText({ model: withFallback(env.router, A, [{ providerId: 'ghost', model: 'm' }]), prompt: 'x', maxRetries: 0 });
    expect(r.text).toBe('ok');
  });
});
