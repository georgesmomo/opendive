/**
 * Translation completeness, for every language folder of src/locales (docs/TRANSLATING.md):
 *   npm test -w @opendive/desktop -- src/i18n
 * - every folder is a registered language (packages/core/src/i18n/languages.json);
 * - a language marked `complete` has every key of English; an incomplete one may miss keys (English
 *   is shown instead) but never has a key English does not have;
 * - the same {{placeholders}}, $t(nesting) and <tags> as English;
 * - plural keys: exactly the forms the language needs (Intl.PluralRules: Russian one/few/many/other,
 *   Arabic zero/one/two/few/many/other, Chinese/Japanese/Korean other only…);
 * - no empty string; voice.json has the expected shape.
 */
import { describe, expect, it } from 'vitest';
import { LANGUAGES, languageInfo, matchLocale } from '@opendive/core';
import { availableLanguages, NAMESPACES, pseudoExpand, resolveLanguage, resources, voicePhraseFiles } from './index';

type Flat = Map<string, string>;
function flatten(o: unknown, prefix = '', out: Flat = new Map()): Flat {
  if (typeof o === 'string') out.set(prefix, o);
  else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
}

const PLURAL = /_(zero|one|two|few|many|other)$/;
const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'];
/** "a.b_one" → "a.b" */
const pluralBase = (k: string) => k.replace(PLURAL, '');
const tokens = (s: string, withCount = true) =>
  [...s.matchAll(/\{\{\s*([^},\s]+)[^}]*\}\}|\$t\(([^)]*)\)|<\/?(\d+|[a-z]+)\s*\/?>/g)]
    .map((m) => m[0].replace(/\s+/g, ''))
    .filter((t) => withCount || t !== '{{count}}')
    .sort();

function required(lang: string): string[] {
  const info = languageInfo(lang);
  const loc = info?.pseudo ? 'en' : lang;
  return new Intl.PluralRules(loc).resolvedOptions().pluralCategories.slice().sort((a, b) => CATEGORIES.indexOf(a) - CATEGORIES.indexOf(b));
}

const en = new Map(NAMESPACES.map((ns) => [ns, flatten(resources.en?.[ns])]));

describe('language registry', () => {
  it('English is the default, complete, first; every code is unique', () => {
    expect(LANGUAGES[0]).toMatchObject({ code: 'en', complete: true, dir: 'ltr' });
    expect(new Set(LANGUAGES.map((l) => l.code.toLowerCase())).size).toBe(LANGUAGES.length);
    for (const l of LANGUAGES) {
      expect(['ltr', 'rtl'], l.code).toContain(l.dir);
      expect(l.nativeName.trim(), l.code).not.toBe('');
      expect(l.speech, l.code).toMatch(/^[a-z]{2,3}$/);
      expect(l.scripts.length, l.code).toBeGreaterThan(0);
      for (const s of l.scripts) expect(() => new RegExp(`\\p{Script=${s}}`, 'u'), `${l.code} script ${s}`).not.toThrow();
    }
  });

  it('every locale folder is a registered, non-pseudo language; every complete language has a folder', () => {
    for (const code of Object.keys(resources)) expect(languageInfo(code)?.code, `folder ${code}`).toBe(code);
    for (const code of Object.keys(resources)) expect(languageInfo(code)?.pseudo, code).toBeFalsy();
    for (const l of LANGUAGES.filter((x) => x.complete && !x.pseudo)) expect(resources[l.code], `${l.code} is complete but has no folder`).toBeTruthy();
  });

  it('resolves the desktop locale to a complete language, else English', () => {
    expect(resolveLanguage('system', ['fr-CA', 'en'])).toBe('fr');
    expect(resolveLanguage('system', ['xx-YY'])).toBe('en');
    expect(resolveLanguage('system', [])).toBe('en');
    expect(resolveLanguage('fr', [])).toBe('fr');
    expect(resolveLanguage('pt-br', [])).toBe('pt-BR');
    expect(resolveLanguage('xx', [])).toBe('en');
    expect(matchLocale(['zh-TW'])).toBeUndefined();
    expect(matchLocale(['zh_CN.UTF-8'])?.code).toBe('zh-CN');
    expect(matchLocale(['pt-PT'])?.code).toBe('pt-BR');
    for (const l of LANGUAGES.filter((x) => !x.complete)) expect(resolveLanguage('system', [l.code])).not.toBe(l.code);
  });

  it('the language list: English first, complete languages by their own name', () => {
    const list = availableLanguages();
    expect(list[0]?.code).toBe('en');
    expect(list.every((l) => l.complete && !l.pseudo)).toBe(true);
    expect(availableLanguages('ja').some((l) => l.code === 'ja')).toBe(true); // the current one is always there
  });

  it('an explicit language wins over a French desktop; the default profile is English', async () => {
    const { defaultSettings } = await import('@opendive/core');
    expect(resolveLanguage(defaultSettings().general.language, ['fr-FR', 'fr'])).toBe('en');
    expect(resolveLanguage('en', ['fr-FR'])).toBe('en');
    expect(resolveLanguage('fr', ['en-US'])).toBe('fr');
  });
});

// OPENDIVE_I18N_STRICT=1: check every folder as if it were complete (before switching `complete` on).
const STRICT = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.OPENDIVE_I18N_STRICT === '1';

describe.each(Object.keys(resources))('locale %s', (lang) => {
  const info = { ...languageInfo(lang)!, ...(STRICT ? { complete: true } : {}) };
  const forms = required(lang);

  it.each([...NAMESPACES])('%s: keys, placeholders, plural forms, no empty string', (ns) => {
    const ref = en.get(ns)!;
    const mine = flatten(resources[lang]?.[ns]);
    const problems: string[] = [];
    const refBases = new Map<string, string>(); // plural base → English "_other" text
    for (const [k, v] of ref) if (PLURAL.test(k)) refBases.set(pluralBase(k), ref.get(`${pluralBase(k)}_other`) ?? v);

    for (const [k, v] of mine) {
      if (!v.trim()) problems.push(`empty: ${k}`);
      const base = pluralBase(k);
      if (PLURAL.test(k) && refBases.has(base)) {
        const form = k.slice(base.length + 1);
        if (!forms.includes(form)) problems.push(`plural form "${form}" not used in ${lang}: ${k}`);
        else if (JSON.stringify(tokens(v, false)) !== JSON.stringify(tokens(refBases.get(base)!, false))) problems.push(`placeholders differ: ${k}`);
      } else if (!ref.has(k)) problems.push(`not in English: ${k}`);
      else if (JSON.stringify(tokens(v)) !== JSON.stringify(tokens(ref.get(k)!))) problems.push(`placeholders differ: ${k} (${tokens(v).join(' ')} ≠ ${tokens(ref.get(k)!).join(' ')})`);
    }
    for (const base of refBases.keys()) {
      const present = forms.filter((f) => mine.has(`${base}_${f}`));
      if ((info.complete || present.length) && present.length !== forms.length) problems.push(`plural ${base}: needs ${forms.join('/')}, has ${present.join('/') || 'none'}`);
    }
    if (info.complete) for (const k of ref.keys()) if (!PLURAL.test(k) && !mine.has(k)) problems.push(`missing: ${k}`);
    expect(problems).toEqual([]);
  });

  it('voice.json: lists of non-empty strings, valid noise patterns', () => {
    const v = voicePhraseFiles[lang] as Record<string, unknown> | undefined;
    if (!v) {
      expect(info.complete && lang !== 'en' ? 'missing voice.json' : 'ok').toBe('ok');
      return;
    }
    for (const [k, list] of Object.entries(v)) {
      if (k.startsWith('$')) continue;
      expect(['stop', 'pause', 'resume', 'yes', 'no', 'mute', 'stopSpeaking', 'resumePaused', 'yesTask', 'autonomySupervised', 'autonomySemi', 'autonomyFull', 'fillersBefore', 'fillersAfter', 'continuations', 'noise'], `${lang} voice.${k}`).toContain(k);
      expect(Array.isArray(list), `${lang} voice.${k}`).toBe(true);
      for (const s of list as unknown[]) expect(typeof s === 'string' && s.trim() !== '', `${lang} voice.${k}: ${String(s)}`).toBe(true);
      if (k === 'noise') for (const s of list as string[]) expect(() => new RegExp(s, 'iu'), `${lang} noise ${s}`).not.toThrow();
    }
    for (const k of ['stop', 'pause', 'resume', 'yes', 'no', 'continuations', 'yesTask', 'autonomySupervised', 'autonomySemi', 'autonomyFull']) expect((v[k] as unknown[] | undefined)?.length ?? 0, `${lang} voice.${k}`).toBeGreaterThan(0);
  });
});

describe('plural rules the target languages need', () => {
  it('match what the completeness test asks translators for', () => {
    expect(required('ru')).toEqual(['one', 'few', 'many', 'other']);
    expect(required('ar')).toEqual(['zero', 'one', 'two', 'few', 'many', 'other']);
    for (const l of ['zh-CN', 'ja', 'ko']) expect(required(l)).toEqual(['other']);
    for (const l of ['en', 'de', 'hi']) expect(required(l)).toEqual(['one', 'other']);
    expect(required('fr')).toEqual(['one', 'many', 'other']);
  });
});

describe('pseudo-locale', () => {
  it('lengthens by ~40 %, keeps placeholders, nesting and tags', () => {
    const s = pseudoExpand('Hello {{name}}, see $t(common:appName) <0>here</0>');
    expect(s).toContain('{{name}}');
    expect(s).toContain('$t(common:appName)');
    expect(s).toContain('<0>');
    expect(s).toContain('</0>');
    const plain = 'Settings for the voice';
    expect(pseudoExpand(plain).length).toBeGreaterThanOrEqual(Math.round(plain.length * 1.4));
  });
});
