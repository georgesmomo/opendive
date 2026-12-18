/**
 * i18n. Every locale is a folder `src/locales/<lang>/` with one JSON file per namespace
 * (`common`, `panel`, `overlay`, `settings`). Adding a language = adding a folder: it is picked up
 * by `import.meta.glob`, listed by `availableLanguages()` (name comes from `common.json` ->
 * `languageName`) and checked by the key-parity test. English is the source and the fallback.
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

type Bundle = Record<string, unknown>;
const files = import.meta.glob('../locales/*/*.json', { eager: true, import: 'default' }) as Record<string, Bundle>;

/** `{ en: { common: {...}, panel: {...} }, fr: {...} }` */
export const resources: Record<string, Record<string, Bundle>> = {};
for (const [path, json] of Object.entries(files)) {
  const m = /\/locales\/([^/]+)\/([^/]+)\.json$/.exec(path);
  if (!m) continue;
  const [, lang, ns] = m as unknown as [string, string, string];
  (resources[lang] ??= {})[ns] = json;
}

export const FALLBACK_LANGUAGE = 'en';
export const NAMESPACES = ['common', 'panel', 'settings', 'settingsPages'] as const;
/** Namespaces owned by the app shell (the others belong to the settings pages): key parity is tested. */
export const SHELL_NAMESPACES = ['common', 'panel', 'settings'] as const;
export type Namespace = (typeof NAMESPACES)[number];

export interface LanguageInfo {
  code: string;
  name: string;
}

export function availableLanguages(): LanguageInfo[] {
  return Object.keys(resources)
    .sort((a, b) => (a === FALLBACK_LANGUAGE ? -1 : b === FALLBACK_LANGUAGE ? 1 : a.localeCompare(b)))
    .map((code) => ({ code, name: String((resources[code]?.common as Bundle | undefined)?.languageName ?? code) }));
}

/** `system` -> best match of the OS/browser languages among the shipped locales, else English. */
export function resolveLanguage(pref: string, navigatorLanguages: readonly string[] = navigator.languages ?? [navigator.language]): string {
  const have = Object.keys(resources);
  if (pref && pref !== 'system') return have.includes(pref) ? pref : FALLBACK_LANGUAGE;
  for (const l of navigatorLanguages) {
    const base = l.toLowerCase().split('-')[0] as string;
    if (have.includes(base)) return base;
  }
  return FALLBACK_LANGUAGE;
}

void i18n.use(initReactI18next).init({
  resources,
  lng: FALLBACK_LANGUAGE,
  fallbackLng: FALLBACK_LANGUAGE,
  ns: [...NAMESPACES],
  defaultNS: 'common',
  interpolation: { escapeValue: false },
  initAsync: false,
});

export async function setLanguage(pref: string): Promise<void> {
  const lng = resolveLanguage(pref);
  if (i18n.language !== lng) await i18n.changeLanguage(lng);
  document.documentElement.lang = lng;
}

export default i18n;
