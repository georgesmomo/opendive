import { describe, expect, it } from 'vitest';
import { parseDisguisedToolCall } from '../../src/agent/disguised-call';
import { act, setup } from './harness';

describe('parseDisguisedToolCall', () => {
  it('recognises ask_user arguments printed as text (real gpt-5.4-mini reply)', () => {
    const t = '{"question":"Voulez-vous que j’ouvre l’éditeur de texte intégré ?","choices":["Ouvre l’éditeur de texte intégré","Utilise un éditeur précis"]}';
    expect(parseDisguisedToolCall(t)).toEqual({
      kind: 'ask_user',
      question: 'Voulez-vous que j’ouvre l’éditeur de texte intégré ?',
      choices: ['Ouvre l’éditeur de texte intégré', 'Utilise un éditeur précis'],
    });
  });

  it('handles fences, {name, arguments} wrappers, done and actions', () => {
    expect(parseDisguisedToolCall('```json\n{"summary":"Fait."}\n```')).toEqual({ kind: 'done', summary: 'Fait.' });
    expect(parseDisguisedToolCall('{"name":"ask_user","arguments":{"question":"Lequel ?"}}')).toEqual({ kind: 'ask_user', question: 'Lequel ?' });
    expect(parseDisguisedToolCall('{"name":"click","arguments":"{\\"element\\":3}"}')).toEqual({ kind: 'other', name: 'click' });
    expect(parseDisguisedToolCall('{"element":3,"intent":"open"}')).toEqual({ kind: 'other' });
  });

  it('leaves prose and unrelated JSON alone', () => {
    expect(parseDisguisedToolCall('Bonjour ! Que puis-je faire ?')).toBeNull();
    expect(parseDisguisedToolCall('{"temperature": 21}')).toBeNull();
    expect(parseDisguisedToolCall('{not json}')).toBeNull();
    expect(parseDisguisedToolCall(undefined)).toBeNull();
  });
});

describe('agent session: tool call written as text', () => {
  it('a printed ask_user becomes a real question; the answer goes back to the model', async () => {
    const h = setup({
      steps: [
        { text: '{"question":"Quel éditeur ?","choices":["Gedit","Kate"]}' },
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'ok' } }] },
      ],
    });
    h.session.on((e) => { if (e.type === 'question') setTimeout(() => h.session.answer(e.id, 'Gedit'), 1); });
    await h.session.send('écris un texte');
    expect(h.of('question')[0]).toMatchObject({ text: 'Quel éditeur ?', choices: ['Gedit', 'Kate'] });
    expect(h.of('assistant-message').map((m) => m.text).join('\n')).not.toContain('{');
    expect(h.platform.desktop.actions).toHaveLength(1);
    expect(h.of('done')).toHaveLength(1);
    const lastUser = h.session.messages().filter((m) => m.role === 'user').map((m) => JSON.stringify(m.content));
    expect(lastUser.some((c) => c.includes('The user answered: Gedit'))).toBe(true);
  });

  it('a printed action makes the model retry with a real call', async () => {
    const h = setup({
      steps: [
        { text: '{"element":1,"intent":"open"}' },
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'ok' } }] },
      ],
    });
    await h.session.send('clique');
    expect(h.platform.desktop.actions).toHaveLength(1);
    expect(h.of('done')).toHaveLength(1);
  });

  it('a printed done ends the task with its summary, not raw JSON', async () => {
    const h = setup({ steps: [{ text: '{"summary":"Rien à faire."}' }] });
    await h.session.send('rien');
    expect(h.of('assistant-message').map((m) => m.text)).toEqual(['Rien à faire.']);
    expect(h.of('done')[0]).toMatchObject({ summary: 'Rien à faire.' });
  });
});
