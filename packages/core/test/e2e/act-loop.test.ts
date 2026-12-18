/// <reference types="node" />
/**
 * End-to-end: real router → real AI SDK → HTTP → mock LLM server, real agent session on the fake
 * desktop. Scenarios 1–6: the act loop, streaming, confirmation, blocked apps, takeover, stop.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act, center, closeAll, createStack, markOf, NOTE_NODES, sleepMs, WIN, API_KEY } from './stack';

afterEach(closeAll);

const NEW_NOTE = NOTE_NODES[0]!.bounds;
const SEND = NOTE_NODES[2]!.bounds;

describe('e2e 1: act mode happy path', () => {
  it('clicks a button by mark number, types text, then finishes', async () => {
    const s = await createStack({
      handler: (req) => {
        if (req.toolResultCount === 0) return { text: 'Opening a new note.', toolCalls: [act('click', { element: markOf(req, 'New note') })] };
        if (req.toolResultCount === 1) return { toolCalls: [act('type_text', { text: 'Buy milk' })] };
        return { toolCalls: [act('done', { summary: 'The note says “Buy milk”.' })] };
      },
    });
    await s.session.send('Create a note that says Buy milk');

    // The fake desktop saw a click at the centre of the node's bounds (screen coordinates) and the typing.
    const rec = s.desktop.actions;
    expect(rec.map((a) => a.action)).toEqual([{ type: 'click', at: center(NEW_NOTE) }, { type: 'type', text: 'Buy milk' }]);
    expect(rec[0]).toMatchObject({ nodeId: 'new-note', windowId: s.win.id, speed: 'balanced' });
    expect(s.desktop.node('note')?.value).toBe('Buy milk');
    // the ghost cursor went to the same point before the click and was hidden afterwards
    const cursor = s.desktop.overlayCalls.filter((c) => c.method === 'setCursor');
    expect(cursor[0]).toMatchObject({ point: center(NEW_NOTE), opts: { clicking: true } });
    expect(cursor.at(-1)).toMatchObject({ point: null });

    // Events
    expect(s.of('tool-call').map((e) => e.call.summary)).toEqual(['Click “New note” button', 'Type “Buy milk”', 'Done']);
    expect(s.of('tool-result').map((e) => e.ok)).toEqual([true, true, true]);
    expect(s.of('done')[0]).toMatchObject({ summary: 'The note says “Buy milk”.', steps: 3 });
    // the final summary is also delivered as the closing assistant message
    expect(s.of('assistant-message').map((e) => e.text)).toEqual(['Opening a new note.', 'The note says “Buy milk”.']);
    expect(s.of('error')).toEqual([]);
    expect(s.of('frame').map((f) => f.reason)).toEqual(['initial', 'after-action', 'after-action']);
    expect(s.of('frame')[0]).toMatchObject({ width: WIN.width, height: WIN.height });
    expect(s.session.status).toBe('idle');
    expect(s.types().indexOf('user-message')).toBeLessThan(s.types().indexOf('tool-call'));

    // What the server received
    expect(s.mock.chatRequests).toHaveLength(3);
    for (const r of s.mock.chatRequests) {
      expect(r.model).toBe('agent-model');
      expect(r.stream).toBe(true);
      expect(r.toolNames).toEqual(expect.arrayContaining(['click', 'type_text', 'press_key', 'screenshot', 'annotate', 'done']));
      expect(r.systemText).toContain('MODE: ACT');
    }
    expect(s.mock.chatRequests[0]!.images.length).toBeGreaterThanOrEqual(1);
    expect(s.mock.chatRequests[0]!.images[0]!.mediaType).toBe('image/png');
    expect(s.mock.chatRequests[0]!.lastUserText).toContain('[1] button "New note"');
    expect(s.mock.chatRequests[1]!.lastToolResult).toContain('Clicked element 1');
    expect(s.mock.chatRequests[2]!.lastToolResult).toContain('Typed 8 characters');
    // the click tool really is described with a JSON schema (element number, intent, sensitive…)
    const click = s.mock.chatRequests[0]!.tools.find((t) => (t as { function?: { name?: string } }).function?.name === 'click') as { function: { parameters: { properties: Record<string, unknown>; required: string[] } } };
    expect(Object.keys(click.function.parameters.properties)).toEqual(expect.arrayContaining(['element', 'x', 'y', 'intent', 'sensitive']));
    expect(click.function.parameters.required).toEqual(expect.arrayContaining(['intent', 'sensitive']));
    // The API key stored in the platform secrets travelled as the bearer token, on every call.
    expect(s.mock.requests.length).toBeGreaterThan(0);
    for (const r of s.mock.requests) {
      expect(r.authorized).toBe(true);
      expect(r.headers.authorization).toBe(`Bearer ${API_KEY}`);
    }
  });

  it('converts pixel coordinates of the screenshot to screen coordinates (downscaled capture)', async () => {
    const s = await createStack({
      settings: { capture: { maxWidth: 640 } },
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('click', { x: 100, y: 50 })] } : { toolCalls: [act('done', { summary: 'ok' })] }),
    });
    await s.session.send('click near the top left');
    // image (100,50) at scale 2 → window offset (200,100) + (200,100)
    expect(s.desktop.actions.map((a) => a.action)).toEqual([{ type: 'click', at: { x: 400, y: 200 } }]);
    expect(s.of('frame')[0]).toMatchObject({ width: 640, height: 400 });
    expect(s.mock.chatRequests[0]!.lastUserText).toContain('Screenshot: 640x400 px');
  });

  it('feeds a failing tool call back to the model instead of crashing', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('click', { element: 99 })] } : { text: 'That element does not exist.' }),
    });
    await s.session.send('click element 99');
    expect(s.desktop.actions).toEqual([]);
    expect(s.mock.chatRequests[1]!.lastToolResult).toContain('Element 99 is not in the latest element list');
    expect(s.of('tool-result')[0]).toMatchObject({ ok: false });
    expect(s.of('error')).toEqual([]);
    expect(s.session.status).toBe('idle');
  });
});

describe('e2e 2: streaming', () => {
  it('assistant text reaches the UI as assistant-delta events before the final message', async () => {
    const text = 'I can see a notes application with a New note button, a text area and a Send button.';
    const s = await createStack({ handler: () => ({ text, chunkDelayMs: 2 }) });
    await s.session.send('what is on my screen?');
    const deltas = s.of('assistant-delta');
    expect(deltas.length).toBeGreaterThan(3);
    expect(new Set(deltas.map((d) => d.id)).size).toBe(1);
    expect(deltas.map((d) => d.delta).join('')).toBe(text);
    const msg = s.of('assistant-message')[0]!;
    expect(msg).toMatchObject({ id: deltas[0]!.id, text });
    // every delta precedes the final message, which comes after the user message
    const idx = (pred: (e: (typeof s.events)[number]) => boolean) => s.events.findIndex(pred);
    const lastDelta = s.events.map((e) => e.type).lastIndexOf('assistant-delta');
    expect(lastDelta).toBeLessThan(idx((e) => e.type === 'assistant-message'));
    expect(idx((e) => e.type === 'user-message')).toBeLessThan(idx((e) => e.type === 'assistant-delta'));
    expect(s.mock.chatRequests[0]!.stream).toBe(true);
    expect(s.session.status).toBe('idle');
  });
});

describe('e2e 3: sensitive actions need confirmation', () => {
  const clickSend = (req: Parameters<NonNullable<Parameters<typeof createStack>[0]>['handler'] & object>[0]) => ({ toolCalls: [act('click', { element: markOf(req, 'Send') })] });

  it('asks first, then executes once approved', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? clickSend(req) : { toolCalls: [act('done', { summary: 'Sent.' })] }),
    });
    let actionsAtRequest = -1;
    s.session.on((e) => {
      if (e.type === 'confirmation-request') {
        actionsAtRequest = s.desktop.actions.length;
        s.session.confirm(e.id, true);
      }
    });
    await s.session.send('send my note');
    const req = s.of('confirmation-request')[0]!;
    expect(req.call).toMatchObject({ name: 'click', summary: 'Click “Send” button', sensitive: { kind: 'send-message' } });
    expect(actionsAtRequest).toBe(0); // nothing injected before the user answered
    expect(s.of('confirmation-resolved')[0]).toMatchObject({ id: req.id, approved: true });
    expect(s.desktop.actions.map((a) => a.action)).toEqual([{ type: 'click', at: center(SEND) }]);
    expect(s.of('status').map((e) => e.status)).toEqual(expect.arrayContaining(['awaiting-confirmation', 'acting']));
    expect(s.mock.chatRequests[1]!.lastToolResult).toContain('Clicked element 3');
    expect(s.platform.history.entries.filter((e) => e.kind === 'confirmation').map((e) => e.summary)).toEqual([
      'Confirmation requested: Click “Send” button',
      'Approved: Click “Send” button',
    ]);
  });

  it('tells the model when the user denies, and injects nothing', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? clickSend(req) : { text: 'Understood, I did not send it.' }),
    });
    s.session.on((e) => {
      if (e.type === 'confirmation-request') setTimeout(() => s.session.confirm(e.id, false), 5);
    });
    await s.session.send('send my note');
    expect(s.desktop.actions).toEqual([]);
    expect(s.desktop.overlayCalls.filter((c) => c.method === 'setCursor' && c.point !== null)).toEqual([]);
    expect(s.of('confirmation-resolved')[0]).toMatchObject({ approved: false });
    expect(s.of('tool-result')[0]).toMatchObject({ ok: false, summary: 'Denied: Click “Send” button' });
    expect(s.mock.chatRequests[1]!.lastToolResult).toContain('The user denied this action');
    expect(s.of('assistant-message').at(-1)!.text).toBe('Understood, I did not send it.');
    expect(s.session.status).toBe('idle');
  });

  it('a model-declared sensitive kind is enough, even on an innocent target', async () => {
    const s = await createStack({
      handler: (req) =>
        req.toolResultCount === 0
          ? { toolCalls: [act('type_text', { text: 'Pay the invoice', element: markOf(req, 'Note') }, 'payment')] }
          : { toolCalls: [act('done', { summary: 'ok' })] },
    });
    s.session.on((e) => { if (e.type === 'confirmation-request') s.session.confirm(e.id, false); });
    await s.session.send('type it');
    expect(s.of('confirmation-request')[0]!.call.sensitive?.kind).toBe('payment');
    expect(s.desktop.actions).toEqual([]);
  });
});

describe('e2e 4: blocked apps', () => {
  it.each(['keepassxc', 'bitwarden', '1password'])('refuses to act in %s (default block list)', async (app) => {
    const s = await createStack({
      app,
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('click', { element: markOf(req, 'New note') })] } : { text: 'I am not allowed to act there.' }),
    });
    await s.session.send('copy my password');
    expect(s.desktop.actions).toEqual([]);
    expect(s.desktop.overlayCalls.filter((c) => c.method === 'setCursor' && c.point !== null)).toEqual([]);
    expect(s.of('blocked')).toHaveLength(1);
    expect(s.of('blocked')[0]!.reason).toContain('block list');
    expect(s.of('tool-result')[0]).toMatchObject({ ok: false });
    expect(s.of('confirmation-request')).toEqual([]);
    expect(s.mock.chatRequests[1]!.lastToolResult).toMatch(/^Blocked: .*block list/);
    expect(s.platform.history.entries.some((e) => e.kind === 'blocked')).toBe(true);
    expect(s.session.status).toBe('idle');
  });

  it('typing is blocked too, and other apps are unaffected', async () => {
    const s = await createStack({
      app: 'keepassxc',
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('type_text', { text: 'hello' })] } : { text: 'blocked' }),
    });
    await s.session.send('type hello');
    expect(s.desktop.actions).toEqual([]);
    expect(s.of('blocked')).toHaveLength(1);

    const ok = await createStack({
      app: 'gedit',
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('type_text', { text: 'hello' })] } : { toolCalls: [act('done', { summary: 'ok' })] }),
    });
    await ok.session.send('type hello');
    expect(ok.of('blocked')).toEqual([]);
    expect(ok.desktop.actions.map((a) => a.action)).toEqual([{ type: 'type', text: 'hello' }]);
  });
});

describe('e2e 5: user takeover', () => {
  it('pauses on human activity, and resume() re-observes before the loop continues', async () => {
    const s = await createStack({
      // manual resume here (the automatic one is covered by takeover.test.ts)
      settings: { safety: { takeoverAutoResume: false } },
      handler: (req) =>
        req.toolResultCount === 0
          ? { toolCalls: [act('click', { element: markOf(req, 'New note') }), act('type_text', { text: 'never typed' })] }
          : { toolCalls: [act('done', { summary: 'finished after resume' })] },
    });
    // a sustained movement (3 watcher events); a single one is incidental (takeover.test.ts)
    const off = s.desktop.onAction(() => { off(); for (let i = 0; i < 3; i++) s.desktop.simulateUserActivity('mouse'); });
    const running = s.session.send('write a note');
    await s.waitFor('status', (e) => e.status === 'paused');
    expect(s.of('takeover')).toEqual([{ type: 'takeover', by: 'mouse' }]);
    await sleepMs(40);
    expect(s.session.status).toBe('paused');
    expect(s.mock.chatRequests).toHaveLength(1); // the model is not called while paused
    expect(s.desktop.actions).toHaveLength(1);
    const framesBefore = s.of('frame').length;

    s.session.resume();
    await running;

    expect(s.desktop.actions).toHaveLength(1); // the second call of the batch never ran
    expect(s.of('frame').length).toBe(framesBefore + 1);
    expect(s.of('frame').at(-1)!.reason).toBe('requested');
    const second = s.mock.chatRequests[1]!;
    expect(second.lastToolResult).toContain('Skipped: the agent was paused');
    expect(second.images.length).toBeGreaterThanOrEqual(1);
    expect(second.messages.at(-1)).toMatchObject({ role: 'user' }); // the fresh observation comes last
    expect(second.lastUserText).toContain('Observation (requested)');
    expect(s.of('done')[0]!.summary).toBe('finished after resume');
    expect(s.of('status').map((e) => e.status)).toEqual(expect.arrayContaining(['paused', 'thinking', 'idle']));
    expect(s.platform.history.entries.some((e) => e.kind === 'takeover')).toBe(true);
  });

  it('keyboard activity counts too, and pauseOnUserInput=false ignores it', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('press_key', { combo: 'Tab' })] } : { toolCalls: [act('done', { summary: 'ok' })] }),
    });
    const off = s.desktop.onAction(() => { off(); s.desktop.simulateUserActivity('keyboard'); s.desktop.simulateUserActivity('keyboard'); });
    const running = s.session.send('press tab');
    await s.waitFor('takeover');
    expect(s.of('takeover')[0]!.by).toBe('keyboard');
    s.session.resume();
    await running;
    expect(s.of('done')).toHaveLength(1);

    const calm = await createStack({
      settings: { safety: { pauseOnUserInput: false } },
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('press_key', { combo: 'Tab' })] } : { toolCalls: [act('done', { summary: 'ok' })] }),
    });
    const off2 = calm.desktop.onAction(() => { off2(); calm.desktop.simulateUserActivity('mouse'); });
    await calm.session.send('press tab');
    expect(calm.of('takeover')).toEqual([]);
    expect(calm.of('done')).toHaveLength(1);
  });
});

describe('e2e 6: stop()', () => {
  it('ends promptly while the server is still streaming, and sends nothing more', async () => {
    const s = await createStack({
      handler: (req) => (req.index === 1 ? { text: 'word '.repeat(150), chunkDelayMs: 25 } : { text: 'back again' }),
    });
    const running = s.session.send('tell me a very long story');
    await s.waitFor('assistant-delta');
    const t0 = performance.now();
    await s.session.stop('user pressed Esc');
    await running;
    const took = performance.now() - t0;
    expect(took).toBeLessThan(500); // the full stream would take ~4 s
    expect(s.session.status).toBe('idle');
    expect(s.of('status').at(-1)).toMatchObject({ status: 'idle', detail: 'stopped' });
    expect(s.of('error')).toEqual([]);
    expect(s.of('assistant-message')).toEqual([]); // the interrupted message is not delivered
    const deltasAtStop = s.of('assistant-delta').length;
    await sleepMs(150);
    expect(s.mock.chatRequests).toHaveLength(1);
    expect(s.of('assistant-delta')).toHaveLength(deltasAtStop);
    expect(s.desktop.actions).toEqual([]);
    expect(s.platform.history.entries.some((e) => e.kind === 'stop')).toBe(true);
    expect(s.platform.history.sessionsById.get(s.session.id)?.endedAt).toBeDefined();

    // the session is reusable afterwards and the dangling turn did not poison the conversation
    await s.session.send('hello again');
    expect(s.mock.chatRequests).toHaveLength(2);
    expect(s.of('assistant-message').at(-1)!.text).toBe('back again');
  });

  it('abandons a request the server has not started answering', async () => {
    const s = await createStack({ handler: () => ({ text: 'too late', delayMs: 1500 }) });
    const running = s.session.send('anything');
    await s.waitFor('status', (e) => e.status === 'thinking');
    await sleepMs(50); // the request is in flight
    const t0 = performance.now();
    await s.session.stop();
    await running;
    expect(performance.now() - t0).toBeLessThan(500);
    expect(s.of('error')).toEqual([]);
    expect(s.of('assistant-message')).toEqual([]);
    expect(s.session.status).toBe('idle');
  });

  it('stop() while an action is in flight does not wait for it and skips the rest of the batch', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('click', { element: markOf(req, 'New note') }), act('type_text', { text: 'x' })] } : { text: 'unreachable' }),
    });
    const release = s.desktop.holdInput();
    const started = s.desktop.nextAction();
    const running = s.session.send('click');
    await started;
    await s.session.stop();
    await running;
    expect(s.session.status).toBe('idle');
    release();
    await sleepMs(10);
    expect(s.desktop.actions.map((a) => a.action.type)).toEqual(['click']);
    expect(s.mock.chatRequests).toHaveLength(1);
  });
});
