/**
 * Spoken command words of the voice mode, per language. The data lives with the translations
 * (`apps/desktop/src/locales/<lang>/voice.json`, one file per language, picked up by the desktop
 * app and registered here at start-up); this module merges every registered language (a user may
 * speak any of them) and matches whole utterances against it.
 *
 * Matching works the same in every script (docs/TRANSLATING.md):
 *  - text is folded (`foldText`: case, the diacritics recognisers drop at random, Arabic ة/ه ى/ي,
 *    full-width forms) and cut into words of letters, digits and their combining marks;
 *  - in scripts written without spaces (Chinese, Japanese) and in Korean (whose spacing recognisers
 *    vary), spaces between two such characters are ignored: "停止 吧" = "停止吧", "멈춰 주세요" = "멈춰주세요";
 *  - politeness words (`fillersBefore` / `fillersAfter`) are removed around a command, separated by a
 *    space or, in those scripts, glued to it ("请停止", "止めてください", "멈춰주세요"), several in a row;
 *  - a command said twice or more counts once ("stop stop", "停止停止");
 *  - `noise` patterns are Unicode regular expressions (flags `iu`); `\w`, `\W` and `\b` written in a
 *    translation are rewritten to their Unicode meaning (in JavaScript they only know ASCII letters).
 */
import { normalizeText } from './wake';

export type VoicePhraseKind =
  | 'stop' | 'pause' | 'resume' | 'yes' | 'no' | 'mute' | 'stopSpeaking' | 'resumePaused'
  | 'yesTask' | 'autonomySupervised' | 'autonomySemi' | 'autonomyFull';

/** The shape of a `voice.json` file. Every field is optional. */
export interface VoicePhraseFile {
  /** Stop the running task. */
  stop?: string[];
  /** Pause the running task. */
  pause?: string[];
  /** Resume a paused task (while a task runs). */
  resume?: string[];
  /** Answer a confirmation card. */
  yes?: string[];
  no?: string[];
  /** Mute the conversation microphone (the task goes on). */
  mute?: string[];
  /** Stop the spoken answer / leave (said while the assistant speaks). */
  stopSpeaking?: string[];
  /** Resume a task paused because the user took the mouse. */
  resumePaused?: string[];
  /** Approve a confirmation card for the rest of the task ("yes for the whole task"). */
  yesTask?: string[];
  /** Change the autonomy level ("supervised mode", "semi-autopilot", "full autopilot"); full asks for a spoken yes. */
  autonomySupervised?: string[];
  autonomySemi?: string[];
  autonomyFull?: string[];
  /** Politeness words around a command that do not change it ("please stop", "stop now", "请停止"). */
  fillersBefore?: string[];
  fillersAfter?: string[];
  /**
   * Words an utterance ENDS with when the speaker is not finished ("… and", "… et puis", "… euh"):
   * conjunctions and hesitations. Conversation mode holds such a request briefly for its
   * continuation (see `continuation.ts`). Not commands.
   */
  continuations?: string[];
  /** Unicode regular expressions (flags `iu`) of what a recogniser writes over noise or silence. */
  noise?: string[];
}

const KINDS: VoicePhraseKind[] = ['stop', 'pause', 'resume', 'yes', 'no', 'mute', 'stopSpeaking', 'resumePaused', 'yesTask', 'autonomySupervised', 'autonomySemi', 'autonomyFull'];

/** The autonomy level a whole utterance asks for ("passe en pilote automatique"), or null. */
export function autonomyCommand(text: string): 'supervised' | 'semi' | 'full' | null {
  if (isPhrase('autonomyFull', text)) return 'full';
  if (isPhrase('autonomySemi', text)) return 'semi';
  if (isPhrase('autonomySupervised', text)) return 'supervised';
  return null;
}

const files = new Map<string, VoicePhraseFile>();

interface Compiled {
  sets: Record<VoicePhraseKind, Set<string>>;
  before: string[];
  after: string[];
  /** `continuations` of every language, normalised with spaces kept (`continuationKey`), longest first. */
  continuations: string[];
  noise: RegExp[];
}
let compiled: Compiled | null = null;

/** Characters of the scripts where words are not (reliably) separated by spaces. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u;
const isUnspaced = (c: string | undefined) => !!c && UNSPACED.test(c);

/**
 * Lower case, no accents, hyphens and apostrophes as spaces, no space inside Chinese / Japanese /
 * Korean runs: "C'est bon, arrête-toi !" → "c est bon arrete toi", "停止 吧。" → "停止吧".
 */
export function phraseKey(text: string): string {
  const k = normalizeText(text.replace(/[-’'‐‑]/g, ' '));
  if (!UNSPACED.test(k)) return k;
  const chars = [...k];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (c === ' ' && isUnspaced(chars[i - 1]) && isUnspaced(chars[i + 1])) continue;
    out += c;
  }
  return out;
}

const WORD_CHAR = '[\\p{L}\\p{N}\\p{M}]';
/**
 * A noise pattern with `\w`, `\W`, `\b` outside character classes rewritten to their Unicode meaning
 * (letters, digits and marks of every script), `\w` inside a class too.
 */
export function unicodePattern(src: string): string {
  let out = '';
  let inClass = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === '\\' && i + 1 < src.length) {
      const n = src[i + 1]!;
      i++;
      if (!inClass && n === 'W') out += `[^\\p{L}\\p{N}\\p{M}]`;
      else if (!inClass && n === 'w') out += `[\\p{L}\\p{N}\\p{M}_]`;
      else if (inClass && n === 'w') out += '\\p{L}\\p{N}\\p{M}_';
      else if (!inClass && n === 'b') out += `(?:(?<=${WORD_CHAR})(?!${WORD_CHAR})|(?<!${WORD_CHAR})(?=${WORD_CHAR}))`;
      else out += `\\${n}`;
      continue;
    }
    if (c === '[' && !inClass) inClass = true;
    else if (c === ']' && inClass) inClass = false;
    out += c;
  }
  return out;
}

function keysOf(words: string[] | undefined): string[] {
  return (words ?? []).filter((p): p is string => typeof p === 'string').map(phraseKey).filter(Boolean);
}

function compile(): Compiled {
  if (compiled) return compiled;
  const sets = Object.fromEntries(KINDS.map((k) => [k, new Set<string>()])) as Record<VoicePhraseKind, Set<string>>;
  const before = new Set<string>();
  const after = new Set<string>();
  const continuations = new Set<string>();
  const noise: RegExp[] = [];
  for (const f of files.values()) {
    for (const p of f.continuations ?? []) if (typeof p === 'string' && continuationKey(p)) continuations.add(continuationKey(p));
    for (const k of KINDS) for (const p of keysOf(f[k])) sets[k].add(p);
    for (const p of keysOf(f.fillersBefore)) before.add(p);
    for (const p of keysOf(f.fillersAfter)) after.add(p);
    for (const src of f.noise ?? []) {
      try {
        noise.push(new RegExp(unicodePattern(src), 'iu'));
      } catch {
        /* a broken pattern in a translation file must not break the voice mode */
      }
    }
  }
  const longestFirst = (s: Set<string>) => [...s].sort((a, b) => b.length - a.length);
  compiled = { sets, before: longestFirst(before), after: longestFirst(after), continuations: longestFirst(continuations), noise };
  return compiled;
}

/**
 * Normalised like `phraseKey` (case, diacritics, punctuation, hyphens and apostrophes as spaces)
 * but every space kept, also between Chinese / Japanese / Korean words: "Ouvre Firefox, et puis…"
 * → "ouvre firefox et puis", "開いて、それから" → "開いて それから". Used for the end-of-utterance match
 * of `continuations`, where a word boundary matters (Korean "어" must not match the end of "했어").
 */
export function continuationKey(text: string): string {
  return normalizeText(text.replace(/[-’'‐‑]/g, ' '));
}

/** `continuations` of every registered language (`continuationKey` form), longest first. */
export function continuationPhrases(): readonly string[] {
  return compile().continuations;
}

/** Register (or replace) the command words of one language. */
export function registerVoicePhrases(lang: string, file: VoicePhraseFile): void {
  files.set(lang, file);
  compiled = null;
}

/** Languages whose command words are registered. */
export function registeredVoicePhraseLanguages(): string[] {
  return [...files.keys()];
}

/** `k` without the filler `f` at its start (`end` false) or end, or null when `f` is not a whole word there. */
function strip(k: string, f: string, end: boolean): string | null {
  if (end ? !k.endsWith(f) : !k.startsWith(f)) return null;
  let rest = end ? k.slice(0, k.length - f.length) : k.slice(f.length);
  const edge = end ? rest.slice(-1) : rest.slice(0, 1);
  if (edge === ' ') rest = end ? rest.slice(0, -1) : rest.slice(1);
  else {
    // glued to the command: only where words are written without spaces ("请停止", "멈춰주세요")
    const fEdge = end ? [...f][0] : [...f].pop();
    if (!(isUnspaced(fEdge) && isUnspaced(edge))) return null;
  }
  return rest.trim() ? rest : null;
}

/** "stop stop stop" → "stop", "停止停止" → "停止". */
function collapseRepeats(k: string): string {
  const words = k.replace(/(?<![\p{L}\p{N}\p{M}])([\p{L}\p{N}\p{M}]+)(?:\s+\1(?![\p{L}\p{N}\p{M}]))+/gu, '$1');
  const chars = [...words];
  for (let d = 1; d <= chars.length / 2; d++) {
    if (chars.length % d) continue;
    const unit = chars.slice(0, d).join('');
    if (unit.repeat(chars.length / d) === words && (d > 1 || isUnspaced(unit))) return unit;
  }
  return words;
}

/**
 * The keys an utterance may stand for, from the whole utterance to the command with every filler
 * around it removed: "OK please stop now" → ["ok please stop now", "please stop now", "stop now", "stop"…].
 * Repeats are collapsed in each.
 */
export function commandKeys(text: string): string[] {
  const c = compile();
  const out: string[] = [];
  const add = (k: string) => {
    for (const v of [k, collapseRepeats(k)]) if (v && !out.includes(v)) out.push(v);
  };
  const seen = new Set<string>();
  const queue = [phraseKey(text)];
  while (queue.length && seen.size < 32) {
    const k = queue.shift()!;
    if (!k || seen.has(k)) continue;
    seen.add(k);
    add(k);
    for (const f of c.before) {
      const r = strip(k, f, false);
      if (r) queue.push(r);
    }
    for (const f of c.after) {
      const r = strip(k, f, true);
      if (r) queue.push(r);
    }
  }
  return out;
}

/**
 * An utterance reduced to its command key: normalised, politeness words around it removed,
 * repeated words collapsed ("arrête, arrête" → "arrete", "stop stop stop" → "stop").
 */
export function commandKey(text: string): string {
  const keys = commandKeys(text);
  return keys[keys.length - 1] ?? '';
}

/** True when the whole utterance (or the command inside its politeness words) is one of the phrases of `kind`. */
export function isPhrase(kind: VoicePhraseKind, text: string): boolean {
  const set = compile().sets[kind];
  return commandKeys(text).some((k) => set.has(k));
}

/** Same, on an already computed command key. */
export function hasPhraseKey(kind: VoicePhraseKind, key: string): boolean {
  return compile().sets[kind].has(key);
}

/** Noise / silence transcript patterns of every registered language. */
export function noisePatterns(): readonly RegExp[] {
  return compile().noise;
}

/** True when the whole utterance is a "stop / cancel / be quiet" command (any registered language). */
export function isStopCommand(text: string): boolean {
  return isPhrase('stopSpeaking', text);
}

/** True when the whole utterance is a "resume / go on" command: resumes a paused task. */
export function isResumeCommand(text: string): boolean {
  return isPhrase('resumePaused', text);
}
