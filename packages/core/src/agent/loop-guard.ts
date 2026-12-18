/**
 * Loop guard: spots a model that keeps repeating the same tool call to no effect.
 *
 * Pure logic, no I/O. The session feeds it every tool result (`record`) and the outcome of the
 * verification capture that follows an action (`observed`), and acts on the verdict:
 *  - repeated failure: the same call (tool + normalised arguments) fails N times in a row → warn,
 *    M times → stop;
 *  - repeated no-op: the same acting call succeeds K times in a row and the screen did not change
 *    after any of the previous ones → warn, at 2×K → stop.
 */
import { ACTING_TOOLS } from './tools';

export interface LoopGuardOptions {
  /** Warn when the same call has failed this many times in a row. Default 2. */
  failWarnAt?: number;
  /** Stop the task when the same call has failed this many times in a row. Default 4. */
  failStopAt?: number;
  /** Warn when the same acting call succeeded this many times in a row without any screen change. Default 3. */
  noopWarnAt?: number;
  /** Stop the task at this many. Default 2 × `noopWarnAt`. */
  noopStopAt?: number;
}

export interface LoopGuardThresholds { failWarnAt: number; failStopAt: number; noopWarnAt: number; noopStopAt: number }

export type LoopKind = 'failure' | 'no-op';

export type LoopVerdict =
  | { level: 'ok' }
  | { level: 'warn' | 'stop'; kind: LoopKind; /** Length of the streak including the call just recorded. */ count: number };

/** Tools that never break a streak: looking again is what the guard tells the model to do. */
const TRANSPARENT_TOOLS: ReadonlySet<string> = new Set(['screenshot', 'wait', 'list_windows']);
/** Acting tools that legitimately repeat with the same arguments even when the screen does not change. */
const NOOP_EXEMPT_TOOLS: ReadonlySet<string> = new Set(['scroll', 'press_key', 'wait', 'screenshot']);
/** Arguments that describe the call but do not change what it does. */
const IGNORED_ARGS: ReadonlySet<string> = new Set(['intent', 'sensitive']);

export function resolveThresholds(o: LoopGuardOptions = {}): LoopGuardThresholds {
  const noopWarnAt = o.noopWarnAt ?? 3;
  return {
    failWarnAt: o.failWarnAt ?? 2,
    failStopAt: o.failStopAt ?? 4,
    noopWarnAt,
    noopStopAt: o.noopStopAt ?? noopWarnAt * 2,
  };
}

function canonical(v: unknown): unknown {
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x === undefined || x === null || IGNORED_ARGS.has(k)) continue;
      out[k] = canonical(x);
    }
    return out;
  }
  return v;
}

/** Stable string for the arguments of a call: key order, whitespace around strings and descriptive fields do not matter. */
export function normaliseArgs(input: unknown): string {
  try {
    return JSON.stringify(canonical(input)) ?? '';
  } catch {
    return String(input);
  }
}

interface Entry { key: string; ok: boolean; /** undefined until the verification capture after the call. */ changed?: boolean }

export class LoopGuard {
  readonly limits: LoopGuardThresholds;
  private entries: Entry[] = [];

  constructor(options?: LoopGuardOptions) {
    this.limits = resolveThresholds(options);
  }

  reset(): void {
    this.entries = [];
  }

  /** Records a finished tool call and returns the verdict for it. */
  record(call: { tool: string; input: unknown; ok: boolean }): LoopVerdict {
    if (TRANSPARENT_TOOLS.has(call.tool)) return { level: 'ok' };
    const key = `${call.tool}:${normaliseArgs(call.input)}`;
    this.entries.push({ key, ok: call.ok });
    if (this.entries.length > 64) this.entries.splice(0, this.entries.length - 64);
    const L = this.limits;

    if (!call.ok) {
      const count = this.streak(key, (e) => !e.ok);
      if (count >= L.failStopAt) return { level: 'stop', kind: 'failure', count };
      if (count >= L.failWarnAt) return { level: 'warn', kind: 'failure', count };
      return { level: 'ok' };
    }

    if (!ACTING_TOOLS.has(call.tool as never) || NOOP_EXEMPT_TOOLS.has(call.tool)) return { level: 'ok' };
    // The call just made is not verified yet: it counts as one more in the streak of calls already seen to do nothing.
    const previous = this.entries.slice(0, -1);
    let count = 1;
    for (let i = previous.length - 1; i >= 0; i--) {
      const e = previous[i]!;
      if (e.key !== key || !e.ok || e.changed !== false) break;
      count++;
    }
    if (count >= L.noopStopAt) return { level: 'stop', kind: 'no-op', count };
    if (count >= L.noopWarnAt) return { level: 'warn', kind: 'no-op', count };
    return { level: 'ok' };
  }

  /** The verification capture after the pending calls showed whether the screen changed. */
  observed(changed: boolean): void {
    for (const e of this.entries) if (e.changed === undefined) e.changed = changed;
  }

  private streak(key: string, pred: (e: Entry) => boolean): number {
    let n = 0;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i]!;
      if (e.key !== key || !pred(e)) break;
      n++;
    }
    return n;
  }
}

/** Text appended to the tool result when the guard warns. */
export function warningText(v: Extract<LoopVerdict, { level: 'warn' | 'stop' }>): string {
  if (v.kind === 'failure') {
    return `Warning: this exact call (same tool, same arguments) has now failed ${v.count} times in a row. Repeating it will not work. Change the arguments, take a screenshot to look at the screen again, use another tool, ask the user with ask_user, or call done if the task cannot be completed.`;
  }
  return `Warning: you have now made this exact call ${v.count} times in a row and the screen did not change after the previous ${v.count - 1}. Repeating it will not help. Take a screenshot to check the current state, change the arguments or use another tool, ask the user with ask_user, or call done if the task is complete or impossible.`;
}

/** Message shown to the user when the guard stops the task. `what` is the call summary, e.g. `Click (100, 50)`. */
export function stopText(kind: LoopKind, what: string): string {
  return kind === 'failure'
    ? `The model kept repeating a failing action (${what}); task stopped.`
    : `The model kept repeating an action that had no effect on the screen (${what}); task stopped.`;
}
