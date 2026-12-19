/**
 * Conversation helpers: image pruning so the cost of a long task stays bounded.
 */
import type { ModelMessage } from 'ai';

export const PRUNED_IMAGE_PLACEHOLDER = '[Earlier screenshot removed to save cost — rely on the latest one.]';

type Part = { type: string; mediaType?: string };

function isImagePart(p: Part): boolean {
  return (p.type === 'file' && typeof p.mediaType === 'string' && p.mediaType.startsWith('image')) || p.type === 'image';
}

/** Count image parts in user messages. */
export function countImages(messages: ModelMessage[]): number {
  let n = 0;
  for (const m of messages) {
    if (m.role !== 'user' || typeof m.content === 'string') continue;
    for (const p of m.content as Part[]) if (isImagePart(p)) n++;
  }
  return n;
}

export const PRUNED_ELEMENTS_PLACEHOLDER = '[Earlier element list removed: element numbers change at every observation. Use the latest list.]';

/** Text parts of an observation that go stale as soon as the next observation arrives. */
const STALE_PREFIXES = [
  'Interactive elements (', 'Elements in the window (',
  // the same lists when they belong to the target window, not the focused one (session.ts)
  'Interactive elements of the target window', 'Elements in the target window',
  'Screen description from the vision model:',
];
const isStaleText = (p: Part & { text?: string }): boolean => p.type === 'text' && typeof p.text === 'string' && STALE_PREFIXES.some((s) => p.text!.startsWith(s));

/**
 * Keep the element list / screen description of the last `keep` observations only. Older ones are
 * obsolete (marks are renumbered at every observation, so an old "[7]" points at nothing) and, for
 * small-context local models, would otherwise add ~700 tokens per step. Returns a new array.
 */
export function pruneObservationText(messages: ModelMessage[], keep: number): ModelMessage[] {
  let seen = 0;
  const out = messages.slice();
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i]!;
    if (m.role !== 'user' || typeof m.content === 'string') continue;
    const parts = m.content as Array<Part & { text?: string }>;
    if (!parts.some(isStaleText)) continue;
    seen++;
    if (seen <= keep) continue;
    out[i] = { ...m, content: parts.map((p) => (isStaleText(p) ? { type: 'text', text: PRUNED_ELEMENTS_PLACEHOLDER } : p)) } as ModelMessage;
  }
  return out;
}

/** First line of a `read_page` result (see session.ts): lets old page texts be dropped. */
export const PAGE_TEXT_PREFIX = 'Page text (';
export const PRUNED_PAGE_TEXT = '[Earlier page text removed to save cost; your notes and the latest page text remain. Call read_page again if needed.]';

/**
 * Keep the full text of the last `keep` `read_page` results only (a results page is 2–4 k tokens and
 * would otherwise be re-sent with every later step). Returns a new array.
 */
export function prunePageTexts(messages: ModelMessage[], keep: number): ModelMessage[] {
  let seen = 0;
  const out = messages.slice();
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i]!;
    if (m.role !== 'tool') continue;
    const parts = m.content as Array<{ type: string; output?: { type: string; value?: unknown } }>;
    const isPage = (p: (typeof parts)[number]) => p.type === 'tool-result' && p.output?.type === 'text' && typeof p.output.value === 'string' && p.output.value.startsWith(PAGE_TEXT_PREFIX);
    if (!parts.some(isPage)) continue;
    let changed = false;
    const next = parts.map((p) => {
      if (!isPage(p)) return p;
      seen++;
      if (seen <= keep) return p;
      changed = true;
      const head = String(p.output!.value).split('\n', 1)[0]!;
      return { ...p, output: { type: 'text', value: `${head}\n${PRUNED_PAGE_TEXT}` } };
    });
    if (changed) out[i] = { ...m, content: next } as ModelMessage;
  }
  return out;
}

/**
 * Observations older than the last `keepFull` keep only their first line (reason, size, "did not
 * change"): the window line and placeholders of a 40-step task otherwise add thousands of tokens to
 * every call. Returns a new array.
 */
export function compactOldObservations(messages: ModelMessage[], keepFull: number): ModelMessage[] {
  let seen = 0;
  const out = messages.slice();
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i]!;
    if (m.role !== 'user' || typeof m.content === 'string') continue;
    const parts = m.content as Array<Part & { text?: string }>;
    const first = parts[0];
    if (!first || first.type !== 'text' || !first.text?.startsWith('Observation (')) continue;
    seen++;
    if (seen <= keepFull || parts.length === 1) continue;
    out[i] = { ...m, content: [first] } as ModelMessage;
  }
  return out;
}

/**
 * Keep only the last `keep` images; older ones become a short text placeholder.
 * Returns a new array (messages that are not touched are shared).
 */
export function pruneImages(messages: ModelMessage[], keep: number): ModelMessage[] {
  let seen = 0;
  const out = messages.slice();
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i]!;
    if (m.role !== 'user' || typeof m.content === 'string') continue;
    const parts = m.content as Part[];
    if (!parts.some(isImagePart)) continue;
    let changed = false;
    const next = [];
    for (let j = parts.length - 1; j >= 0; j--) {
      const p = parts[j]!;
      if (isImagePart(p)) {
        seen++;
        if (seen > keep) {
          next.unshift({ type: 'text', text: PRUNED_IMAGE_PLACEHOLDER });
          changed = true;
          continue;
        }
      }
      next.unshift(p);
    }
    if (changed) out[i] = { ...m, content: next } as ModelMessage;
  }
  return out;
}
