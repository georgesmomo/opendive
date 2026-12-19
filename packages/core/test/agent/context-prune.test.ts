import { describe, expect, it } from 'vitest';
import type { ModelMessage } from 'ai';
import { PRUNED_ELEMENTS_PLACEHOLDER, pruneObservationText } from '../../src/agent/context';
import { createStack, act, markOf } from '../e2e/stack';
import { afterEach } from 'vitest';
import { closeAll } from '../e2e/stack';

afterEach(closeAll);

const obs = (n: number): ModelMessage => ({
  role: 'user',
  content: [
    { type: 'text', text: `Observation (${n}).` },
    { type: 'text', text: `Interactive elements ([number] role "name"):\n[1] button "B${n}"` },
  ],
});

describe('pruneObservationText', () => {
  it('keeps the element list of the last observation only; headers and other messages are untouched', () => {
    const msgs: ModelMessage[] = [{ role: 'user', content: 'task' }, obs(1), { role: 'assistant', content: 'ok' }, obs(2), obs(3)];
    const out = pruneObservationText(msgs, 1);
    const texts = (m: ModelMessage) => (m.content as Array<{ text: string }>).map((p) => p.text);
    expect(texts(out[1]!)).toEqual(['Observation (1).', PRUNED_ELEMENTS_PLACEHOLDER]);
    expect(texts(out[3]!)).toEqual(['Observation (2).', PRUNED_ELEMENTS_PLACEHOLDER]);
    expect(texts(out[4]!)[1]).toContain('B3');
    expect(out[0]).toBe(msgs[0]);
    expect(out[2]).toBe(msgs[2]);
    // the input is not mutated
    expect(texts(msgs[1]!)[1]).toContain('B1');
  });

  it('an element list of the target window (not focused) goes stale the same way', () => {
    const target: ModelMessage = { role: 'user', content: [{ type: 'text', text: 'Observation (t).' }, { type: 'text', text: 'Interactive elements of the target window (not currently focused) ([number] role "name"):\n[1] button "T"' }] };
    const out = pruneObservationText([target, obs(2)], 1);
    expect((out[0]!.content as Array<{ text: string }>)[1]!.text).toBe(PRUNED_ELEMENTS_PLACEHOLDER);
  });

  it('is a no-op while there are fewer observations than `keep`', () => {
    const msgs: ModelMessage[] = [obs(1)];
    expect(pruneObservationText(msgs, 1)[0]).toBe(msgs[0]);
  });
});

describe('session: a click without a target tells the model exactly what to send', () => {
  it('names the field and the example', async () => {
    const s = await createStack({
      handler: (req) => (req.toolResultCount === 0 ? { toolCalls: [act('click', {})] } : { toolCalls: [act('done', { summary: 'x' })] }),
    });
    await s.session.send('click something');
    expect(s.mock.chatRequests[1]!.lastToolResult).toContain('"element": N');
    expect(s.desktop.actions).toEqual([]);
  });
});

describe('session: stale element lists do not pile up in the context', () => {
  it('the model only receives the latest element list, so the prompt does not grow with each step', async () => {
    const s = await createStack({
      handler: (req) => {
        if (req.toolResultCount < 3) return { toolCalls: [act('click', { element: markOf(req, 'New note') })] };
        return { toolCalls: [act('done', { summary: 'ok' })] };
      },
    });
    await s.session.send('click it a few times');
    const reqs = s.mock.chatRequests;
    expect(reqs.length).toBe(4);
    const last = JSON.stringify(reqs[3]!.messages);
    expect(last.split('[1] button').length - 1).toBe(1); // exactly one element list
    expect(last).toContain('Earlier element list removed');
  });
});
