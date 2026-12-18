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

/** Lower case, no diacritics, letters/digits only. */
export function normalizeWord(w: string): string {
  return w
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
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

const STOP_PHRASES = [
  // English
  'stop', 'stop it', 'stop that', 'stop talking', 'please stop', 'cancel', 'cancel that', 'never mind', 'nevermind', 'shut up', 'be quiet', 'quiet', 'enough', 'that s enough', 'thats enough', 'abort',
  // French
  'arrete', 'arrete toi', 'arrete ca', 'arretez', 'stoppe', 'annule', 'annuler', 'tais toi', 'taisez vous', 'silence', 'laisse tomber', 'ca suffit', 'c est bon arrete', 'chut', 'stop stop',
];

const RESUME_PHRASES = [
  // English
  'resume', 'continue', 'go on', 'carry on', 'keep going', 'go ahead', 'go',
  // French
  'reprends', 'reprend', 'reprenez', 'reprendre', 'continue', 'continuez', 'vas y', 'allez y', 'tu peux reprendre', 'tu peux continuer', 'c est bon reprends', 'c est bon continue',
];

const commandKey = (text: string) =>
  normalizeText(text.replace(/[-’']/g, ' ')).replace(/^(?:ok|okay|hey|please|stp|s il te plait|c est bon)\s+/, '').replace(/\s+(?:please|stp|s il te plait|now|maintenant)$/, '');

/** True when the whole utterance is a "stop / cancel / be quiet" command (EN/FR). */
export function isStopCommand(text: string): boolean {
  const n = normalizeText(text.replace(/[-’']/g, ' ')).replace(/^(?:ok|okay|hey|please|stp|s il te plait)\s+/, '').replace(/\s+(?:please|stp|s il te plait|now|maintenant)$/, '');
  return STOP_PHRASES.includes(n);
}

/** True when the whole utterance is a "resume / go on" command (EN/FR): resumes a paused task. */
export function isResumeCommand(text: string): boolean {
  const n = commandKey(text);
  return RESUME_PHRASES.includes(n);
}
