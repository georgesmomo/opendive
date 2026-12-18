import { describe, expect, it } from 'vitest';
import { setup } from './harness';
import { promptTexts, type LanguageModelV4CallOptions } from '../../src/testing/mock-llm';

describe('agent session: newConversation', () => {
  it('closes the history row, forgets the context and opens a new row on the next message', async () => {
    let second: LanguageModelV4CallOptions | undefined;
    const h = setup({
      steps: [
        { text: 'About tulips.', toolCalls: [{ name: 'done', input: { summary: 'Tulips done.' } }] },
        (c) => { second = c; return { text: 'About roses.', toolCalls: [{ name: 'done', input: { summary: 'Roses done.' } }] }; },
      ],
      pricing: { orchestrator: { input: 1, output: 2 } },
    });
    await h.session.send('Tell me about tulips');
    const firstId = h.session.id;
    expect(h.session.messages().length).toBeGreaterThan(0);
    expect(h.session.history().length).toBeGreaterThan(0);

    await h.session.newConversation();

    // the first conversation is closed in the history, with its title, tokens and cost
    const first = h.platform.history.sessionsById.get(firstId)!;
    expect(first).toMatchObject({ title: 'Tell me about tulips' });
    expect(first.endedAt).toBeDefined();
    expect(first.inputTokens).toBeGreaterThan(0);
    expect(first.costUsd).toBeGreaterThan(0);
    expect(h.platform.history.entries.some((e) => e.sessionId === firstId && e.kind === 'new-conversation')).toBe(true);
    // everything the session remembers is gone, and the id changed
    expect(h.session.id).not.toBe(firstId);
    expect(h.session.history()).toEqual([]);
    expect(h.session.messages()).toEqual([]);
    expect(h.session.status).toBe('idle');
    // no history row exists for the new conversation until the first message
    expect(h.platform.history.sessionsById.has(h.session.id)).toBe(false);

    await h.session.send('Tell me about roses');
    // the model of the second conversation never saw the first one
    const prompt = promptTexts(second!).join('\n');
    expect(prompt).toContain('Tell me about roses');
    expect(prompt).not.toContain('tulips');
    expect(prompt).not.toContain('Tulips done');
    // and the history now holds two sessions, each with its own cost counter
    const secondRow = h.platform.history.sessionsById.get(h.session.id)!;
    expect(secondRow).toMatchObject({ title: 'Tell me about roses' });
    expect(secondRow.startedAt).toBeGreaterThanOrEqual(first.startedAt);
    expect(h.platform.history.sessionsById.size).toBe(2);
    // the cost counter restarted: the second row only counts the second conversation's calls
    expect(secondRow.inputTokens).toBe(first.inputTokens);
    expect(h.platform.history.entries.filter((e) => e.sessionId === h.session.id).every((e) => e.kind !== 'new-conversation')).toBe(true);
  });

  it('stops a running task first (the host asked the user before)', async () => {
    const h = setup({ steps: [{ hang: true, text: 'Thinking' }, { text: 'Fresh start.', toolCalls: [{ name: 'done', input: { summary: 'ok' } }] }] });
    const firstId = h.session.id;
    const running = h.session.send('long task');
    await h.waitFor('assistant-delta');
    await h.session.newConversation();
    await running;
    expect(h.session.status).toBe('idle');
    expect(h.of('error')).toHaveLength(0);
    expect(h.session.history()).toEqual([]);
    expect(h.platform.history.sessionsById.get(firstId)!.endedAt).toBeDefined();
    expect(h.platform.history.entries.some((e) => e.sessionId === firstId && e.kind === 'stop')).toBe(true);
    // usable again
    await h.session.send('next task');
    expect(h.of('assistant-message').at(-1)!.text).toBe('Fresh start.');
    expect(h.platform.history.sessionsById.get(h.session.id)).toMatchObject({ title: 'next task' });
  });

  it('drops a pending question: the next message starts a task instead of answering it', async () => {
    const h = setup({
      steps: [
        { toolCalls: [{ name: 'ask_user', input: { question: 'Which colour?' } }] },
        { text: 'Plain.', toolCalls: [{ name: 'done', input: { summary: 'Plain.' } }] },
      ],
    });
    const running = h.session.send('paint it');
    await h.waitFor('question');
    await h.session.newConversation();
    await running;
    expect(h.session.status).toBe('idle');
    expect(h.session.history()).toEqual([]);
    await h.session.send('something else');
    expect(h.of('user-message').map((e) => e.text)).toEqual(['paint it', 'something else']);
    expect(h.of('done').at(-1)!.summary).toBe('Plain.');
  });

  it('does nothing harmful on a conversation that never started', async () => {
    const h = setup({ steps: [] });
    const id = h.session.id;
    await h.session.newConversation();
    expect(h.session.status).toBe('idle');
    expect(h.platform.history.sessionsById.size).toBe(0);
    expect(h.platform.history.entries).toEqual([]);
    expect(h.session.id).not.toBe(id);
  });
});
