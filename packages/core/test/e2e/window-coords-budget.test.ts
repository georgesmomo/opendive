/// <reference types="node" />
/**
 * Lot 3 integration points: window-relative a11y snapshots (native Wayland apps: no mark geometry)
 * and the spending caps (`settings.budget`).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { act, closeAll, createStack, lastObservation, markOf } from './stack';

afterEach(closeAll);

describe('a11y snapshot with coords "window"', () => {
  it('keeps the element list as text without marks or coordinates, and refuses element clicks', async () => {
    const s = await createStack({
      handler: (req) => {
        if (req.toolResultCount === 0) return { toolCalls: [act('click', { element: 1 })] };
        return { toolCalls: [act('done', { summary: 'ok' })] };
      },
    });
    const orig = s.platform.a11y.snapshot.bind(s.platform.a11y);
    s.platform.a11y.snapshot = async (o) => ({ ...(await orig(o)), coords: 'window' });
    await s.session.send('Click New note');

    const first = s.mock.chatRequests[0]!;
    const obs = lastObservation(first);
    expect(obs).toContain('context only');
    expect(obs).toContain('button "New note"');
    expect(obs).not.toMatch(/\[\d+\] button/); // no mark numbers
    expect(obs).not.toMatch(/ at \d+,\d+ \d+x\d+/); // no geometry
    expect(() => markOf(first, 'New note')).toThrow();
    // the screenshot is still sent, without drawn marks (no marks to draw)
    expect(first.images).toHaveLength(1);

    // clicking by element number does not reach the input layer
    expect(s.desktop.actions).toHaveLength(0);
    expect(s.of('tool-result').some((r) => !r.ok)).toBe(true);
    const second = s.mock.chatRequests[1]!;
    expect(JSON.stringify(second.messages)).toContain('not in the latest element list');
  });

  it('clicks by image coordinates normally', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('click', { x: 360, y: 70 })] } : { toolCalls: [act('done', { summary: 'ok' })] }),
    });
    const orig = s.platform.a11y.snapshot.bind(s.platform.a11y);
    s.platform.a11y.snapshot = async (o) => ({ ...(await orig(o)), coords: 'window' });
    await s.session.send('Click there');
    expect(s.desktop.actions.map((a) => a.action.type)).toEqual(['click']);
  });
});

describe('answering a confirmation with the keyboard / mouse', () => {
  it('the release of the answering key does not count as a takeover', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('click', { element: markOf(req, 'Send') }, 'send-message')] } : { toolCalls: [act('done', { summary: 'sent' })] }),
    });
    const running = s.session.send('send it');
    const req = await s.waitFor('confirmation-request');
    s.session.confirm(req.id, true);
    s.desktop.simulateUserActivity('keyboard'); // key-up of "y" arrives after the status changed
    await running;
    expect(s.of('takeover')).toHaveLength(0);
    expect(s.of('done')).toHaveLength(1);
    expect(s.desktop.actions.map((a) => a.action.type)).toEqual(['click']);
  });
});

describe('budget caps', () => {
  const PRICING = { 'agent-model': { input: 1000, output: 1000 } }; // $1000 / 1M tokens: 1000 tokens = $1
  const turn = (n: number) => ({ toolCalls: [act('screenshot')], usage: { promptTokens: n, completionTokens: 0 } });

  it('stops the task with a blocked event when the session cap is reached', async () => {
    const s = await createStack({ settings: { budget: { sessionUsd: 1.5 } }, pricing: PRICING, handler: () => turn(1000) });
    await s.session.send('keep looking');
    const blocked = s.of('blocked');
    expect(blocked).toHaveLength(1);
    expect(blocked[0]!.reason).toContain('Session budget reached');
    expect(s.mock.chatRequests).toHaveLength(2); // $1 after call 1 (< 1.5), $2 after call 2 (>= 1.5) → no third call
    expect(s.session.status).toBe('idle');
    expect(s.of('done')).toHaveLength(0);
  });

  it('stops the task when the daily cap (history of today + this session) is reached', async () => {
    const s = await createStack({ settings: { budget: { dailyUsd: 5 } }, pricing: PRICING, handler: () => turn(1000) });
    await s.platform.history.upsertSession({ id: 'earlier', startedAt: s.clock.t - 1000, title: 'x', mode: 'act', inputTokens: 0, outputTokens: 0, costUsd: 4.5 });
    await s.platform.history.upsertSession({ id: 'long-ago', startedAt: s.clock.t - 10 * 24 * 3600 * 1000, title: 'y', mode: 'act', inputTokens: 0, outputTokens: 0, costUsd: 100 });
    await s.session.send('keep looking');
    expect(s.of('blocked')[0]?.reason).toContain('Daily budget reached');
    expect(s.mock.chatRequests).toHaveLength(1); // 4.5 + 1 >= 5 after the first call
  });

  it('0 means no cap', async () => {
    let n = 0;
    const s = await createStack({
      pricing: PRICING,
      handler: () => (n++ < 3 ? turn(1000) : { toolCalls: [act('done', { summary: 'ok' })] }),
    });
    await s.session.send('go');
    expect(s.of('blocked')).toHaveLength(0);
    expect(s.of('done')).toHaveLength(1);
  });
});
