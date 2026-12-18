import { describe, expect, it } from 'vitest';
import { act, setup, type Harness } from './harness';
import type { ScriptStep } from '../../src/testing/mock-llm';

const noTarget = { name: 'click', input: { ...act } };
const clickAt = (x: number, y = 50): ScriptStep => ({ toolCalls: [{ name: 'click', input: { x, y, ...act } }] });
const done = { toolCalls: [{ name: 'done', input: { summary: 'finished' } }] } satisfies ScriptStep;

/** Every tool result text the model has been given so far. */
function toolResults(h: Harness): string[] {
  const out: string[] = [];
  for (const m of h.session.messages()) {
    if (m.role !== 'tool') continue;
    for (const p of m.content) {
      if (p.type !== 'tool-result') continue;
      const o = p.output as { value?: unknown };
      out.push(typeof o.value === 'string' ? o.value : JSON.stringify(o.value));
    }
  }
  return out;
}
const guardAudit = (h: Harness) => h.platform.history.entries.filter((e) => e.kind === 'loop-guard');

describe('loop guard in the session: repeated failure', () => {
  it('warns the model at 2, stops the task at 4 with a recoverable error, and a new task works', async () => {
    const h = setup({
      steps: [
        { toolCalls: [noTarget] }, { toolCalls: [noTarget] }, { toolCalls: [noTarget] }, { toolCalls: [noTarget] },
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        done,
      ],
    });
    await h.session.send('click nothing');

    expect(h.model.callCount).toBe(4);
    const results = toolResults(h);
    expect(results).toHaveLength(4);
    expect(results[0]).not.toContain('will not work');
    for (const r of results.slice(1, 3)) {
      expect(r).toContain('failed');
      expect(r).toContain('will not work');
      expect(r).toContain('ask_user');
    }
    expect(h.of('error')).toEqual([{ type: 'error', message: expect.stringMatching(/^The model kept repeating a failing action \(.+\); task stopped\.$/), recoverable: true, code: 'loop.failure', params: { what: expect.any(String) } }]);
    expect(h.of('done')).toHaveLength(0);
    expect(h.session.status).toBe('error');
    const audit = guardAudit(h);
    expect(audit.map((e) => e.summary.split(' ')[0])).toEqual(['Warning:', 'Warning:', 'Stopped:']);
    expect(h.platform.history.entries.some((e) => e.kind === 'error' && e.summary.includes('task stopped'))).toBe(true);

    // the guard starts afresh with the next task
    await h.session.send('try something else');
    expect(h.of('done')).toHaveLength(1);
    expect(h.session.status).toBe('idle');
    expect(h.of('error')).toHaveLength(1);
    expect(guardAudit(h)).toHaveLength(3);
  });

  it('thresholds come from the session options', async () => {
    const h = setup({ steps: [], fallback: { toolCalls: [noTarget] }, loopGuard: { failWarnAt: 1, failStopAt: 2 } });
    await h.session.send('go');
    expect(h.model.callCount).toBe(2);
    expect(toolResults(h)[0]).toContain('will not work');
    expect(h.of('error')).toHaveLength(1);
  });

  it('changing the arguments resets the count', async () => {
    const h = setup({
      steps: [
        { toolCalls: [noTarget] },
        { toolCalls: [{ name: 'click', input: { element: 99, ...act } }] },
        { toolCalls: [noTarget] },
        { toolCalls: [{ name: 'click', input: { element: 99, ...act } }] },
        { toolCalls: [noTarget] },
        done,
      ],
    });
    await h.session.send('alternate');
    expect(h.of('error')).toHaveLength(0);
    expect(h.of('done')).toHaveLength(1);
    expect(toolResults(h).some((r) => r.includes('will not work'))).toBe(false);
    expect(guardAudit(h)).toHaveLength(0);
  });

  it('a new user message resets the count', async () => {
    const h = setup({
      steps: [
        { toolCalls: [noTarget] },
        () => { void h.session.send('please try differently'); return { toolCalls: [{ name: 'screenshot', input: {} }] }; },
        { toolCalls: [noTarget] },
        done,
      ],
    });
    await h.session.send('go');
    expect(h.of('done')).toHaveLength(1);
    expect(toolResults(h).some((r) => r.includes('will not work'))).toBe(false);
  });

  it('the rest of the batch is skipped when the guard stops the task', async () => {
    const h = setup({
      steps: [],
      fallback: { toolCalls: [noTarget, noTarget, { name: 'click', input: { x: 10, y: 10, ...act } }] },
      loopGuard: { failStopAt: 2 },
    });
    await h.session.send('go');
    expect(h.of('error')).toHaveLength(1);
    expect(h.platform.desktop.actions).toHaveLength(0);
    expect(toolResults(h).some((r) => r === 'Skipped: the task was stopped.')).toBe(true);
  });
});

describe('loop guard in the session: repeated no-op', () => {
  it('warns at 3 identical successful calls with an unchanged screen, stops at 6', async () => {
    const h = setup({ steps: [clickAt(100), clickAt(100), clickAt(100), clickAt(100), clickAt(100), clickAt(100), done] });
    h.platform.desktop.actionsChangeScreen = false;
    await h.session.send('click it');

    expect(h.model.callCount).toBe(6);
    expect(h.platform.desktop.actions).toHaveLength(6);
    const results = toolResults(h);
    expect(results.slice(0, 2).every((r) => !r.includes('Warning'))).toBe(true);
    for (const r of results.slice(2, 5)) {
      expect(r).toContain('Clicked at (100, 50)');
      expect(r).toContain('screen did not change');
    }
    expect(h.of('error')).toEqual([{ type: 'error', message: expect.stringMatching(/^The model kept repeating an action that had no effect on the screen \(.+\); task stopped\.$/), recoverable: true, code: 'loop.no-effect', params: { what: expect.any(String) } }]);
    expect(guardAudit(h).map((e) => e.summary.split(' ')[0])).toEqual(['Warning:', 'Warning:', 'Warning:', 'Stopped:']);

    await h.session.send('again');
    expect(h.model.callCount).toBe(7);
    expect(h.of('done')).toHaveLength(1);
  });

  it('never triggers while the screen changes after each call', async () => {
    const h = setup({ steps: [...Array.from({ length: 10 }, () => clickAt(100)), done] });
    await h.session.send('click it');
    expect(h.of('error')).toHaveLength(0);
    expect(h.of('done')).toHaveLength(1);
    expect(guardAudit(h)).toHaveLength(0);
  });

  it('never triggers for scroll or press_key, even on a static screen', async () => {
    for (const call of [{ name: 'scroll', input: { direction: 'down', ...act } }, { name: 'press_key', input: { combo: 'Down', ...act } }]) {
      const h = setup({ steps: [...Array.from({ length: 10 }, () => ({ toolCalls: [call] })), done] });
      h.platform.desktop.actionsChangeScreen = false;
      await h.session.send('go');
      expect(h.of('error')).toHaveLength(0);
      expect(h.of('done')).toHaveLength(1);
      expect(guardAudit(h)).toHaveLength(0);
    }
  });

  it('changing the arguments resets the count', async () => {
    const h = setup({ steps: [clickAt(100), clickAt(100), clickAt(101), clickAt(100), clickAt(100), done] });
    h.platform.desktop.actionsChangeScreen = false;
    await h.session.send('go');
    expect(h.of('error')).toHaveLength(0);
    expect(toolResults(h).some((r) => r.includes('Warning'))).toBe(false);
  });
});
