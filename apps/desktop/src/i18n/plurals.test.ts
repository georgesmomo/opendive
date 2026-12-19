/**
 * Every plural sentence, in every language, with the counts that pick each CLDR form (0, 1, 2, 3, 5,
 * 11, 21, 101, 1 000 000): a real sentence, the right form for that count (Intl.PluralRules), no
 * placeholder left. OPENDIVE_PRINT_PLURALS=1 prints them, to read them (Russian, Arabic…).
 */
import { describe, expect, it } from 'vitest';
import i18n, { NAMESPACES, resources } from './index';

const COUNTS = [0, 1, 2, 3, 5, 11, 21, 101, 1_000_000];
const PRINT = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.OPENDIVE_PRINT_PLURALS === '1';

function pluralKeys(o: unknown, prefix = '', out = new Set<string>()): Set<string> {
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      const m = /^(.*)_(zero|one|two|few|many|other)$/.exec(key);
      if (m) out.add(m[1]!);
    } else pluralKeys(v, key, out);
  }
  return out;
}

describe.each(Object.keys(resources))('plural sentences: %s', (lang) => {
  it('each count gets a sentence of its own form, with no placeholder left', async () => {
    await i18n.changeLanguage(lang);
    const rules = new Intl.PluralRules(lang);
    const lines: string[] = [];
    for (const ns of NAMESPACES) {
      for (const base of pluralKeys(resources.en?.[ns])) {
        const en = i18n.t(`${ns}:${base}_other`, { lng: 'en', interpolation: { skipOnVariables: true }, defaultValue: '' });
        const names = [...String(resources.en?.[ns] ? JSON.stringify(resources.en[ns]) : '').matchAll(/\{\{\s*([\w.]+)/g)].map((m) => m[1]!);
        const values = Object.fromEntries(names.map((n) => [n, 'X']));
        void en;
        for (const count of COUNTS) {
          const s = i18n.t(`${ns}:${base}`, { ...values, count });
          expect(s, `${lang} ${ns}:${base} ${count}`).not.toMatch(/\{\{|\}\}/);
          const own = (resources[lang]?.[ns] as Record<string, unknown> | undefined) && i18n.exists(`${ns}:${base}_${rules.select(count)}`, { lng: lang, fallbackLng: [] });
          if (lang !== 'en') expect(own, `${lang} ${ns}:${base}_${rules.select(count)} missing for ${count}`).toBeTruthy();
          if (PRINT && [0, 1, 2, 5, 21].includes(count)) lines.push(`${ns}:${base} [${count} → ${rules.select(count)}] ${s}`);
        }
      }
    }
    if (PRINT) console.log(`── ${lang}\n${lines.join('\n')}`);
    await i18n.changeLanguage('en');
  });
});
