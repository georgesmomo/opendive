import { describe, expect, it } from 'vitest';
import { decideTakeover, settleDelay, SETTLE_QUIET_MS, type TakeoverContext } from '../../src/agent/takeover';
import { act, setup, type Harness } from './harness';

/** A sustained movement: 3 watcher events (it reports at most one per 200 ms ≈ half a second of moving). */
function burst(h: Harness, kind: 'mouse' | 'keyboard' = 'mouse', n = 3): void {
  for (let i = 0; i < n; i++) h.platform.desktop.simulateUserActivity(kind);
}

describe('takeover rules (robust, not timing-dependent)', () => {
  it('a single incidental event during an action is not a takeover; a sustained movement is', () => {
    const b: TakeoverContext = { taskRunning: true, enabled: true, mode: 'act', status: 'acting', paused: false, now: 10_000, graceUntil: 0, lastActionEndedAt: 0, driving: 'pointer' };
    expect(decideTakeover({ ...b, recentEvents: 1 })).toEqual({ takeover: false, reason: 'incidental' });
    expect(decideTakeover({ ...b, recentEvents: 2 })).toEqual({ takeover: false, reason: 'incidental' });
    expect(decideTakeover({ ...b, recentEvents: 3 })).toEqual({ takeover: true });
    expect(decideTakeover({ ...b, activity: 'keyboard', recentEvents: 2 })).toEqual({ takeover: true });
  });

  it('settle: wait before acting while the user\'s hand is moving, not when it is still or on another device', () => {
    expect(settleDelay('pointer', [], 10_000)).toBe(0);
    expect(settleDelay('pointer', [{ kind: 'mouse', at: 9_000 }], 10_000)).toBe(0); // idle for a second
    expect(settleDelay('pointer', [{ kind: 'mouse', at: 9_900 }], 10_000)).toBe(SETTLE_QUIET_MS - 100);
    expect(settleDelay('keyboard', [{ kind: 'mouse', at: 9_900 }], 10_000)).toBe(0); // typing is not disturbed by the mouse
    expect(settleDelay('keyboard', [{ kind: 'keyboard', at: 9_900 }], 10_000)).toBeGreaterThan(0);
  });

  it('a movement already under way when the action starts: the agent waits for it, then acts, no pause', async () => {
    const h = setup({
      takeover: { interactionGraceMs: 0 },
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'done' } }] },
      ],
    });
    // the user keeps moving the mouse while the model thinks (right after Send)
    let moving = true;
    const mover = (async () => { while (moving) { h.platform.desktop.simulateUserActivity('mouse'); await new Promise((r) => setTimeout(r, 100)); } })();
    setTimeout(() => { moving = false; }, 900);
    const t0 = Date.now();
    await h.session.send('do it');
    await mover;
    expect(h.of('takeover')).toHaveLength(0);
    expect(h.of('done')).toHaveLength(1);
    expect(h.platform.desktop.actions).toHaveLength(1);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(800); // it waited for the hand to be still
  });

  it('a press on the panel holds the next input action for a moment (the keyboard stays on the panel)', async () => {
    const h = setup({
      takeover: { interactionGraceMs: 0 },
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'done' } }] },
      ],
    });
    const perform = h.platform.input.perform.bind(h.platform.input);
    let performedAt = 0;
    h.platform.input.perform = async (a, o) => { performedAt = Date.now(); return perform(a, o); };
    const t0 = Date.now();
    const sent = h.session.send('do it');
    h.session.userAtPanel?.(); // the user presses the panel while the model thinks
    await sent;
    expect(h.of('done')).toHaveLength(1);
    expect(performedAt - t0).toBeGreaterThanOrEqual(1400);
    // no task: nothing to hold
    h.session.userAtPanel?.();
  });

  it('a collision reported by the native side is retried once after the pointer is idle, without pausing', async () => {
    const h = setup({
      takeover: { interactionGraceMs: 0 },
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'done' } }] },
      ],
    });
    const perform = h.platform.input.perform.bind(h.platform.input);
    let first = true;
    h.platform.input.perform = async (a, o) => {
      if (first) { first = false; h.platform.desktop.simulateUserActivity('mouse'); throw new Error('input: user took over'); }
      return perform(a, o);
    };
    await h.session.send('do it');
    expect(h.of('takeover')).toHaveLength(0);
    expect(h.of('tool-result').filter((r) => r.ok && r.summary.startsWith('Click'))).toHaveLength(1);
    expect(h.platform.desktop.actions).toHaveLength(1);
    expect(h.of('done')).toHaveLength(1);
  });

  it('a sustained takeover pauses at once, shows a countdown and resumes by itself once the user is idle', async () => {
    const h = setup({
      takeover: { interactionGraceMs: 0, autoResumeIdleMs: 400 },
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'done' } }] },
      ],
    });
    const off = h.platform.desktop.onAction(() => { off(); burst(h); });
    const running = h.session.send('do it');
    await h.waitFor('status', (e) => e.status === 'paused');
    const cd = await h.waitFor('takeover-countdown');
    expect(cd.resumeAt).toBeGreaterThan(0);
    // still moving: the resume is pushed back
    h.platform.desktop.simulateUserActivity('mouse');
    expect(h.of('takeover-countdown').length).toBeGreaterThanOrEqual(2);
    await running; // resumed by itself, no click on Resume
    expect(h.of('done')).toHaveLength(1);
    expect(h.platform.history.entries.some((e) => e.kind === 'takeover' && e.summary.startsWith('Resumed automatically'))).toBe(true);
  });

  it('"stay paused" cancels the automatic resume; the setting can turn it off', async () => {
    const h = setup({
      takeover: { interactionGraceMs: 0, autoResumeIdleMs: 200 },
      settings: { safety: { takeoverAutoResume: true } },
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'done' } }] },
      ],
    });
    const off = h.platform.desktop.onAction(() => { off(); burst(h); });
    const running = h.session.send('do it');
    await h.waitFor('takeover-countdown');
    h.session.stayPaused!();
    await new Promise((r) => setTimeout(r, 500));
    expect(h.session.status).toBe('paused');
    expect(h.of('takeover-countdown').at(-1)!.resumeAt).toBeNull();
    h.session.resume();
    await running;
    expect(h.of('done')).toHaveLength(1);

    const h2 = setup({
      takeover: { interactionGraceMs: 0, autoResumeIdleMs: 100 },
      settings: { safety: { takeoverAutoResume: false } },
      steps: [{ toolCalls: [{ name: 'click', input: { element: 1, ...act } }] }, { toolCalls: [{ name: 'done', input: { summary: 'done' } }] }],
    });
    const off2 = h2.platform.desktop.onAction(() => { off2(); burst(h2); });
    const r2 = h2.session.send('do it');
    await h2.waitFor('status', (e) => e.status === 'paused');
    await new Promise((r) => setTimeout(r, 400));
    expect(h2.session.status).toBe('paused');
    expect(h2.of('takeover-countdown')).toHaveLength(0);
    await h2.session.stop();
    await r2;
  });
});

const base: TakeoverContext = {
  taskRunning: true, enabled: true, mode: 'act', status: 'acting', paused: false,
  now: 10_000, graceUntil: 0, lastActionEndedAt: 0, driving: 'pointer',
};

describe('decideTakeover', () => {
  it('counts activity while the agent drives the input', () => {
    expect(decideTakeover(base)).toEqual({ takeover: true });
  });

  it('counts activity in the short tail after an action (the pointer poller sees it late)', () => {
    const thinking = { ...base, status: 'thinking' as const, driving: 'none' as const, lastActionUse: 'pointer' as const };
    expect(decideTakeover({ ...thinking, lastActionEndedAt: 9_000 })).toEqual({ takeover: true });
    expect(decideTakeover({ ...thinking, lastActionEndedAt: 8_000 })).toEqual({ takeover: false, reason: 'agent-not-in-control' });
  });

  it('ignores activity while the model thinks before any action (the user just sent the request)', () => {
    expect(decideTakeover({ ...base, status: 'thinking', driving: 'none' })).toEqual({ takeover: false, reason: 'agent-not-in-control' });
  });

  it('ignores activity while the agent opens an app (status acting, no pointer involved)', () => {
    expect(decideTakeover({ ...base, driving: 'none' })).toEqual({ takeover: false, reason: 'agent-not-in-control' });
  });

  it('a mouse move while the agent only types is not a conflict; a key press is', () => {
    expect(decideTakeover({ ...base, driving: 'keyboard', activity: 'mouse' })).toEqual({ takeover: false, reason: 'other-device' });
    expect(decideTakeover({ ...base, driving: 'keyboard', activity: 'keyboard' })).toEqual({ takeover: true });
    expect(decideTakeover({ ...base, driving: 'pointer', activity: 'keyboard' })).toEqual({ takeover: true });
    expect(decideTakeover({ ...base, driving: 'none', lastActionEndedAt: 9_500, lastActionUse: 'keyboard', activity: 'mouse' })).toEqual({ takeover: false, reason: 'other-device' });
  });

  it('ignores activity in the grace period after the user interacted with the panel', () => {
    expect(decideTakeover({ ...base, graceUntil: 10_500 })).toEqual({ takeover: false, reason: 'grace' });
  });

  it('ignores activity when waiting, paused, disabled, not acting or without a task', () => {
    expect(decideTakeover({ ...base, status: 'awaiting-user' }).takeover).toBe(false);
    expect(decideTakeover({ ...base, status: 'awaiting-confirmation' }).takeover).toBe(false);
    expect(decideTakeover({ ...base, paused: true }).takeover).toBe(false);
    expect(decideTakeover({ ...base, enabled: false })).toEqual({ takeover: false, reason: 'disabled' });
    expect(decideTakeover({ ...base, mode: 'ask' })).toEqual({ takeover: false, reason: 'not-acting-mode' });
    expect(decideTakeover({ ...base, taskRunning: false })).toEqual({ takeover: false, reason: 'no-task' });
  });
});

describe('agent session: takeover only while the agent controls the input', () => {
  it('moving the mouse right after sending does not pause the task (the user report)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const h = setup({
      takeover: { interactionGraceMs: 2000 },
      steps: [
        async () => { await gate; return { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] }; },
        { toolCalls: [{ name: 'done', input: { summary: 'ok' } }] },
      ],
    });
    const running = h.session.send('do it');
    await h.waitFor('status', (e) => e.status === 'thinking');
    // the user clicked Send, then moves the mouse while the model thinks
    h.platform.desktop.simulateUserActivity('mouse');
    h.platform.desktop.simulateUserActivity('mouse');
    release();
    await running;
    expect(h.of('takeover')).toEqual([]);
    expect(h.platform.desktop.actions).toHaveLength(1);
    expect(h.of('done')).toHaveLength(1);
  });

  it('moving the mouse while the agent opens an app is not a takeover (seen in the real app)', async () => {
    const h = setup({
      steps: [
        { toolCalls: [{ name: 'open_app', input: { name: 'Text Editor', ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'ok' } }] },
      ],
    });
    const launch = h.platform.apps.launch.bind(h.platform.apps);
    h.platform.apps.launch = async (n, a) => { h.platform.desktop.simulateUserActivity('mouse'); return launch(n, a); };
    await h.session.send('ouvre l’éditeur');
    // and just after it, while the model looks at the result
    expect(h.of('takeover')).toEqual([]);
    expect(h.of('done')).toHaveLength(1);
  });

  it('activity during the model call, outside any grace, is still not a takeover', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const h = setup({
      steps: [
        async () => { await gate; return { toolCalls: [{ name: 'done', input: { summary: 'ok' } }] }; },
      ],
    });
    const running = h.session.send('do it');
    await h.waitFor('status', (e) => e.status === 'thinking');
    h.platform.desktop.simulateUserActivity('keyboard');
    release();
    await running;
    expect(h.of('takeover')).toEqual([]);
    expect(h.of('status').map((s) => s.status)).not.toContain('paused');
  });

  it('activity during an action outside the grace pauses; Resume grants a new grace', async () => {
    const h = setup({
      takeover: { interactionGraceMs: 0 },
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'click', input: { element: 2, ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'done' } }] },
      ],
    });
    const off = h.platform.desktop.onAction(() => { off(); burst(h); });
    const running = h.session.send('do it');
    await h.waitFor('status', (e) => e.status === 'paused');
    expect(h.of('takeover')).toEqual([{ type: 'takeover', by: 'mouse' }]);
    // the user resumes with the default grace, and moves the mouse away from the Resume button
    (h.session as unknown as { opt: { takeover: { interactionGraceMs: number } } }).opt.takeover.interactionGraceMs = 5000;
    h.session.resume();
    const off2 = h.platform.desktop.onAction(() => { off2(); burst(h); });
    await running;
    expect(h.of('takeover')).toHaveLength(1);
    expect(h.of('done')).toHaveLength(1);
  });

  it('the agent pausing is visible as a status and an audit row', async () => {
    const h = setup({
      steps: [
        { toolCalls: [{ name: 'click', input: { element: 1, ...act } }] },
        { toolCalls: [{ name: 'done', input: { summary: 'done' } }] },
      ],
    });
    const off = h.platform.desktop.onAction(() => { off(); burst(h); });
    const running = h.session.send('do it');
    await h.waitFor('status', (e) => e.status === 'paused');
    expect(h.session.status).toBe('paused');
    await h.session.stop();
    await running;
    expect(h.platform.history.entries.some((e) => e.kind === 'takeover')).toBe(true);
  });
});
