import { vi } from 'vitest';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { createLlmRouter, createSkillRegistry, type LlmRouterApi, type ModelInfo, type Settings } from '@opendive/core';
import { createFakePlatform, type FakePlatform } from '@opendive/core/testing/fake-platform';
import '@/i18n';
import { setPlatformForTests } from '@/platform';
import { createMemoryPersistence } from '@/settings/persistence';
import { createSettingsStore, setSettingsStoreForTests, type SettingsStore } from '@/settings/store';
import { TooltipProvider } from '@/components/ui/tooltip';
import { setServicesForTests, type Services } from '../lib/services';

// Radix needs these in jsdom.
if (typeof Element !== 'undefined') {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => undefined;
  Element.prototype.releasePointerCapture ??= () => undefined;
}

export const MODELS: ModelInfo[] = [
  { id: 'gpt-5.4-mini', label: 'gpt-5.4-mini', providerId: 'openai', capabilities: { vision: true, tools: true }, pricing: { input: 0.4, output: 1.6 } },
  { id: 'gpt-5.5', label: 'gpt-5.5', providerId: 'openai', capabilities: { vision: true, tools: true, reasoning: true }, pricing: { input: 2, output: 8 } },
  { id: 'text-only-x', label: 'text-only-x', providerId: 'openai', capabilities: { vision: false, tools: false } },
];

export interface Harness {
  platform: FakePlatform;
  store: SettingsStore;
  router: LlmRouterApi;
  user: ReturnType<typeof userEvent.setup>;
  settings: () => Settings;
  show: (ui: ReactElement) => ReturnType<typeof render>;
}

/** Fake platform + in-memory settings store + stubbed router wired into the pages' services. */
export function setup(opts: { settings?: (s: Settings) => Partial<Settings>; router?: Partial<LlmRouterApi>; voiceRoleTest?: Services['voiceRoleTest'] } = {}): Harness {
  const platform = createFakePlatform();
  const store = createSettingsStore({ persistence: createMemoryPersistence(), debounceMs: 1 });
  if (opts.settings) store.getState().update(opts.settings(store.getState().settings) as never);
  const base = createLlmRouter({ getProviders: () => store.getState().settings.providers, secrets: platform.secrets, fetch: platform.fetch });
  const router: LlmRouterApi = {
    ...base,
    listModelsDetailed: vi.fn(async (p) => ({ models: MODELS.filter((m) => m.providerId === p.id), source: 'live' as const })),
    testConnection: vi.fn(async () => ({ ok: true, latencyMs: 123, models: MODELS.length })),
    ...opts.router,
  };
  setSettingsStoreForTests(store);
  setPlatformForTests(platform);
  setServicesForTests({
    platform,
    router,
    registry: createSkillRegistry({ fs: platform.skillsFs, getSettings: () => store.getState().settings }),
    ...(opts.voiceRoleTest ? { voiceRoleTest: opts.voiceRoleTest } : {}),
  });
  return {
    platform,
    store,
    router,
    user: userEvent.setup(),
    settings: () => store.getState().settings,
    show: (ui) => render(<TooltipProvider>{ui}</TooltipProvider>),
  };
}

export const openai = (over: Record<string, unknown> = {}) => ({ id: 'openai', kind: 'openai' as const, label: 'OpenAI', enabled: true, baseUrl: 'https://api.openai.com/v1', ...over });
