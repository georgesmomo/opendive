/// <reference types="node" />
/**
 * Settings → Models → "Add a fallback": when the orchestrator model fails, the task goes on with the
 * backup model, and the switch is audited. Without a fallback the same failure is an error card.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { closeAll, createStack } from './stack';

afterEach(closeAll);

const handler = (req: { model: string }) =>
  req.model === 'broken-model' ? { error: { status: 503, message: 'overloaded' } } : { text: `Answered by ${req.model}.` };

describe('model fallbacks (Settings → Models)', () => {
  it('a failing orchestrator falls back to the next model and the task finishes', async () => {
    const s = await createStack({
      handler,
      settings: { roles: { orchestrator: { providerId: 'mock', model: 'broken-model' }, fallbacks: { orchestrator: [{ providerId: 'mock', model: 'agent-model' }] } } },
    });
    await s.session.send('hello');
    expect(s.of('error')).toEqual([]);
    expect(s.of('assistant-message').at(-1)!.text).toBe('Answered by agent-model.');
    const fb = s.platform.history.entries.filter((e) => e.kind === 'fallback');
    expect(fb.length).toBeGreaterThan(0);
    expect(fb[0]!.summary).toContain('broken-model');
    expect(fb[0]!.summary).toContain('agent-model');
  });

  it('without a fallback the failure is reported', async () => {
    const s = await createStack({ handler, settings: { roles: { orchestrator: { providerId: 'mock', model: 'broken-model' } } } });
    await s.session.send('hello');
    expect(s.of('error').length).toBe(1);
  });
});
