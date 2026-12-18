/// <reference types="node" />
/**
 * Runs the Settings "Test" action (router.testRole) against the real OpenAI API.
 *
 *   scratchpad/with-openai-key.sh node_modules/.bin/tsx e2e/real-model/test-roles.ts [model] [role,role…]
 *
 * The key comes from OPENAI_API_KEY (kept in memory). Also checks the fail-fast path for an
 * incompatible model (no network call) and the error text for an unknown model id.
 */
import { createLlmRouter } from '../../packages/core/src/llm/router';
import type { ModelRole } from '../../packages/core/src/llm/model-catalog';
import type { ProviderConfig } from '../../packages/core/src/contracts/settings';

const key = process.env.OPENAI_API_KEY;
if (!key) throw new Error('OPENAI_API_KEY is not set');
const model = process.argv[2] ?? 'gpt-5.4-mini';
const roles = (process.argv[3] ?? 'orchestrator,vision,fast').split(',') as ModelRole[];
const providers: ProviderConfig[] = [{ id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, apiKeyRef: 'k' }];
const router = createLlmRouter({ getProviders: () => providers, secrets: { get: async () => key }, fetch: (i, init) => fetch(i, init) });

for (const role of roles) {
  const r = await router.testRole(role, { providerId: 'openai', model });
  console.log(role.padEnd(12), model, JSON.stringify(r));
}
if (process.env.CHECK_ERRORS) {
  console.log('incompatible', JSON.stringify(await router.testRole('orchestrator', { providerId: 'openai', model: 'gpt-realtime-mini-2025-12-15' })));
  console.log('unknown-model', JSON.stringify(await router.testRole('fast', { providerId: 'openai', model: 'gpt-does-not-exist-9' })));
  const bad = createLlmRouter({ getProviders: () => providers, secrets: { get: async () => 'sk-invalid-key-for-test' }, fetch: (i, init) => fetch(i, init) });
  console.log('invalid-key', JSON.stringify(await bad.testRole('fast', { providerId: 'openai', model })));
}
