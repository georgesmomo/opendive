import { describe, expect, it } from 'vitest';
import { LoopGuard, normaliseArgs, resolveThresholds, stopText, warningText } from '../../src/agent/loop-guard';

const click = { x: 10, y: 20, intent: 'open it', sensitive: 'none' };

describe('loop guard: normaliseArgs', () => {
  it('ignores key order, descriptive fields, nulls and surrounding whitespace', () => {
    expect(normaliseArgs({ x: 1, y: 2, intent: 'a' })).toBe(normaliseArgs({ y: 2, x: 1, intent: 'b', sensitive: 'none', extra: undefined }));
    expect(normaliseArgs({ text: ' hi ' })).toBe(normaliseArgs({ text: 'hi' }));
    expect(normaliseArgs({ x: 1 })).not.toBe(normaliseArgs({ x: 2 }));
    expect(normaliseArgs(undefined)).toBe('');
  });
});

describe('loop guard: thresholds', () => {
  it('defaults to 2 / 4 and 3 / 6, and derives the no-op stop from the warn level', () => {
    expect(resolveThresholds()).toEqual({ failWarnAt: 2, failStopAt: 4, noopWarnAt: 3, noopStopAt: 6 });
    expect(resolveThresholds({ noopWarnAt: 5 })).toMatchObject({ noopWarnAt: 5, noopStopAt: 10 });
  });
});

describe('loop guard: repeated failure', () => {
  it('warns at 2 identical failures and stops at 4', () => {
    const g = new LoopGuard();
    const fail = () => g.record({ tool: 'click', input: click, ok: false });
    expect(fail()).toEqual({ level: 'ok' });
    expect(fail()).toEqual({ level: 'warn', kind: 'failure', count: 2 });
    expect(fail()).toEqual({ level: 'warn', kind: 'failure', count: 3 });
    expect(fail()).toEqual({ level: 'stop', kind: 'failure', count: 4 });
  });

  it('is reset by different arguments, a different tool or a success', () => {
    const g = new LoopGuard();
    expect(g.record({ tool: 'click', input: click, ok: false }).level).toBe('ok');
    expect(g.record({ tool: 'click', input: { ...click, x: 11 }, ok: false }).level).toBe('ok');
    expect(g.record({ tool: 'click', input: click, ok: false }).level).toBe('ok');
    expect(g.record({ tool: 'type_text', input: { text: 'a' }, ok: false }).level).toBe('ok');
    expect(g.record({ tool: 'click', input: click, ok: false }).level).toBe('ok');
    expect(g.record({ tool: 'click', input: click, ok: true }).level).toBe('ok');
    expect(g.record({ tool: 'click', input: click, ok: false }).level).toBe('ok');
  });

  it('treats arguments that differ only by intent as the same call', () => {
    const g = new LoopGuard();
    g.record({ tool: 'click', input: { x: 1, y: 2, intent: 'first' }, ok: false });
    expect(g.record({ tool: 'click', input: { y: 2, x: 1, intent: 'second' }, ok: false }).level).toBe('warn');
  });

  it('looking again does not break the streak', () => {
    const g = new LoopGuard();
    g.record({ tool: 'click', input: click, ok: false });
    expect(g.record({ tool: 'screenshot', input: {}, ok: true }).level).toBe('ok');
    expect(g.record({ tool: 'click', input: click, ok: false }).level).toBe('warn');
  });

  it('applies to observing tools too, and to custom thresholds', () => {
    const g = new LoopGuard({ failWarnAt: 1, failStopAt: 2 });
    expect(g.record({ tool: 'read_clipboard', input: {}, ok: false }).level).toBe('warn');
    expect(g.record({ tool: 'read_clipboard', input: {}, ok: false }).level).toBe('stop');
  });

  it('reset() forgets everything', () => {
    const g = new LoopGuard();
    g.record({ tool: 'click', input: click, ok: false });
    g.reset();
    expect(g.record({ tool: 'click', input: click, ok: false }).level).toBe('ok');
  });
});

describe('loop guard: repeated no-op', () => {
  /** One call whose verification capture showed `changed`. */
  const step = (g: LoopGuard, changed: boolean, tool = 'click', input: unknown = click) => {
    const v = g.record({ tool, input, ok: true });
    g.observed(changed);
    return v;
  };

  it('warns at 3 identical successes without screen change and stops at 6', () => {
    const g = new LoopGuard();
    expect(step(g, false).level).toBe('ok');
    expect(step(g, false).level).toBe('ok');
    expect(step(g, false)).toEqual({ level: 'warn', kind: 'no-op', count: 3 });
    expect(step(g, false)).toEqual({ level: 'warn', kind: 'no-op', count: 4 });
    expect(step(g, false)).toEqual({ level: 'warn', kind: 'no-op', count: 5 });
    expect(step(g, false)).toEqual({ level: 'stop', kind: 'no-op', count: 6 });
  });

  it('a call after which the screen changed breaks the streak', () => {
    const g = new LoopGuard();
    step(g, false);
    step(g, true);
    expect(step(g, false).level).toBe('ok');
    expect(step(g, false).level).toBe('ok');
    expect(step(g, false).level).toBe('warn');
  });

  it('never triggers for a screen that keeps changing', () => {
    const g = new LoopGuard();
    for (let i = 0; i < 12; i++) expect(step(g, true).level).toBe('ok');
  });

  it('calls without evidence yet do not count', () => {
    const g = new LoopGuard();
    for (let i = 0; i < 8; i++) expect(g.record({ tool: 'click', input: click, ok: true }).level).toBe('ok');
  });

  it('scroll, press_key, wait and screenshot may repeat freely', () => {
    for (const [tool, input] of [['scroll', { direction: 'down' }], ['press_key', { combo: 'Down' }], ['wait', { seconds: 1 }], ['screenshot', {}]] as const) {
      const g = new LoopGuard();
      for (let i = 0; i < 12; i++) expect(step(g, false, tool, input).level).toBe('ok');
    }
  });

  it('observing tools are not acting calls', () => {
    const g = new LoopGuard();
    for (let i = 0; i < 12; i++) expect(step(g, false, 'read_clipboard', {}).level).toBe('ok');
  });

  it('changing the arguments resets the count', () => {
    const g = new LoopGuard();
    step(g, false);
    step(g, false);
    expect(step(g, false, 'click', { ...click, x: 99 }).level).toBe('ok');
    expect(step(g, false).level).toBe('ok');
    expect(step(g, false).level).toBe('ok');
    expect(step(g, false).level).toBe('warn');
  });

  it('a different acting call in between breaks the streak, a screenshot does not', () => {
    const g = new LoopGuard();
    step(g, false);
    step(g, false, 'screenshot', {});
    step(g, false);
    expect(step(g, false).level).toBe('warn');
    const h = new LoopGuard();
    step(h, false);
    step(h, false);
    step(h, false, 'type_text', { text: 'a' });
    expect(step(h, false).level).toBe('ok');
  });

  it('a failure in the run breaks it', () => {
    const g = new LoopGuard();
    step(g, false);
    step(g, false);
    g.record({ tool: 'click', input: click, ok: false });
    g.observed(false);
    expect(step(g, false).level).toBe('ok');
  });
});

describe('loop guard: messages', () => {
  it('warnings tell the model what to do instead; stops are readable', () => {
    const w = warningText({ level: 'warn', kind: 'failure', count: 2 });
    expect(w).toContain('will not work');
    for (const hint of ['arguments', 'screenshot', 'another tool', 'ask_user', 'done']) expect(w).toContain(hint);
    expect(warningText({ level: 'warn', kind: 'no-op', count: 3 })).toContain('screen did not change');
    expect(stopText('failure', 'Click (1, 2)')).toBe('The model kept repeating a failing action (Click (1, 2)); task stopped.');
    expect(stopText('no-op', 'Click (1, 2)')).toContain('task stopped');
  });
});
