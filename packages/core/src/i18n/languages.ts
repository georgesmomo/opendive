/**
 * The language registry (`languages.json`): the one list of interface languages, read by the web
 * UI, the settings schema, the voice settings and (at build time) the native tray menu.
 */
import registry from './languages.json';

export interface LanguageInfo {
  /** BCP 47 tag, also the name of the folder `apps/desktop/src/locales/<code>/`. */
  code: string;
  /** The language in its own name ("Deutsch", "日本語"): what the language list shows. */
  nativeName: string;
  englishName: string;
  dir: 'ltr' | 'rtl';
  /** Language code given to speech recognition / synthesis ("pt" for "pt-BR"). */
  speech: string;
  /** Unicode scripts a transcript in this language is written in. */
  scripts: string[];
  /** Every English key translated and reviewed (enforced by the completeness test). */
  complete: boolean;
  /** Test-only locale generated from English at run time (longer text, right-to-left). */
  pseudo?: boolean;
}

export const LANGUAGES: readonly LanguageInfo[] = (registry.languages as LanguageInfo[]).map((l) => ({ ...l }));

export const DEFAULT_LANGUAGE = 'en';

const byCode = new Map(LANGUAGES.map((l) => [l.code.toLowerCase(), l]));

/** Registry entry of a code (case-insensitive, "pt_BR" accepted), or undefined. */
export function languageInfo(code: string | undefined | null): LanguageInfo | undefined {
  if (!code) return undefined;
  return byCode.get(code.trim().replace(/_/g, '-').toLowerCase());
}

/** The canonical registry code ("pt-br" → "pt-BR"), or undefined when not registered. */
export function canonicalLanguage(code: string | undefined | null): string | undefined {
  return languageInfo(code)?.code;
}

/** Languages a user can pick: complete, not pseudo (plus `keep`, the current one, whatever it is). */
export function listedLanguages(opts: { includeIncomplete?: boolean; includePseudo?: boolean; keep?: string } = {}): LanguageInfo[] {
  return LANGUAGES.filter(
    (l) => l.code === opts.keep || ((l.complete || opts.includeIncomplete) && (!l.pseudo || opts.includePseudo)),
  );
}

/** "fr_FR.UTF-8" / "fr-CA" / "zh-Hans-CN" → lower-case BCP 47 parts without encoding or modifier. */
function localeParts(locale: string): { tag: string; base: string; region?: string; script?: string } | undefined {
  const tag = locale.trim().split(/[.@]/)[0]!.replace(/_/g, '-').toLowerCase();
  if (!tag || tag === 'c' || tag === 'posix') return undefined;
  const parts = tag.split('-');
  const base = parts[0]!;
  if (!/^[a-z]{2,3}$/.test(base)) return undefined;
  const script = parts.find((p, i) => i > 0 && p.length === 4);
  const region = parts.find((p, i) => i > 0 && (p.length === 2 || /^\d{3}$/.test(p)));
  return { tag, base, ...(region ? { region } : {}), ...(script ? { script } : {}) };
}

/**
 * The registered language that best matches the desktop locales (first locale first): the exact
 * tag, else a language with the same base ("pt-PT" → "pt-BR", "de-AT" → "de"). Chinese written in
 * Traditional characters (zh-TW, zh-HK, zh-Hant) never maps to Simplified Chinese. Pseudo-locales
 * never match; `completeOnly` (the interface) skips languages whose translation is incomplete.
 */
export function matchLocale(locales: readonly (string | undefined | null)[], opts: { completeOnly?: boolean } = {}): LanguageInfo | undefined {
  const pool = LANGUAGES.filter((l) => !l.pseudo && (!opts.completeOnly || l.complete));
  for (const raw of locales) {
    if (!raw) continue;
    const p = localeParts(raw);
    if (!p) continue;
    const exact = pool.find((l) => l.code.toLowerCase() === p.tag);
    if (exact) return exact;
    if (p.base === 'zh' && (p.script === 'hant' || ['tw', 'hk', 'mo'].includes(p.region ?? ''))) continue;
    const same = pool.find((l) => l.code.toLowerCase().split('-')[0] === p.base);
    if (same) return same;
  }
  return undefined;
}
