/**
 * Streaming sentence chunker for TTS: assistant text deltas in, speakable sentences out.
 * Handles abbreviations, decimals, numbered lists, CJK punctuation; strips Markdown; never
 * reads code blocks or full URLs aloud.
 */

const ABBREVIATIONS = new Set([
  // English
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'e.g', 'i.e', 'approx', 'no', 'fig', 'inc', 'ltd', 'co', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'min', 'max', 'ca',
  // French
  'm', 'mme', 'mlle', 'mm', 'pr', 'av', 'bd', 'env', 'p.ex', 'cf', 'ex', 'chap', 'vol', 'p', 'pp', 'n°',
]);

/** Pre-cleaning of one sentence: Markdown, URLs, inline code, emoji-free symbols. */
export function speakableText(input: string): string {
  let s = input;
  s = s.replace(/<[^>]{1,200}>/g, ' '); // html tags
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1'); // images → alt
  s = s.replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1'); // links → text
  s = s.replace(/`([^`]+)`/g, (_m, code: string) => (code.length <= 24 && !/[{};=<>]/.test(code) ? code : ' '));
  s = s.replace(/\bhttps?:\/\/(?:www\.)?([^\s/?#)]+)[^\s)]*/gi, '$1'); // URL → domain
  s = s.replace(/\bwww\.([^\s/?#)]+)[^\s)]*/gi, '$1');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, ''); // headings
  s = s.replace(/^\s*>\s?/gm, ''); // quotes
  s = s.replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, ''); // list markers
  s = s.replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(?<![\w*])[*_]([^*_\n]+)[*_](?![\w*])/g, '$1'); // emphasis
  s = s.replace(/~~(.+?)~~/g, '$1');
  s = s.replace(/^\s*\|?[-:\s|]+\|[-:\s|]*$/gm, ' '); // table rules
  s = s.replace(/\s*\|\s*/g, ', ');
  s = s.replace(/[*#`~^]+/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[,;:\s]+/, '');
  return s;
}

function isWordChar(c: string | undefined): boolean {
  return !!c && /[\p{L}\p{N}]/u.test(c);
}

/** Is the "." at `i` a sentence end (given the following char `next`, non-space)? */
function dotEnds(text: string, i: number, next: string | undefined): boolean {
  // Word before the dot.
  let j = i - 1;
  while (j >= 0 && (isWordChar(text[j]) || text[j] === '.' || text[j] === '°')) j--;
  const word = text.slice(j + 1, i).toLowerCase();
  if (ABBREVIATIONS.has(word)) return false;
  // Single-letter initial ("J. K. Rowling"), but not a single digit list marker handled below.
  if (/^\p{Lu}$/u.test(text.slice(j + 1, i))) return false;
  // Numbered list marker at line start: "1. First"
  const lineStart = text.lastIndexOf('\n', i) + 1;
  if (/^\s*\d{1,3}$/.test(text.slice(lineStart, i))) return false;
  // Lower-case continuation → not an end ("... and then").
  if (next && /\p{Ll}/u.test(next)) return false;
  return true;
}

export interface ChunkerOptions {
  /** Force a cut (at a comma/space) when a sentence grows beyond this many chars. */
  maxChars?: number;
  /** Sentences shorter than this are merged with the next one (except at flush). */
  minChars?: number;
}

/**
 * Feed deltas with `push`, get complete sentences back; `flush` at the end of the message.
 * Code fences are skipped entirely (their content is never spoken).
 */
export class SentenceChunker {
  private buf = '';
  private inFence = false;
  private carry = '';
  private readonly maxChars: number;
  private readonly minChars: number;

  constructor(opts: ChunkerOptions = {}) {
    this.maxChars = opts.maxChars ?? 280;
    this.minChars = opts.minChars ?? 1;
  }

  push(delta: string): string[] {
    this.buf += delta;
    return this.drain(false);
  }

  flush(): string[] {
    const out = this.drain(true);
    this.buf = '';
    this.inFence = false;
    return out;
  }

  reset(): void {
    this.buf = '';
    this.inFence = false;
    this.carry = '';
  }

  private drain(final: boolean): string[] {
    const raw: string[] = [];
    // 1. Code fences.
    let prose = '';
    for (;;) {
      if (this.inFence) {
        const close = this.buf.indexOf('```');
        if (close < 0) {
          // Keep possible partial "``" at the end.
          this.buf = final ? '' : this.buf.slice(-2);
          break;
        }
        const eol = this.buf.indexOf('\n', close + 3);
        this.buf = eol < 0 ? this.buf.slice(close + 3) : this.buf.slice(eol + 1);
        this.inFence = false;
        continue;
      }
      const open = this.buf.indexOf('```');
      if (open < 0) {
        prose += this.buf;
        this.buf = '';
        break;
      }
      // Text before a fence is complete.
      raw.push(...this.split(prose + this.buf.slice(0, open), true).sentences);
      prose = '';
      this.buf = this.buf.slice(open + 3);
      this.inFence = true;
    }
    // Hold back trailing backticks that may start a fence.
    if (!final) {
      const m = /`{1,2}$/.exec(prose);
      if (m) {
        this.buf = m[0] + this.buf;
        prose = prose.slice(0, -m[0].length);
      }
    }
    const rest = this.split(prose, final);
    raw.push(...rest.sentences);
    if (!final) this.buf = rest.remainder + this.buf;
    return this.finish(raw, final);
  }

  private split(text: string, final: boolean): { sentences: string[]; remainder: string } {
    const sentences: string[] = [];
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i]!;
      let end = -1;
      if (c === '\n') {
        end = i + 1;
      } else if ('。！？'.includes(c)) {
        end = i + 1;
      } else if (c === '.' || c === '!' || c === '?' || c === '…') {
        // Need the following char to decide (absorb closing quotes/brackets and repeated marks).
        let k = i + 1;
        while (k < text.length && /[.!?…"'”’»)\]]/.test(text[k]!)) k++;
        if (k >= text.length) {
          if (final) end = text.length;
          else break;
        } else if (/\s/.test(text[k]!)) {
          let n = k;
          while (n < text.length && /[ \t]/.test(text[n]!)) n++;
          const next = text[n];
          if (next === undefined && !final) break; // wait for the next char
          const nx = next === '\n' ? undefined : next;
          if (c === '.' ? dotEnds(text, i, nx) : !(nx && /\p{Ll}/u.test(nx))) end = k;
        }
        if (end > 0) i = end - 1;
      }
      if (end > 0) {
        sentences.push(text.slice(start, end));
        start = end;
      } else if (i - start > this.maxChars) {
        // Over-long run without punctuation: cut at the last comma/semicolon, else space.
        const seg = text.slice(start, i);
        let cut = Math.max(seg.lastIndexOf(', '), seg.lastIndexOf('; '));
        if (cut < this.maxChars / 3) cut = seg.lastIndexOf(' ');
        if (cut > 0) {
          sentences.push(text.slice(start, start + cut + 1));
          start = start + cut + 1;
        }
      }
    }
    const remainder = text.slice(start);
    if (final) {
      if (remainder.trim()) sentences.push(remainder);
      return { sentences, remainder: '' };
    }
    return { sentences, remainder };
  }

  private finish(raw: string[], final: boolean): string[] {
    const out: string[] = [];
    for (const r of raw) {
      const s = speakableText(r);
      if (!s || !/[\p{L}\p{N}]/u.test(s)) continue;
      const merged = this.carry ? `${this.carry} ${s}` : s;
      if (merged.length < this.minChars) {
        this.carry = merged;
        continue;
      }
      this.carry = '';
      out.push(merged);
    }
    if (final && this.carry) {
      out.push(this.carry);
      this.carry = '';
    }
    return out;
  }
}

/** All sentences of a complete text. */
export function splitSentences(text: string, opts?: ChunkerOptions): string[] {
  const c = new SentenceChunker(opts);
  return [...c.push(text), ...c.flush()];
}
