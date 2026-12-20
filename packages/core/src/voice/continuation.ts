/**
 * "Is the speaker finished?" for conversation mode. Someone who says "Can you open Firefox and…",
 * pauses, then "search for …" means ONE request; the VAD cuts it into two utterances. The
 * controller holds an utterance that looks unfinished for a short window (see
 * `continuationHoldMs` in controller.ts) and joins it with the next one when it comes.
 *
 * An utterance looks unfinished when its transcript:
 *  - ends with an ellipsis ("et..." / "et…"), a comma, a semicolon, a colon or a dash; or
 *  - has no sentence-final punctuation (. ? ! 。 ？ ！ ؟ ।) and ends with one of the `continuations`
 *    words of a registered language (voice.json: "and", "et puis", "euh", "und", "それから"…).
 * A sentence with final punctuation, or one that simply ends on a content word, is complete: it is
 * never delayed.
 */
import { continuationKey, continuationPhrases } from './phrases';

/** Closing quotes and brackets a recogniser may put after the punctuation. */
const TRAILING_CLOSERS = /[\s"'»”’)\]」』）]+$/u;
const ELLIPSIS = /(?:\.{2,}|…|‥|。{2,}|・{3,})$/u;
const OPEN_END = /[,，、;；:：\-–—]$/u;
const FINAL = /[.?!。？！؟।॥｡]$/u;
/** Han and Kana: words written glued together, so a continuation may end the last "word" (≥ 2 characters). */
const GLUED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{2,}$/u;

/** True when the utterance ends on one of the registered `continuations` (whole word, or glued in Chinese / Japanese). */
export function endsWithContinuation(text: string): boolean {
  const k = continuationKey(text);
  if (!k) return false;
  for (const c of continuationPhrases()) {
    if (k === c || k.endsWith(` ${c}`)) return true;
    if (GLUED.test(c) && k.endsWith(c)) return true;
  }
  return false;
}

/** The speaker sounds unfinished: hold the request briefly for its continuation. */
export function looksUnfinished(text: string): boolean {
  const t = text.trim().replace(TRAILING_CLOSERS, '');
  if (!continuationKey(t)) return false; // punctuation or nothing at all
  if (ELLIPSIS.test(t) || OPEN_END.test(t)) return true;
  if (FINAL.test(t)) return false;
  return endsWithContinuation(t);
}

const UNSPACED_EDGE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u;

/**
 * One request from an unfinished utterance and its continuation: "Est-ce que tu peux lancer Firefox
 * et..." + "Fais la recherche sur X." → "Est-ce que tu peux lancer Firefox et fais la recherche sur X."
 * The trailing ellipsis goes, the second part's capital (a recogniser's sentence start) is lowered,
 * and Chinese / Japanese parts are glued without a space.
 */
export function joinUtterances(first: string, next: string): string {
  const a = first.trim().replace(/\s*(?:\.{2,}|…|‥|。{2,}|・{3,})$/u, '');
  let b = next.trim();
  if (!a) return b;
  if (!b) return a;
  const first2 = [...b].slice(0, 2);
  // "Fais …" → "fais …", but not "I …", "OK …", "USB …" (two capitals) or a one-letter word
  if (first2.length === 2 && /\p{Lu}/u.test(first2[0]!) && /\p{Ll}/u.test(first2[1]!)) b = first2[0]!.toLowerCase() + b.slice(first2[0]!.length);
  const glue = UNSPACED_EDGE.test([...a].pop() ?? '') && UNSPACED_EDGE.test(first2[0] ?? '') ? '' : ' ';
  return `${a}${glue}${b}`;
}
