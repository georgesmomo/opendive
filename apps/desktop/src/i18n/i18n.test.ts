import { describe, expect, it } from 'vitest';
import { availableLanguages, resolveLanguage, resources, SHELL_NAMESPACES } from './index';

function flatKeys(o: unknown, prefix = ''): string[] {
  if (o === null || typeof o !== 'object') return [prefix];
  return Object.entries(o as Record<string, unknown>).flatMap(([k, v]) => flatKeys(v, prefix ? `${prefix}.${k}` : k));
}

describe('locales', () => {
  it('French has exactly the English keys for every shell namespace', () => {
    for (const ns of SHELL_NAMESPACES) {
      const en = flatKeys(resources.en?.[ns]).sort();
      const fr = flatKeys(resources.fr?.[ns]).sort();
      expect(en.length, `${ns} is not empty`).toBeGreaterThan(0);
      expect(fr, `namespace ${ns}`).toEqual(en);
    }
  });

  it('no translation is an empty string', () => {
    for (const lang of ['en', 'fr']) {
      for (const ns of SHELL_NAMESPACES) {
        const walk = (o: unknown): string[] => (typeof o === 'string' ? [o] : o && typeof o === 'object' ? Object.values(o).flatMap(walk) : []);
        for (const v of walk(resources[lang]?.[ns])) expect(v.trim()).not.toBe('');
      }
    }
  });

  it('lists English first and resolves the system language', () => {
    expect(availableLanguages()[0]).toEqual({ code: 'en', name: 'English' });
    expect(availableLanguages().map((l) => l.code)).toContain('fr');
    expect(resolveLanguage('system', ['fr-CA', 'en'])).toBe('fr');
    expect(resolveLanguage('system', ['de'])).toBe('en');
    expect(resolveLanguage('fr', [])).toBe('fr');
    expect(resolveLanguage('xx', [])).toBe('en');
  });
});
