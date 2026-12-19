/**
 * Wake phrase matching on transcripts: case/accent/punctuation-insensitive with a small
 * edit-distance tolerance, so any user-chosen phrase works without training and survives STT
 * variations ("hey dive" ≈ "Hey, Dive!" ≈ "hé dive" ≈ "heydive").
 */

export interface WakeMatch {
  /** The words of the transcript that matched the phrase, as spoken. */
  matched: string;
  /** What follows the phrase (the command), trimmed of punctuation; '' if nothing. */
  rest: string;
  /** Edit distance of the match (0 = exact after normalisation). */
  distance: number;
}

/**
 * Scripts whose combining marks are diacritics that recognisers write or leave out at random
 * (é/e, ё/е, й/и, Arabic short vowels and hamza): dropped. In other scripts the marks are part of
 * the letters (Devanagari vowel signs, Japanese dakuten: "है" ≠ "हाँ", "が" ≠ "か"): kept.
 */
const DIACRITIC_BASES = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}]/u;
const MARK = /\p{M}/u;

/**
 * Traditional Chinese characters a recogniser writes for a Simplified Chinese command (whisper-1 and
 * gpt-4o-mini-transcribe both do, even with language `zh`: "暫停一下", "繼續", "關閉麥克風"): folded to
 * the simplified form. The characters of the command words (locales/zh-CN/voice.json); both sides of
 * a comparison are folded, so a Japanese kanji that shares a code point stays consistent.
 */
const TRADITIONAL = new Map(
  [...'來来務务請请別别動动夠够終终結结暫暂會会兒儿繼继續续執执著着幹干復复開开確确認认許许沒没問问題题對对絕绝這这樣样靜静麥麦風风關关閉闭聽听監监說说話话講讲點点讀读煩烦麼么謝谢現现馬马準准過过裡里還还麼么嗎吗']
    .reduce<string[][]>((pairs, c, i, all) => (i % 2 ? pairs : [...pairs, [c, all[i + 1]!]]), []) as Array<[string, string]>,
);
const TRADITIONAL_RE = new RegExp(`[${[...TRADITIONAL.keys()].join('')}]`, 'gu');

/**
 * Unicode folding shared by every language: compatibility forms (full-width Latin, half-width
 * kana), lower case, diacritics of the scripts above, and spelling variants a recogniser mixes up:
 * Arabic ة/ه, ى/ي, ٱ/ا, tatweel, Persian ی/ک; Devanagari nukta, candrabindu, a nasal + virama
 * written for the anusvara (बन्द = बंद) and long / short i and u (रूको = रुको); Traditional Chinese.
 */
export function foldText(s: string): string {
  let out = '';
  let base = '';
  for (const ch of s.normalize('NFKC').normalize('NFD')) {
    if (MARK.test(ch)) {
      if (base && DIACRITIC_BASES.test(base)) continue;
      if (ch === '़') continue; // Devanagari nukta: ज़ = ज
      out += ch === 'ँ' ? 'ं' : ch; // candrabindu ≈ anusvara (हाँ / हां)
      continue;
    }
    base = ch;
    out += ch;
  }
  return out
    .normalize('NFC')
    .toLowerCase()
    .replace(/ـ/g, '')
    .replace(/ة/g, 'ه')
    .replace(/[ىی]/g, 'ي')
    .replace(/ٱ/g, 'ا')
    .replace(/ک/g, 'ك')
    .replace(/[ङञणनम]्(?=[क-ह])/g, 'ं')
    .replace(/ी/g, 'ि')
    .replace(/ू/g, 'ु')
    .replace(/ई/g, 'इ')
    .replace(/ऊ/g, 'उ')
    .replace(TRADITIONAL_RE, (c) => TRADITIONAL.get(c) ?? c);
}

/** Lower case, no diacritics (see `foldText`), letters, digits and the marks that belong to them. */
export function normalizeWord(w: string): string {
  return foldText(w).replace(/[^\p{L}\p{N}\p{M}]+/gu, '');
}

export function normalizeText(s: string): string {
  return tokenize(s)
    .map((t) => t.norm)
    .join(' ');
}

interface Token {
  norm: string;
  start: number;
  end: number;
}

function tokenize(s: string): Token[] {
  const out: Token[] = [];
  const re = /[\p{L}\p{N}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const norm = normalizeWord(m[0]);
    if (norm) out.push({ norm, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length]!;
}

/** Allowed edits for a phrase of `len` normalised letters (spaces excluded). */
export function wakeTolerance(len: number): number {
  if (len <= 3) return 0;
  return Math.max(1, Math.floor(len / 6));
}

/**
 * Finds the wake phrase anywhere in the transcript (earliest match wins). The phrase may come
 * out of the STT merged ("heydive") or split ("hey di ve"): windows of n-1..n+1 tokens are
 * compared on their concatenation. The first letter of the phrase must match exactly, which
 * rules out most rhymes ("they dive", "hey five").
 */
export function matchWakePhrase(transcript: string, phrase: string): WakeMatch | null {
  const p = tokenize(phrase).map((t) => t.norm);
  if (p.length === 0) return null;
  const target = p.join('');
  const tol = wakeTolerance(target.length);
  const toks = tokenize(transcript);
  let best: { i: number; n: number; d: number } | null = null;
  for (let i = 0; i < toks.length; i++) {
    for (const n of [p.length, p.length - 1, p.length + 1, p.length + 2]) {
      if (n < 1 || i + n > toks.length) continue;
      const win = toks.slice(i, i + n);
      const joined = win.map((t) => t.norm).join('');
      if (joined[0] !== target[0]) continue;
      if (Math.abs(joined.length - target.length) > tol) continue;
      // Same word count: each word must start like the phrase word (avoids "hey five").
      if (n === p.length && win.some((t, k) => t.norm[0] !== p[k]![0])) continue;
      const d = levenshtein(joined, target);
      if (d <= (n < p.length ? Math.min(1, tol) : tol) && (!best || d < best.d)) best = { i, n, d };
    }
    if (best) break; // earliest position
  }
  if (!best) return null;
  const first = toks[best.i]!;
  const last = toks[best.i + best.n - 1]!;
  const rest = transcript
    .slice(last.end)
    .replace(/^[\s\p{P}\p{S}]+/u, '')
    .trim();
  return { matched: transcript.slice(first.start, last.end), rest, distance: best.d };
}

// The stop / resume command words are per language: ./phrases.ts (isStopCommand, isResumeCommand).
