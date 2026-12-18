/**
 * Shared services for the settings pages: the platform bridge, an LLM router that reads the
 * providers from the settings store (so edits apply without recreating it) and a skill registry.
 */
import { useEffect, useState } from 'react';
import { createLlmRouter, createSkillRegistry, testSpeechRole, type LlmRouterApi, type Platform, type RoleTestResult, type SkillRegistry } from '@opendive/core';
import i18n from '@/i18n';
import { getPlatform } from '@/platform';
import { getSettingsStore } from '@/settings/store';

export interface Services {
  platform: Platform;
  router: LlmRouterApi;
  registry: SkillRegistry;
  /**
   * Tests a speech role (stt / tts) with a tiny real call through the voice engines (`testSpeechRole`);
   * `realtime` answers `deferred`. When absent (tests, custom services), the Models page points to the
   * Voice page instead. The chat roles use `router.testRole`.
   */
  voiceRoleTest?: (role: 'stt' | 'tts' | 'realtime', binding: { providerId: string; model: string }) => Promise<RoleTestResult>;
}

/** Registered by the voice layer (see `Services.voiceRoleTest`). */
let voiceRoleTest: Services['voiceRoleTest'];
export function registerVoiceRoleTest(fn: Services['voiceRoleTest']): void {
  voiceRoleTest = fn;
}
export function getVoiceRoleTest(s: Services | null): Services['voiceRoleTest'] {
  return s?.voiceRoleTest ?? voiceRoleTest;
}

const built = new WeakMap<Platform, Services>();
let override: Services | null = null;
let loaded: Services | null = null;

export function buildServices(platform: Platform): Services {
  let s = built.get(platform);
  if (!s) {
    const store = () => getSettingsStore().getState();
    s = {
      platform,
      router: createLlmRouter({
        getProviders: () => store().settings.providers,
        secrets: platform.secrets,
        fetch: platform.fetch,
      }),
      registry: createSkillRegistry({ fs: platform.skillsFs, getSettings: () => store().settings }),
      // Same engines as the conversation (`createSttEngine` / `createTtsEngine`): a green test = a green voice.
      voiceRoleTest: (role, binding) => {
        const { roles, voice } = store().settings;
        const saved = role === 'realtime' ? null : roles[role];
        // Keep voice / speed / language of the saved role when the tested model is the saved one.
        const full = saved && saved.providerId === binding.providerId && saved.model === binding.model ? saved : binding;
        const language = voice.language === 'auto' ? undefined : voice.language.split('-')[0];
        return testSpeechRole(role, full, { getProviders: () => store().settings.providers, secrets: platform.secrets, fetch: platform.fetch, audio: platform.audio }, {
          phrase: i18n.t('settingsPages:models.test.ttsPhrase'),
          ...(language ? { language } : {}),
        });
      },
    };
    built.set(platform, s);
  }
  return s;
}

export async function loadServices(): Promise<Services> {
  if (override) return override;
  return (loaded ??= buildServices(await getPlatform()));
}

/** Tests inject a platform + router; `null` restores the real ones. */
export function setServicesForTests(s: Services | null): void {
  override = s;
  loaded = null;
}

/** `null` until the platform is ready (one tick in the browser, one dynamic import in Tauri). */
export function useServices(): Services | null {
  const [s, setS] = useState<Services | null>(override ?? loaded);
  useEffect(() => {
    let alive = true;
    void loadServices().then((v) => alive && setS(v));
    return () => {
      alive = false;
    };
  }, []);
  return s;
}
