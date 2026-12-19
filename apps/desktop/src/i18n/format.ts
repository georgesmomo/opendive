/**
 * Numbers, money, percentages, sizes, durations and dates in the interface language (Intl), never
 * written by hand in a component. Every function reads the current i18next language; pass `lng` to
 * format for another one (tests).
 *
 * What is NOT localised, on purpose (docs/TRANSLATING.md): key names and shortcuts (`Ctrl+Space`),
 * code, commands, file names, model ids, URLs, version numbers, ISO currency codes shown as a unit
 * ("USD"), and the technical units `px` and `fps`. Those are shown left to right in right-to-left
 * text (see `ltr()`).
 *
 * Digits: Latin digits in every language, also Arabic (`ar-u-nu-latn`), so that a number reads the
 * same in a sentence, in an input field the user types into, and in a model's answer.
 */
import i18n from 'i18next';
import { languageInfo } from '@opendive/core';

/** BCP 47 tag given to Intl for an interface language. */
export function intlLocale(lng: string = i18n.language || 'en'): string {
  const info = languageInfo(lng);
  if (!info || info.pseudo) return 'en';
  if (info.code === 'ar') return 'ar-u-nu-latn';
  return info.code;
}

const cache = new Map<string, Intl.NumberFormat>();
function nf(lng: string | undefined, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const loc = intlLocale(lng);
  const key = `${loc}|${JSON.stringify(opts)}`;
  let f = cache.get(key);
  if (!f) {
    try {
      f = new Intl.NumberFormat(loc, opts);
    } catch {
      f = new Intl.NumberFormat('en', opts);
    }
    cache.set(key, f);
  }
  return f;
}

const isRtl = (lng?: string) => languageInfo(lng ?? i18n.language)?.dir === 'rtl';

/** Unicode isolate (FSI…PDI) around a value placed inside a right-to-left sentence; as is otherwise. */
export function isolate(s: string, lng?: string): string {
  return isRtl(lng) ? `⁨${s}⁩` : s;
}

/** Left-to-right isolate (LRI…PDI) in right-to-left text: "1280×720", "1/50", a command. */
export function ltr(s: string, lng?: string): string {
  return isRtl(lng) ? `⁦${s}⁩` : s;
}

export function fmtNumber(n: number, opts: Intl.NumberFormatOptions = {}, lng?: string): string {
  return nf(lng, opts).format(n);
}

/** Integer with the language's grouping ("12 345", "12,345"). */
export const fmtInt = (n: number, lng?: string): string => fmtNumber(Math.round(n), { maximumFractionDigits: 0 }, lng);

/** `fraction` 0..1 → "42 %", "42%", "٪42"… */
export function fmtPercent(fraction: number, fractionDigits = 0, lng?: string): string {
  return fmtNumber(fraction, { style: 'percent', minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits }, lng);
}

/** US dollars, as the providers bill: 4 decimals under one cent, 2 otherwise ("$0.0042", "0,0042 $"). */
export function fmtCost(usd: number | undefined, lng?: string): string | null {
  if (usd === undefined) return null;
  const digits = usd === 0 ? 0 : usd < 0.01 ? 4 : 2;
  return fmtUsd(usd, digits, lng);
}

/**
 * Dollars with `digits` decimals ("$1.234"). In right-to-left languages the amount and its sign
 * ("0.03 US$") are one left-to-right island, so the bidi algorithm never splits "US" from "$".
 */
export function fmtUsd(usd: number, digits = 2, lng?: string): string {
  const s = fmtNumber(usd, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: digits, maximumFractionDigits: digits }, lng);
  return isRtl(lng) ? ltr(s.replace(/[‎‏؜]/g, ''), lng) : s;
}

/** A value with a CLDR unit in the short form: "500 ms", "1,5 s", "12 MB", "3 秒". */
export function fmtUnit(n: number, unit: string, fractionDigits = 0, lng?: string, display: 'short' | 'narrow' = 'short'): string {
  return fmtNumber(n, { style: 'unit', unit, unitDisplay: display, maximumFractionDigits: fractionDigits, minimumFractionDigits: 0 }, lng);
}

/** The unit word alone ("s", "сек", "秒"), for the label after a number field. */
export function unitLabel(unit: string, lng?: string): string {
  const parts = nf(lng, { style: 'unit', unit, unitDisplay: 'short' }).formatToParts(2);
  return parts
    .filter((p) => p.type === 'unit')
    .map((p) => p.value)
    .join('')
    .trim();
}

export const fmtMs = (ms: number, lng?: string): string => fmtUnit(Math.round(ms), 'millisecond', 0, lng);
export const fmtSeconds = (s: number, fractionDigits = 0, lng?: string): string => fmtUnit(s, 'second', fractionDigits, lng, 'narrow');

type DurationFormatCtor = new (locale: string, opts: { style: string }) => { format(d: Record<string, number>): string };

/** Elapsed time: "12 s", "1 min 05 s" (Intl.DurationFormat when the engine has it). */
export function fmtDuration(ms: number, lng?: string): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  const DF = (Intl as unknown as { DurationFormat?: DurationFormatCtor }).DurationFormat;
  if (DF) {
    try {
      return new DF(intlLocale(lng), { style: 'narrow' }).format(m ? { minutes: m, seconds: s } : { seconds: s });
    } catch {
      /* fall through */
    }
  }
  if (!m) return fmtUnit(s, 'second', 0, lng, 'narrow');
  return `${fmtUnit(m, 'minute', 0, lng, 'narrow')} ${fmtUnit(s, 'second', 0, lng, 'narrow')}`;
}

/** A running clock "m:ss" (digits of the language, no grouping). */
export function fmtClock(ms: number, lng?: string): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = fmtNumber(Math.floor(total / 60), { useGrouping: false }, lng);
  const s = fmtNumber(total % 60, { useGrouping: false, minimumIntegerDigits: 2 }, lng);
  return ltr(`${m}:${s}`, lng);
}

/** Bytes: "512 B", "48 kB", "1.2 MB" in the language's units. */
export function fmtBytes(b: number, lng?: string): string {
  if (b < 1024) return fmtUnit(b, 'byte', 0, lng);
  if (b < 1024 * 1024) return fmtUnit(Math.round(b / 1024), 'kilobyte', 0, lng);
  return fmtUnit(b / 1024 / 1024, 'megabyte', 1, lng);
}

/** Compact counts: "950", "1.2K", "1,2 k", "1.2万". */
export function fmtCompact(n: number, lng?: string): string {
  return n < 1000 ? fmtInt(n, lng) : fmtNumber(n, { notation: 'compact', maximumFractionDigits: 1 }, lng);
}

/** Pixel dimensions "1280×720" (no grouping, always left to right). */
export function fmtSize(w: number, h: number, lng?: string): string {
  return ltr(`${fmtNumber(w, { useGrouping: false }, lng)}×${fmtNumber(h, { useGrouping: false }, lng)}`, lng);
}

/** "3/50" (no grouping, left to right). */
export function fmtFraction(n: number, of: number, lng?: string): string {
  return ltr(`${fmtNumber(n, { useGrouping: false }, lng)}/${fmtNumber(of, { useGrouping: false }, lng)}`, lng);
}

const dtCache = new Map<string, Intl.DateTimeFormat>();
/** Dates and times in the interface language. */
export function fmtDateTime(d: Date | number, opts: Intl.DateTimeFormatOptions, lng?: string): string {
  const loc = intlLocale(lng);
  const key = `${loc}|${JSON.stringify(opts)}`;
  let f = dtCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(loc, opts);
    dtCache.set(key, f);
  }
  return f.format(d);
}
