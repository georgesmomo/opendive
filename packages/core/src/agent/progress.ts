/**
 * Progress monitor: notices a task that keeps going round in circles even when every action is a
 * little different (scroll 5, scroll 4, ctrl+Home, ctrl+f, Escape, scroll 6…), which the loop guard
 * (identical calls) cannot see.
 *
 * Pure logic, no I/O. The session feeds it:
 *  - `observe(sample)` for every observation: the coarse screen signature (`Frame.signature`, or an
 *    exact fingerprint) and the window title. A sample close to one already seen in this task is a
 *    *known* state; one never seen is *new*.
 *  - `info(key)` when a reading tool returns content (page text): a key never seen is new information.
 *  - `step()` at the end of every model step: the verdict.
 *
 * A step that reached a new state or brought new information is progress. After `nudgeAfter` steps
 * without progress the session tells the model to change strategy (again every `nudgeEvery` steps);
 * after `finalAfter` it stops the task and asks the model for an honest final report.
 */

export interface ScreenSample {
  /** `Frame.signature` ("32x18:<hex>") or any exact fingerprint. */
  signature?: string;
  /** Title of the active window (a new page usually has a new title). */
  title?: string;
}

export interface ProgressOptions {
  /** Steps without progress before the first "change strategy" message. Default 6. */
  nudgeAfter?: number;
  /** Then again every this many steps. Default 3. */
  nudgeEvery?: number;
  /** Steps without progress before the task is stopped with a final report. Default 12. */
  finalAfter?: number;
  /** Two signatures closer than this (share of thumbnail pixels) are the same screen. Default 0.01. */
  sameScreen?: number;
}

export type ProgressVerdict =
  | { level: 'ok'; stale: number }
  | { level: 'nudge' | 'final'; stale: number; /** Known states that came back during the stale streak. */ revisits: number };

interface Grid { w: number; h: number; px: Uint8Array }

/** Per-pixel luma difference that counts as a change (same as the native change ratio). */
const PIXEL_TOLERANCE = 10;
const cache = new Map<string, Grid | null>();

function decodeBase64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

/**
 * `"<w>x<h>:<payload>"`: the payload is either one hex digit per pixel (luma / 16, compact test
 * form) or the base64 of one byte of luma per pixel (`Frame.signature` of od-screen).
 */
function parseGrid(sig: string): Grid | null {
  const hit = cache.get(sig);
  if (hit !== undefined) return hit;
  let g: Grid | null = null;
  const m = /^(\d+)x(\d+):(.+)$/s.exec(sig);
  if (m) {
    const w = Number(m[1]), h = Number(m[2]), p = m[3]!;
    if (p.length === w * h && /^[0-9a-f]+$/i.test(p)) g = { w, h, px: Uint8Array.from(p, (c) => parseInt(c, 16) * 16) };
    else {
      const px = decodeBase64(p);
      if (px && px.length === w * h) g = { w, h, px };
    }
  }
  if (cache.size > 64) cache.clear();
  cache.set(sig, g);
  return g;
}

/**
 * Share (0..1) of pixels whose luma differs by more than `PIXEL_TOLERANCE`. Signatures that are not
 * grids of the same shape are compared exactly (0 or 1).
 */
export function signatureDistance(a: string, b: string): number {
  if (a === b) return 0;
  const ga = parseGrid(a), gb = parseGrid(b);
  if (!ga || !gb || ga.w !== gb.w || ga.h !== gb.h) return 1;
  let diff = 0;
  for (let i = 0; i < ga.px.length; i++) if (Math.abs(ga.px[i]! - gb.px[i]!) > PIXEL_TOLERANCE) diff++;
  return diff / ga.px.length;
}

/** Same screen state: same window title (when both are known) and close signatures. */
export function sameState(a: ScreenSample, b: ScreenSample, threshold = 0.01): boolean {
  if (a.title !== undefined && b.title !== undefined && a.title !== b.title) return false;
  if (a.signature === undefined || b.signature === undefined) return false;
  return signatureDistance(a.signature, b.signature) < threshold;
}

export class ProgressMonitor {
  private readonly o: Required<ProgressOptions>;
  private known: ScreenSample[] = [];
  private infoKeys = new Set<string>();
  private progressed = false;
  private revisitsInStreak = 0;
  private stale = 0;
  private last: ScreenSample | null = null;

  constructor(options: ProgressOptions = {}) {
    this.o = {
      nudgeAfter: options.nudgeAfter ?? 6,
      nudgeEvery: options.nudgeEvery ?? 3,
      finalAfter: options.finalAfter ?? 12,
      sameScreen: options.sameScreen ?? 0.01,
    };
  }

  get staleSteps(): number { return this.stale; }

  /** An observation. Returns whether it is a state never seen in this task, and whether it equals the previous one. */
  observe(s: ScreenSample): { novel: boolean; sameAsPrevious: boolean } {
    const sameAsPrevious = this.last !== null && sameState(this.last, s, this.o.sameScreen);
    this.last = s;
    if (s.signature === undefined) return { novel: false, sameAsPrevious };
    const seen = this.known.some((k) => sameState(k, s, this.o.sameScreen));
    if (!seen) {
      this.known.push(s);
      if (this.known.length > 400) this.known.splice(0, this.known.length - 400);
      this.progressed = true;
    } else if (!sameAsPrevious) {
      this.revisitsInStreak++;
    }
    return { novel: !seen, sameAsPrevious };
  }

  /** Content returned by a reading tool (e.g. a hash of the page text). New content is progress. */
  info(key: string): boolean {
    if (this.infoKeys.has(key)) return false;
    this.infoKeys.add(key);
    this.progressed = true;
    return true;
  }

  /** End of a model step. */
  step(): ProgressVerdict {
    if (this.progressed) {
      this.progressed = false;
      this.stale = 0;
      this.revisitsInStreak = 0;
      return { level: 'ok', stale: 0 };
    }
    this.stale++;
    const o = this.o;
    if (this.stale >= o.finalAfter) return { level: 'final', stale: this.stale, revisits: this.revisitsInStreak };
    if (this.stale >= o.nudgeAfter && (this.stale - o.nudgeAfter) % o.nudgeEvery === 0) {
      return { level: 'nudge', stale: this.stale, revisits: this.revisitsInStreak };
    }
    return { level: 'ok', stale: this.stale };
  }

  /** The user said something (new instruction, answer): start counting again, keep the known states. */
  resetStreak(): void {
    this.stale = 0;
    this.revisitsInStreak = 0;
    this.progressed = false;
  }
}

/** Message given to the model when it makes no progress (English: the model's language of instructions). */
export function nudgeText(v: { stale: number; revisits: number }, tools: { readPage: boolean }): string {
  const lines = [
    `[OpenDive progress check] Your last ${v.stale} steps brought no new screen and no new information${v.revisits ? ` (screens you had already seen came back ${v.revisits} times)` : ''}. Your current approach is not working: do not repeat it.`,
    'Change strategy now:',
  ];
  if (tools.readPage) {
    lines.push('- read the content with read_page (the whole page text, no scrolling needed; use its find argument to look for a word or a site);');
    lines.push('- move on with activate_item on a link such as "Next" / "page 2", or open_url with the address you need;');
  } else {
    lines.push('- use keyboard navigation (Page_Down, End, ctrl+l to type an address) instead of small scrolls;');
  }
  lines.push('- if you already have what the user asked for, call done with it now;');
  lines.push('- if it cannot be done, call done and say honestly what you found and what blocked you.');
  return lines.join('\n');
}

/** Final instruction before an enforced stop. */
export function finalReportText(why: string): string {
  return `[OpenDive] Stop working now: ${why}. Do not call any other tool and do not act any more. Call done with an honest summary for the user, in the user's language: what you found so far (partial results included, with page numbers or positions if relevant), what you tried, and what blocked you. Do not claim anything you did not see.`;
}
