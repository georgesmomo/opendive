/// <reference types="node" />
/**
 * End-to-end scenarios 7–8: ask / guide modes never receive acting tools, and the real built-in
 * skills (repo-root `skills/`) are activated by slash command, trigger phrase and `use_skill`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ACTING_TOOLS } from '../../src/agent/tools';
import { act, center, closeAll, createStack, markOf, messageTexts, NOTE_NODES } from './stack';

afterEach(closeAll);

const SEND = NOTE_NODES[2]!.bounds;
const ACTING = [...ACTING_TOOLS];

describe('e2e 7: ask and guide modes', () => {
  it('ask mode: the server never sees an acting tool, and a hallucinated click is refused', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('click', { element: 1 })] } : { text: 'The Send button is at the bottom right.' }),
    });
    s.session.mode = 'ask';
    await s.session.send('Where is the send button?');
    expect(s.mock.chatRequests.length).toBeGreaterThanOrEqual(2);
    for (const r of s.mock.chatRequests) {
      for (const name of ACTING) expect(r.toolNames, name).not.toContain(name);
      expect(r.toolNames).toEqual(expect.arrayContaining(['annotate', 'screenshot', 'done']));
      expect(r.systemText).toContain('MODE: ASK');
    }
    expect(s.desktop.actions).toEqual([]);
    expect(s.of('blocked')[0]!.reason).toContain('ask mode');
    expect(s.mock.chatRequests[1]!.lastToolResult).toContain('not allowed in ask mode');
    expect(s.of('assistant-message').at(-1)!.text).toContain('bottom right');
    expect(s.session.status).toBe('idle');
  });

  it('guide mode: annotates the screen with overlay shapes, never acts, and waits for the user', async () => {
    const s = await createStack({
      handler: (req) => {
        if (req.toolResultCount === 0) {
          return {
            text: 'Click the Send button, circled on your screen.',
            toolCalls: [
              act('annotate', { items: [{ shape: 'circle', element: markOf(req, 'Send'), label: 'Send' }, { shape: 'arrow', to_element: markOf(req, 'Send') }] }),
              act('type_text', { text: 'sneaky' }), // not allowed in guide mode
            ],
          };
        }
        if (req.toolResultCount === 2) return { toolCalls: [act('wait', { seconds: 0.05, until_change: true })] };
        return { text: 'Well done!' };
      },
    });
    s.session.mode = 'guide';
    await s.session.send('How do I send this note?');

    for (const r of s.mock.chatRequests) {
      for (const name of ACTING) expect(r.toolNames, name).not.toContain(name);
      expect(r.systemText).toContain('MODE: GUIDE');
    }
    expect(s.desktop.actions).toEqual([]);
    // overlay: a circle around the button (radius = half the longest side + 8) and an arrow pointing at it
    const ann = s.desktop.overlayCalls.find((c) => c.method === 'annotate');
    expect(ann && ann.method === 'annotate' && ann.items).toEqual([
      { id: 'ann-1', kind: 'circle', center: center(SEND), radius: 48, label: 'Send' },
      { id: 'ann-2', kind: 'arrow', from: { x: center(SEND).x - 80, y: center(SEND).y - 80 }, to: center(SEND) },
    ]);
    expect(messageTexts(s.mock.chatRequests[1]!).filter((m) => m.role === 'tool').map((m) => m.text)).toEqual([
      'Shown on screen. Annotation ids: ann-1, ann-2.',
      expect.stringContaining('type_text is not allowed in guide mode'),
    ]);
    expect(s.of('blocked')[0]!.reason).toContain('guide mode');
    expect(s.of('tool-call').map((e) => e.call.name)).toEqual(['annotate', 'type_text', 'wait']);
    expect(s.mock.chatRequests[2]!.lastToolResult).toMatch(/Nothing changed|Waited/);
    expect(s.of('assistant-message').map((e) => e.text)).toEqual(['Click the Send button, circled on your screen.', 'Well done!']);
    expect(s.session.status).toBe('idle');
  });

  it('switching the mode between tasks changes the tool list the server gets', async () => {
    const s = await createStack({ handler: () => ({ text: 'ok' }) });
    await s.session.send('first');
    s.session.mode = 'ask';
    await s.session.send('second');
    expect(s.mock.chatRequests[0]!.toolNames).toContain('click');
    expect(s.mock.chatRequests[1]!.toolNames).not.toContain('click');
    expect(s.platform.history.entries.some((e) => e.kind === 'mode')).toBe(true);
  });
});

describe('e2e 8: skills', () => {
  it('loads every real built-in skill from the repo folder', async () => {
    const s = await createStack({ handler: () => ({ text: 'ok' }) });
    expect(s.skills!.all().map((k) => k.id).sort()).toEqual(['draft-email', 'explain-screen', 'fill-form-from-clipboard', 'meeting-notes', 'rename-files', 'show-me-how']);
    await s.session.send('hi');
    const system = s.mock.chatRequests[0]!.systemText;
    expect(system).toContain('AVAILABLE SKILLS');
    for (const id of s.skills!.all().map((k) => k.id)) expect(system).toContain(`- ${id}:`);
    expect(s.mock.chatRequests[0]!.toolNames).toContain('use_skill');
  });

  it('activates a skill by slash command: instructions reach the system prompt, guide autonomy hides acting tools', async () => {
    const s = await createStack({ handler: () => ({ text: 'This is a notes app.' }) });
    await s.session.send('/explain the Send button');
    expect(s.of('skill-activated')).toEqual([{ type: 'skill-activated', skillId: 'explain-screen', name: 'Explain this screen' }]);
    const system = s.mock.chatRequests[0]!.systemText;
    expect(system).toContain('ACTIVE SKILL (id explain-screen)');
    expect(system).toContain('This skill is read-only: do not click, type, scroll or open anything.');
    expect(system).toContain('- focus: "the Send button"');
    expect(system).toContain('- detail: "normal"'); // default of an optional param
    expect(system).not.toContain('AVAILABLE SKILLS');
    expect(s.mock.chatRequests[0]!.toolNames).not.toContain('use_skill');
    for (const name of ACTING) expect(s.mock.chatRequests[0]!.toolNames, name).not.toContain(name);
    expect(system).toContain('MODE: GUIDE'); // the skill's autonomy forces guide mode
    expect(s.of('question')).toEqual([]);
    expect(s.types().indexOf('skill-activated')).toBeGreaterThan(s.types().indexOf('user-message'));
    expect(s.platform.history.entries.some((e) => e.kind === 'skill')).toBe(true);
  });

  it.each(['Please explain this screen to me', 'explique cet écran', "Qu'est-ce que je regarde ?"])('activates a skill by trigger phrase: %s', async (utterance) => {
    const s = await createStack({ handler: () => ({ text: 'ok' }) });
    await s.session.send(utterance);
    expect(s.of('skill-activated')[0]).toMatchObject({ skillId: 'explain-screen' });
    expect(s.mock.chatRequests[0]!.systemText).toContain('ACTIVE SKILL (id explain-screen)');
  });

  it('asks the user for a missing required parameter, then uses the answer', async () => {
    const s = await createStack({ handler: () => ({ text: 'Drafting…' }) });
    const running = s.session.send('/email');
    const q = await s.waitFor('question');
    expect(q.text).toContain('What the email must say');
    expect(s.session.status).toBe('awaiting-user');
    expect(s.mock.chatRequests).toHaveLength(0); // no model call before the parameter is known
    s.session.answer(q.id, 'accept the meeting but propose Thursday');
    await running;
    expect(s.of('skill-activated')[0]).toMatchObject({ skillId: 'draft-email' });
    const system = s.mock.chatRequests[0]!.systemText;
    expect(system).toContain('- intent: "accept the meeting but propose Thursday"');
    expect(system).toContain('- tone: "neutral"');
    expect(s.of('user-message').map((e) => e.text)).toEqual(['/email', 'accept the meeting but propose Thursday']);
    // draft-email is confirm-sensitive: acting tools stay available
    expect(s.mock.chatRequests[0]!.toolNames).toContain('click');
  });

  it('does not ask when the trigger phrase already carries the parameter', async () => {
    const s = await createStack({ handler: () => ({ text: 'ok' }) });
    await s.session.send('draft an email intent: tell Bob I will be late tone: friendly');
    expect(s.of('question')).toEqual([]);
    const system = s.mock.chatRequests[0]!.systemText;
    expect(system).toContain('- intent: "tell Bob I will be late"');
    expect(system).toContain('- tone: "friendly"');
  });

  it('a skill picked by the model through use_skill takes effect on the next request', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [{ name: 'use_skill', arguments: { skill_id: 'explain-screen', params: { detail: 'brief' } } }] } : { text: 'Explained.' }),
    });
    await s.session.send('can you tell me what I am looking at, but briefly');
    expect(s.of('skill-activated')[0]).toMatchObject({ skillId: 'explain-screen' });
    const [first, second] = s.mock.chatRequests;
    expect(first!.systemText).toContain('AVAILABLE SKILLS');
    expect(first!.toolNames).toContain('click');
    expect(second!.systemText).toContain('ACTIVE SKILL (id explain-screen)');
    expect(second!.systemText).toContain('- detail: "brief"');
    expect(second!.toolNames).not.toContain('click');
    expect(second!.lastToolResult).toContain('Skill "explain-screen" is active');
  });

  it('a skill restricted to some apps blocks actions elsewhere (rename-files in a notes app)', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('click', { element: markOf(req, 'New note') })] } : { text: 'I may only act in the file manager.' }),
    });
    await s.session.send('/rename IMG_*.jpg');
    expect(s.of('skill-activated')[0]).toMatchObject({ skillId: 'rename-files' });
    expect(s.mock.chatRequests[0]!.systemText).toContain('- pattern: "IMG_*.jpg"');
    expect(s.mock.chatRequests[0]!.systemText).toContain('You may only act inside these apps: nautilus');
    expect(s.desktop.actions).toEqual([]);
    expect(s.of('blocked')[0]!.reason).toContain('The active skill may only act in');
  });

  it('a skill disabled in the settings is not matched, nor offered', async () => {
    const s = await createStack({ settings: { skills: { disabled: ['explain-screen'] } }, handler: () => ({ text: 'ok' }) });
    await s.session.send('/explain');
    expect(s.of('skill-activated')).toEqual([]);
    expect(s.mock.chatRequests[0]!.systemText).not.toContain('ACTIVE SKILL');
    expect(s.mock.chatRequests[0]!.systemText).not.toContain('- explain-screen:');
    expect(s.mock.chatRequests[0]!.systemText).toContain('- draft-email:');
  });
});
