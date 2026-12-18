/// <reference types="node" />
/**
 * End-to-end scenarios 10 and 12: provider failure paths surface as readable `error` events and the
 * session recovers; token usage / cost / audit trail are recorded.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act, API_KEY, closeAll, createStack, markOf, SECRET_NAME, type Stack } from './stack';

afterEach(closeAll);

const okAfter = (req: { toolResultCount: number }) => (req.toolResultCount === 0 ? { text: 'All good.' } : { text: 'All good.' });

async function expectRecovery(s: Stack, task = 'try again'): Promise<void> {
  const before = s.of('assistant-message').length;
  await s.session.send(task);
  expect(s.session.status).toBe('idle');
  expect(s.of('assistant-message').length).toBe(before + 1);
  expect(s.of('assistant-message').at(-1)!.text).toBe('All good.');
}

describe('e2e 10: provider failure paths', () => {
  it('wrong API key: readable, non-recoverable error; fixing the key makes the next task work', async () => {
    const s = await createStack({ storedKey: 'sk-wrong', handler: okAfter });
    await s.session.send('hello');
    expect(s.mock.requests.length).toBeGreaterThan(0);
    expect(s.mock.requests.every((r) => !r.authorized)).toBe(true);
    expect(s.mock.requests.filter((r) => r.path.endsWith('/chat/completions'))).toHaveLength(1); // 401 is not retried
    expect(s.mock.chatRequests).toEqual([]); // rejected before the body was served
    const err = s.of('error');
    expect(err).toHaveLength(1);
    expect(err[0]!.recoverable).toBe(false);
    expect(err[0]!.message).toMatch(/rejected the API key/i);
    expect(err[0]!.code).toBe('llm.invalid-key');
    expect(err[0]!.message).toContain('401');
    expect(err[0]!.message).toContain('Incorrect API key');
    expect(err[0]!.message).not.toMatch(/undefined|\[object/);
    await s.session.whenIdle();
    expect(s.session.status).toBe('error'); // failed task: no task running, waiting for the user to fix and retry
    expect(s.platform.history.entries.some((e) => e.kind === 'error')).toBe(true);
    expect(s.platform.history.sessionsById.get(s.session.id)?.endedAt).toBeDefined();

    // the user pastes the right key in the settings → the router picks the new secret up, no restart needed
    s.platform.secretValues.set(SECRET_NAME, API_KEY);
    await expectRecovery(s);
    expect(s.mock.requests.at(-1)!.authorized).toBe(true);
  });

  it('server 500: readable recoverable error, then a normal task works', async () => {
    const s = await createStack({ handler: okAfter });
    s.mock.queue({ error: { status: 500, message: 'upstream exploded' } });
    await s.session.send('hello');
    const err = s.of('error');
    expect(err).toHaveLength(1);
    expect(err[0]).toMatchObject({ recoverable: true });
    expect(err[0]!.message).toContain('HTTP 500');
    expect(err[0]!.message).toContain('upstream exploded');
    expect(s.of('assistant-message')).toEqual([]);
    await expectRecovery(s);
  });

  it('rate limit (429) is reported as such', async () => {
    const s = await createStack({ handler: okAfter });
    s.mock.queue({ error: { status: 429, message: 'slow down', code: 'rate_limit_exceeded' } });
    await s.session.send('hello');
    expect(s.of('error')[0]).toMatchObject({ recoverable: true });
    expect(s.of('error')[0]!.message).toMatch(/rate limit/i);
    await expectRecovery(s);
  });

  it('a dropped connection is reported, not swallowed', async () => {
    const s = await createStack({ handler: okAfter });
    s.mock.queue({ dropConnection: true });
    await s.session.send('hello');
    const err = s.of('error');
    expect(err).toHaveLength(1);
    expect(err[0]!.recoverable).toBe(true);
    expect(err[0]!.message.length).toBeGreaterThan(10);
    expect(err[0]!.message).not.toMatch(/undefined|\[object/);
    await expectRecovery(s);
  });

  it('an error in the middle of a task (second model call) ends it cleanly and keeps the first action', async () => {
    const s = await createStack({ handler: (req) => (req.index === 1 ? { toolCalls: [act('click', { element: markOf(req, 'New note') })] } : { text: 'All good.' }) });
    s.mock.setHandler((req) => (req.index === 1 ? { toolCalls: [act('click', { element: markOf(req, 'New note') })] } : req.index === 2 ? { error: { status: 503, message: 'overloaded' } } : { text: 'All good.' }));
    await s.session.send('click it');
    expect(s.desktop.actions).toHaveLength(1);
    expect(s.of('error')).toHaveLength(1);
    expect(s.of('error')[0]!.message).toContain('503');
    expect(s.of('done')).toEqual([]);
    expect(s.desktop.ghostCursor).toBeNull(); // the overlay is left clean
    await expectRecovery(s);
  });

  it('server unreachable (connection refused)', async () => {
    const s = await createStack({ handler: okAfter });
    await s.mock.stop();
    await s.session.send('hello');
    const err = s.of('error');
    expect(err).toHaveLength(1);
    expect(err[0]!.recoverable).toBe(true);
    expect(err[0]!.message).toMatch(/connect|fetch|network|ECONNREFUSED/i);
    expect(s.session.status).toBe('error');
  });

  it('a provider that was removed from the settings is explained in plain words', async () => {
    const s = await createStack({ handler: okAfter });
    s.settings.providers = [];
    await s.session.send('hello');
    expect(s.of('error')).toHaveLength(1);
    expect(s.of('error')[0]!.message).toContain('is not configured any more');
    expect(s.of('error')[0]!.message).not.toMatch(/^Model call failed/);
    expect(s.mock.requests).toEqual([]);
  });

  it('a disabled provider and a missing key are explained, and are not "retry will fix it" errors', async () => {
    const s = await createStack({ handler: okAfter });
    s.settings.providers[0]!.enabled = false;
    await s.session.send('hello');
    expect(s.of('error')[0]!.message).toContain('disabled');
    expect(s.of('error')[0]!.recoverable).toBe(false);

    s.settings.providers[0]!.enabled = true;
    s.platform.secretValues.delete(SECRET_NAME);
    await s.session.send('hello');
    // an openai-compatible endpoint may legitimately need no key, so the call goes out without one and the server's 401 explains it
    expect(s.of('error')[1]!.message).toMatch(/rejected the API key.*401/);
    expect(s.of('error')[1]!.recoverable).toBe(false);
    expect(s.mock.requests.at(-1)!.headers.authorization).toBeUndefined();

    s.platform.secretValues.set(SECRET_NAME, API_KEY);
    await expectRecovery(s);
  });

  it('no orchestrator configured: non-recoverable configuration error, no request sent', async () => {
    const s = await createStack({ settings: { roles: { orchestrator: null } }, handler: okAfter });
    await s.session.send('hello');
    expect(s.of('error')[0]).toMatchObject({ recoverable: false });
    expect(s.of('error')[0]!.message).toContain('No orchestrator model');
    expect(s.mock.requests).toEqual([]);
  });

  it('malformed or unknown tool calls from the model are fed back as errors, the loop continues', async () => {
    const s = await createStack({
      handler: (req) => {
        switch (req.toolResultCount) {
          case 0: return { toolCalls: [{ name: 'click', arguments: '{"element": ' }] }; // truncated JSON
          case 1: return { toolCalls: [act('click', { element: 'the big button' })] }; // schema violation
          case 2: return { toolCalls: [{ name: 'launch_rocket', arguments: { target: 'moon' } }] }; // unknown tool
          default: return { toolCalls: [act('done', { summary: 'gave up gracefully' })] };
        }
      },
    });
    await s.session.send('do something odd');
    expect(s.desktop.actions).toEqual([]);
    expect(s.of('error')).toEqual([]);
    const results = s.mock.chatRequests.map((r) => r.lastToolResult);
    expect(results[1]).toMatch(/^Invalid call to click/);
    expect(results[2]).toMatch(/^Invalid call to click/);
    expect(results[3]).toMatch(/^Invalid call to launch_rocket/);
    expect(s.of('tool-result').map((r) => r.ok)).toEqual([false, false, false, true]);
    expect(s.of('done')[0]!.summary).toBe('gave up gracefully');
  });
});

describe('e2e 12: usage accounting and audit trail', () => {
  it('reports server token usage per model call, in the session record and in the audit log', async () => {
    const s = await createStack({
      pricing: { 'agent-model': { input: 2, output: 10 } },
      handler: (req) =>
        req.toolResultCount === 0
          ? { toolCalls: [act('click', { element: markOf(req, 'New note') })], usage: { promptTokens: 1200, completionTokens: 40 } }
          : { text: 'Clicked.', toolCalls: [act('done', { summary: 'Clicked the button.' })], usage: { promptTokens: 2000, completionTokens: 60 } },
    });
    await s.session.send('Click New note');

    const usage = s.of('usage').map((u) => u.usage);
    expect(usage).toHaveLength(2);
    expect(usage[0]).toMatchObject({ role: 'orchestrator', providerId: 'mock', model: 'agent-model', inputTokens: 1200, outputTokens: 40, images: 1 });
    expect(usage[0]!.costUsd).toBeCloseTo((1200 * 2 + 40 * 10) / 1e6, 9);
    expect(usage[1]).toMatchObject({ inputTokens: 2000, outputTokens: 60, images: 2 });
    expect(usage[1]!.costUsd).toBeCloseTo((2000 * 2 + 60 * 10) / 1e6, 9);
    // usage precedes the tool-call events of the same step, and each model call reports exactly once
    const types = s.types();
    expect(types.indexOf('usage')).toBeLessThan(types.indexOf('tool-call'));

    const rec = s.platform.history.sessionsById.get(s.session.id)!;
    expect(rec).toMatchObject({ id: s.session.id, title: 'Click New note', mode: 'act', inputTokens: 3200, outputTokens: 100 });
    expect(rec.costUsd).toBeCloseTo((3200 * 2 + 100 * 10) / 1e6, 9);
    expect(rec.startedAt).toBeLessThanOrEqual(rec.endedAt!);

    // audit: every tool call is there with its input and the app it landed in, all tagged with the session
    const audit = s.platform.history.entries;
    expect(audit.every((e) => e.sessionId === s.session.id)).toBe(true);
    const calls = audit.filter((e) => e.kind === 'tool-call');
    expect(calls.map((e) => e.summary)).toEqual(['Click “New note” button', 'Done']);
    expect(calls[0]!.detail).toMatchObject({ name: 'click', input: { element: 1, intent: 'e2e', sensitive: 'none' }, app: 'gnote' });
    expect(audit.filter((e) => e.kind === 'tool-result').map((e) => e.summary)).toEqual(['Click “New note” button']);
    expect(audit.map((e) => e.kind)).toEqual(expect.arrayContaining(['user-message', 'assistant-message', 'done']));
    expect(audit.find((e) => e.kind === 'assistant-message')!.model).toBe('agent-model');
    expect(audit.find((e) => e.kind === 'user-message')!.summary).toBe('Click New note');
    // audit order is chronological
    expect(audit.map((e) => e.id)).toEqual([...audit.map((e) => e.id)].sort((a, b) => a! - b!));
  });

  it('accumulates across tasks of the same session and leaves cost undefined for unknown prices', async () => {
    const s = await createStack({ handler: () => ({ text: 'hi', usage: { promptTokens: 100, completionTokens: 5 } }) });
    await s.session.send('first');
    await s.session.send('second');
    expect(s.of('usage').map((u) => u.usage.costUsd)).toEqual([undefined, undefined]);
    const rec = s.platform.history.sessionsById.get(s.session.id)!;
    expect(rec).toMatchObject({ title: 'first', inputTokens: 200, outputTokens: 10 });
    expect(rec.costUsd).toBeUndefined();
    expect(s.platform.history.entries.filter((e) => e.kind === 'user-message').map((e) => e.summary)).toEqual(['first', 'second']);
  });

  it('records token usage even when the task is stopped mid-way', async () => {
    const s = await createStack({ handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('screenshot')], usage: { promptTokens: 500, completionTokens: 10 } } : { text: 'x'.repeat(2000), chunkDelayMs: 20 }) });
    const running = s.session.send('look then talk a lot');
    await s.waitFor('assistant-delta');
    await s.session.stop();
    await running;
    const rec = s.platform.history.sessionsById.get(s.session.id)!;
    expect(rec.inputTokens).toBeGreaterThanOrEqual(500);
    expect(rec.endedAt).toBeDefined();
  });
});
