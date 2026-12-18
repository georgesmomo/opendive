/// <reference types="node" />
import type { ProviderConfig, ProviderKind } from '../../src/contracts/settings';
import { createLlmRouter, type LlmRouterOptions } from '../../src/llm/router';

export interface TestEnv {
  providers: ProviderConfig[];
  secrets: Record<string, string>;
  router: ReturnType<typeof createLlmRouter>;
  fetchCalls: Array<{ url: string; init?: RequestInit }>;
  clock: { t: number };
}

export function provider(kind: ProviderKind, baseUrl: string | undefined, over: Partial<ProviderConfig> = {}): ProviderConfig {
  return { id: over.id ?? kind, kind, label: over.label ?? kind, enabled: true, baseUrl, apiKeyRef: `key-${over.id ?? kind}`, ...over };
}

export function makeEnv(providers: ProviderConfig[], secrets: Record<string, string> = {}, extra: Partial<LlmRouterOptions> = {}): TestEnv {
  const fetchCalls: TestEnv['fetchCalls'] = [];
  const clock = { t: 1_000_000 };
  const env: TestEnv = { providers, secrets, fetchCalls, clock, router: undefined as never };
  const recordingFetch: typeof fetch = (input, init) => {
    fetchCalls.push({ url: String(input instanceof Request ? input.url : input), init });
    return fetch(input, init);
  };
  env.router = createLlmRouter({
    getProviders: () => env.providers,
    secrets: { get: async (name) => env.secrets[name] ?? null },
    fetch: recordingFetch,
    now: () => clock.t,
    ...extra,
  });
  return env;
}

/** Fetch stub that records the request and answers with a fixed error: for wiring tests of non-OpenAI dialects. */
export function stubFetch(status = 418, body: unknown = { error: { message: 'stub' } }) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: unknown }> = [];
  const f: typeof fetch = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k.toLowerCase()] = v));
    let parsed: unknown = init?.body;
    if (typeof init?.body === 'string') {
      try {
        parsed = JSON.parse(init.body);
      } catch {
        // keep raw
      }
    }
    calls.push({ url: String(input instanceof Request ? input.url : input), headers, body: parsed });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  return { f, calls };
}
