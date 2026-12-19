import { describe, expect, it } from 'vitest';
import { APICallError } from 'ai';
import { act, setup, type Harness } from './harness';
import { promptTexts, type LanguageModelV4CallOptions } from '../../src/testing/mock-llm';
import type { PageText, PageTextOptions } from '../../src/contracts/platform';

/** A sustained movement: 3 watcher events. */
function burst(h: Harness): void {
  for (let i = 0; i < 3; i++) h.platform.desktop.simulateUserActivity('mouse');
}

/** Texts of the latest observation (the last user message) the model received. */
function lastObservation(call: LanguageModelV4CallOptions): string[] {
  const users = call.prompt.filter((m) => m.role === 'user');
  const m = users.at(-1)!;
  return promptTexts({ ...call, prompt: [m] });
}

describe('target window: the focus left the app the agent works in', () => {
  it('focus nowhere (after a takeover): the elements of the target window are still listed, marked not focused; the app tag stays unknown', async () => {
    let second: LanguageModelV4CallOptions | undefined;
    const h = setup({
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        (c) => { second = c; return { toolCalls: [{ name: 'press_key', input: { combo: 'ctrl+s', ...act } }] }; },
        { toolCalls: [{ name: 'done', input: { summary: 'ok' } }] },
      ],
    });
    // the window manager leaves nobody focused right after the agent's click
    const off = h.platform.desktop.onAction(() => { off(); h.platform.desktop.focusedId = null; });
    await h.session.send('write to bob');
    expect(h.of('done')).toHaveLength(1);

    const obs = lastObservation(second!);
    expect(obs.some((t) => t.startsWith('Target window (not currently focused') && t.includes('Write: (no subject)'))).toBe(true);
    const list = obs.find((t) => t.startsWith('Interactive elements of the target window (not currently focused)'));
    expect(list).toContain('button "Send"');
    // no window is claimed to be the active one
    expect(obs.some((t) => t.startsWith('Active window:'))).toBe(false);
    // the backend was asked for the target window
    expect(h.platform.desktop.snapshotRequests.at(-1)!.target).toEqual({ id: h.win.id, title: 'Write: (no subject)' });
    // the key press that followed is not attributed to the target app (it is not certain)
    const calls = h.platform.history.entries.filter((e) => e.kind === 'tool-call');
    expect((calls.at(-1)!.detail as { app?: string }).app).toBeUndefined();
    expect((calls[0]!.detail as { app?: string }).app).toBe('thunderbird');
  });

  it("OpenDive's own panel has the focus: the target window is read instead of the panel", async () => {
    let second: LanguageModelV4CallOptions | undefined;
    const h = setup({
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        (c) => { second = c; return { toolCalls: [{ name: 'done', input: { summary: 'ok' } }] }; },
      ],
    });
    const off = h.platform.desktop.onAction(() => {
      off();
      h.platform.desktop.addWindow({
        app: 'opendive', title: 'OpenDive', bounds: { x: 1500, y: 0, width: 400, height: 600 }, focused: true,
        nodes: [{ id: 'new', role: 'button', name: 'New conversation', bounds: { x: 1600, y: 10, width: 30, height: 30 } }],
      });
    });
    await h.session.send('write to bob');
    const obs = lastObservation(second!);
    const list = obs.find((t) => t.startsWith('Interactive elements of the target window'));
    expect(list).toContain('textbox "Message body"');
    expect(obs.join('\n')).not.toContain('New conversation');
  });

  it('a focused target is listed as usual (no "not focused" wording)', async () => {
    let second: LanguageModelV4CallOptions | undefined;
    const h = setup({
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        (c) => { second = c; return { toolCalls: [{ name: 'done', input: { summary: 'ok' } }] }; },
      ],
    });
    await h.session.send('write to bob');
    const obs = lastObservation(second!);
    expect(obs.some((t) => t.startsWith('Interactive elements ('))).toBe(true);
    expect(obs.join('\n')).not.toContain('not currently focused');
  });

  it('read_page passes the target window and says when it read it without the focus', async () => {
    let seen: PageTextOptions | undefined;
    let third: LanguageModelV4CallOptions | undefined;
    const h = setup({
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'read_page', input: {} }] },
        (c) => { third = c; return { toolCalls: [{ name: 'done', input: { summary: 'ok' } }] }; },
      ],
    });
    h.platform.a11y.pageText = async (o): Promise<PageText> => {
      seen = o;
      return { app: 'thunderbird', title: 'Write: (no subject)', text: 'Hello [#1 link "Next"]', items: 1, truncated: false, nodes: 3, document: true, focused: false };
    };
    h.platform.a11y.activateItem = async () => 'link "Next"';
    await h.session.send('read it');
    expect(seen?.target).toEqual({ id: h.win.id, title: 'Write: (no subject)' });
    const texts = promptTexts(third!);
    expect(texts.some((t) => t.startsWith('Page text (') && t.includes('Read from the target window, which is not currently focused'))).toBe(true);
  });
});

describe('a failure while paused keeps the pause', () => {
  it('a model call that fails during a takeover does not end the task: still paused, retried after Resume', async () => {
    const h = setup({
      takeover: { interactionGraceMs: 0 },
      settings: { safety: { takeoverAutoResume: false } },
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        // the user takes the mouse while the model thinks, and the provider fails
        () => { burst(h); return { error: new APICallError({ message: 'server error', url: 'x', requestBodyValues: {}, statusCode: 500 }) }; },
        { toolCalls: [{ name: 'done', input: { summary: 'Pressed all digits' } }] },
      ],
    });
    const running = h.session.send('press the digits');
    await h.waitFor('status', (e) => e.status === 'paused');
    // let the failed call come back
    for (let i = 0; i < 20 && h.model.callCount < 2; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 50));
    expect(h.model.callCount).toBe(2);
    expect(h.session.status).toBe('paused');
    expect(h.of('error')).toHaveLength(0);
    expect(h.platform.history.entries.some((e) => e.kind === 'notice' && e.summary.includes('retried on resume'))).toBe(true);
    h.session.resume();
    await running;
    expect(h.of('done').map((d) => d.summary)).toEqual(['Pressed all digits']);
    expect(h.of('error')).toHaveLength(0);
    expect(h.model.callCount).toBe(3);
  });

  it('the same failure without a pause still ends the task with an error', async () => {
    const h = setup({ steps: [{ error: new APICallError({ message: 'server error', url: 'x', requestBodyValues: {}, statusCode: 500 }) }] });
    await h.session.send('hi');
    expect(h.of('error')).toHaveLength(1);
    expect(h.session.status).toBe('error');
  });
});
