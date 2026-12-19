/**
 * i18n. The languages are listed in the registry `packages/core/src/i18n/languages.json`; each one
 * has a folder `src/locales/<code>/` with one JSON file per namespace (`common`, `panel`,
 * `settings`, `settingsPages`) plus `voice.json` (the spoken command words, read by the voice mode,
 * not by i18next). Adding a language = a registry entry + a folder: the files are picked up by
 * `import.meta.glob`, no code changes. English is the source and the fallback of every missing key
 * (never a raw key on screen). See docs/TRANSLATING.md.
 *
 * Two pseudo-locales (registry `pseudo: true`, never listed for users) are generated from English
 * at run time: `en-XA` (every string ~40 % longer, accented: text expansion) and `ar-XB`
 * (English, right-to-left: mirroring).
 */
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import {
  DEFAULT_LANGUAGE, languageInfo, LANGUAGES, listedLanguages, matchLocale, registerVoicePhrases, type LanguageInfo, type VoicePhraseFile,
} from '@opendive/core';

type Bundle = Record<string, unknown>;
const files = import.meta.glob('../locales/*/*.json', { eager: true, import: 'default' }) as Record<string, Bundle>;

/** Files of a locale folder that are not i18next namespaces. */
const NOT_NAMESPACES = new Set(['voice']);

/** `{ en: { common: {...}, panel: {...} }, fr: {...} }` (folders on disk, pseudo-locales excluded) */
export const resources: Record<string, Record<string, Bundle>> = {};
/** `{ en: {...voice.json}, fr: {...} }`: spoken command words per language. */
export const voicePhraseFiles: Record<string, Bundle> = {};
for (const [path, json] of Object.entries(files)) {
  const m = /\/locales\/([^/]+)\/([^/]+)\.json$/.exec(path);
  if (!m) continue;
  const [, lang, ns] = m as unknown as [string, string, string];
  if (NOT_NAMESPACES.has(ns)) voicePhraseFiles[lang] = json;
  else (resources[lang] ??= {})[ns] = json;
}
// The voice mode understands the command words of every shipped language.
for (const [lang, file] of Object.entries(voicePhraseFiles)) registerVoicePhrases(lang, file as VoicePhraseFile);

export const FALLBACK_LANGUAGE = DEFAULT_LANGUAGE;
export const NAMESPACES = ['common', 'panel', 'settings', 'settingsPages'] as const;
/** Namespaces owned by the app shell (the others belong to the settings pages). */
export const SHELL_NAMESPACES = ['common', 'panel', 'settings'] as const;
export type Namespace = (typeof NAMESPACES)[number];

// ───────────── pseudo-locales (dev / test only) ─────────────

const ACCENTS: Record<string, string> = { a: 'á', e: 'ë', i: 'î', o: 'ö', u: 'ü', c: 'ç', n: 'ñ', y: 'ÿ', A: 'Å', E: 'Ë', I: 'Î', O: 'Ö', U: 'Ü', C: 'Ç', N: 'Ñ' };
/** Placeholders, nested keys and markup are kept as they are. */
const KEEP = /(\{\{[^}]*\}\}|\$t\([^)]*\)|<[^>]+>)/;

/** "Settings" → "⟦Šëttîñgš·····⟧": accented, about 40 % longer, bracketed (truncation shows). */
export function pseudoExpand(s: string): string {
  const body = s
    .split(KEEP)
    .map((part) => (KEEP.test(part) ? part : part.replace(/[a-zA-Z]/g, (c) => ACCENTS[c] ?? c)))
    .join('');
  const visible = s.replace(new RegExp(KEEP.source, 'g'), '').length;
  return `⟦${body}${'·'.repeat(Math.max(1, Math.round(visible * 0.4)))}⟧`;
}

function mapStrings(o: unknown, f: (s: string) => string): unknown {
  if (typeof o === 'string') return f(o);
  if (Array.isArray(o)) return o.map((v) => mapStrings(v, f));
  if (o && typeof o === 'object') return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, mapStrings(v, f)]));
  return o;
}

const en = resources[FALLBACK_LANGUAGE] ?? {};
const pseudo: Record<string, Record<string, Bundle>> = {
  'en-XA': mapStrings(en, pseudoExpand) as Record<string, Bundle>,
  'ar-XB': en,
};

// ───────────── languages ─────────────

/** True when a language can be shown with its own strings (a folder, or a generated pseudo-locale). */
export function hasResources(code: string): boolean {
  return !!resources[code] || !!pseudo[code];
}

/** Incomplete translations are listed (marked) only when previewing: dev server, or this flag set. */
export function showIncompleteLanguages(): boolean {
  try {
    if (import.meta.env?.MODE === 'development') return true;
    return window.localStorage.getItem('opendive.i18n.showIncomplete') === '1';
  } catch {
    return false;
  }
}

/** Registry languages a user can pick (native names), the current one always included. */
export function availableLanguages(current?: string): LanguageInfo[] {
  // previewing: the flag, or a pseudo-locale as the current language (test-only already)
  const preview = showIncompleteLanguages() || !!languageInfo(current)?.pseudo;
  return listedLanguages({ includeIncomplete: preview, includePseudo: preview, ...(current ? { keep: current } : {}) });
}

/**
 * `system` → the desktop language when the registry has a complete translation of it, else
 * English; a registered code → itself; anything else → English.
 */
export function resolveLanguage(pref: string, navigatorLanguages: readonly string[] = navigator.languages ?? [navigator.language]): string {
  if (pref && pref !== 'system') return languageInfo(pref)?.code ?? FALLBACK_LANGUAGE;
  return matchLocale(navigatorLanguages, { completeOnly: true })?.code ?? FALLBACK_LANGUAGE;
}

/** Text direction of a language (registry), `ltr` for anything unknown. */
export function languageDir(code: string): 'ltr' | 'rtl' {
  return languageInfo(code)?.dir ?? 'ltr';
}

const allResources: Record<string, Record<string, Bundle>> = { ...resources, ...pseudo };

void i18n.use(initReactI18next).init({
  resources: allResources,
  lng: FALLBACK_LANGUAGE,
  fallbackLng: FALLBACK_LANGUAGE,
  // "zh-CN" must not look for a "zh" folder first; the registry codes are the folder names.
  load: 'currentOnly',
  supportedLngs: [...LANGUAGES.map((l) => l.code), ...Object.keys(resources)],
  nonExplicitSupportedLngs: false,
  ns: [...NAMESPACES],
  defaultNS: 'common',
  interpolation: { escapeValue: false },
  // a key missing everywhere (also in English) never shows as a raw key
  parseMissingKeyHandler: (_key: string, defaultValue?: string) => defaultValue ?? '',
  initAsync: false,
});

/** Apply a `general.language` value to this document: strings, `lang` and `dir`. */
export async function setLanguage(pref: string): Promise<void> {
  const lng = resolveLanguage(pref);
  if (i18n.language !== lng) await i18n.changeLanguage(lng);
  document.documentElement.lang = lng === 'en-XA' || lng === 'ar-XB' ? 'en' : lng;
  document.documentElement.dir = languageDir(lng);
}

export default i18n;
