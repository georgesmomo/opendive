/// <reference types="node" />
/**
 * The agent loop must use the router's per-model generation rules (`callSettings`): what the user
 * configured on a role binding reaches the provider only where the model accepts it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { closeAll, createStack } from './stack';

afterEach(closeAll);

const bodyOf = (s: Awaited<ReturnType<typeof createStack>>) => s.mock.chatRequests[0]!.body;

describe('generation parameters reach the provider through the router rules', () => {
  it('passes temperature, max tokens and reasoning effort for an unknown model', async () => {
    const s = await createStack({
      settings: { roles: { orchestrator: { providerId: 'mock', model: 'agent-model', temperature: 0.2, maxOutputTokens: 321, reasoningEffort: 'high' } } },
      handler: () => ({ text: 'ok' }),
    });
    await s.session.send('hi');
    expect(bodyOf(s)).toMatchObject({ temperature: 0.2, max_tokens: 321, reasoning_effort: 'high' });
  });

  it('never sends a reasoning effort to a model known not to reason (fast speed mode would otherwise add one)', async () => {
    const s = await createStack({
      settings: { speed: { model: 'fast' }, roles: { orchestrator: { providerId: 'mock', model: 'gpt-4o' } } },
      handler: () => ({ text: 'ok' }),
    });
    await s.session.send('hi');
    expect(bodyOf(s)).not.toHaveProperty('reasoning_effort');
  });

  it('drops the temperature of a reasoning model that runs with an effort', async () => {
    const s = await createStack({
      settings: { roles: { orchestrator: { providerId: 'mock', model: 'o3', temperature: 0.7, reasoningEffort: 'medium' } } },
      handler: () => ({ text: 'ok' }),
    });
    await s.session.send('hi');
    expect(bodyOf(s)).toMatchObject({ reasoning_effort: 'medium' });
    expect(bodyOf(s)).not.toHaveProperty('temperature');
  });
});
