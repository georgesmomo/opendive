/** Numbers, money, units and directions in the interface language (src/i18n/format.ts). */
import { describe, expect, it } from 'vitest';
import { fmtBytes, fmtClock, fmtCost, fmtDuration, fmtFraction, fmtInt, fmtPercent, fmtSize, intlLocale, isolate, ltr, unitLabel } from './format';

describe('formatting in the interface language', () => {
  it('Intl locale of each language: Latin digits everywhere (Arabic too), English for pseudo-locales', () => {
    expect(intlLocale('ar')).toBe('ar-u-nu-latn');
    expect(intlLocale('en-XA')).toBe('en');
    expect(intlLocale('xx')).toBe('en');
    expect(fmtInt(12345, 'ar')).toMatch(/12.345/);
    expect(fmtInt(12345, 'hi')).toMatch(/12,345/);
  });

  it('money: the language places the currency sign', () => {
    expect(fmtCost(0.0042, 'en')).toBe('$0.0042');
    expect(fmtCost(0.03, 'en')).toBe('$0.03');
    expect(fmtCost(0.03, 'fr')).toMatch(/^0,03\s\$$/);
    expect(fmtCost(0.03, 'de')).toMatch(/^0,03\s\$$/);
    expect(fmtCost(undefined)).toBeNull();
    // Arabic: Latin digits, the sign where Arabic puts it, never "$" glued to the wrong side by the bidi algorithm
    expect(fmtCost(0.03, 'ar')).toMatch(/0\.03/);
  });

  it('percent, bytes, durations, seconds in the language', () => {
    expect(fmtPercent(0.03, 1, 'en')).toBe('3.0%');
    expect(fmtPercent(0.03, 1, 'fr')).toMatch(/^3,0\s%$/);
    expect(fmtBytes(512, 'en')).toBe('512 byte');
    expect(fmtBytes(48 * 1024, 'en')).toBe('48 kB');
    expect(fmtDuration(5_000, 'en')).toMatch(/^5\s?s$/);
    expect(fmtDuration(65_000, 'en')).toMatch(/1\s?m(in)?\s5\s?s/);
    // (other languages' unit words depend on the ICU data of the engine: WebKitGTK has them all, Node may not)
    expect(unitLabel('second', 'en')).toBe('sec');
    expect(unitLabel('millisecond', 'fr')).toBe('ms');
  });

  it('values inside right-to-left text are isolated; left-to-right values (sizes, steps, clocks) stay in order', () => {
    expect(isolate('x', 'en')).toBe('x');
    expect(isolate('x', 'ar')).toBe('⁨x⁩');
    expect(ltr('a', 'ar')).toBe('⁦a⁩');
    expect(fmtSize(1280, 720, 'de')).toBe('1280×720'); // no "1.280"
    expect(fmtSize(1280, 720, 'ar')).toBe('⁦1280×720⁩');
    expect(fmtFraction(3, 50, 'en')).toBe('3/50');
    expect(fmtClock(61_000, 'en')).toBe('1:01');
  });
});
