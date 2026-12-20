/**
 * Pure view-model of the transcript: folds the `AgentEvent` stream into renderable items.
 * No React here so it is trivially testable and reusable (history window, exports).
 */
import type { AgentEvent, AgentStatus, AutonomyLevel, ConfirmScope, ToolCallInfo, UsageInfo } from '@opendive/core';

export interface UsageTotals {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  images: number;
  costUsd?: number;
}

export type TranscriptItem =
  /** `startsTask`: the message started a task (not an answer to a question nor an instruction given mid-task). */
  | { kind: 'user'; id: string; text: string; via: 'voice' | 'text'; startsTask?: boolean }
  | { kind: 'assistant'; id: string; text: string; streaming: boolean }
  /** `startedAt` / `endedAt`: wall-clock ms when the call / its result arrived (step duration in the UI). */
  | { kind: 'tool'; id: string; call: ToolCallInfo; state: 'running' | 'ok' | 'failed'; result?: string; startedAt?: number; endedAt?: number }
  | { kind: 'frame'; id: string; reason: string; width: number; height: number; bytes: number }
  | { kind: 'skill'; id: string; skillId: string; name: string }
  /**
   * `key`: what "Allow for this task" / "Always allow this kind" grant; `canAlwaysAllow` false for
   * payment and credentials; `scope`: how far the approval went.
   */
  | { kind: 'confirmation'; id: string; call: ToolCallInfo; expiresAt?: number; state: 'pending' | 'approved' | 'denied' | 'expired'; key?: string; canAlwaysAllow?: boolean; autonomy?: AutonomyLevel; scope?: ConfirmScope }
  | { kind: 'question'; id: string; text: string; choices?: string[]; state: 'pending' | 'answered'; answer?: string }
  | { kind: 'takeover'; id: string; by: 'mouse' | 'keyboard'; state: 'active' | 'resolved' | 'stopped' | 'ended'; /** Automatic resume time (epoch ms), null = waits for Resume. */ resumeAt?: number | null }
  | { kind: 'blocked'; id: string; reason: string }
  | { kind: 'error'; id: string; message: string; recoverable: boolean; handled?: boolean }
  | { kind: 'usage'; id: string; usage: UsageTotals }
  | { kind: 'done'; id: string; summary: string; steps: number; durationMs: number; usage: UsageTotals; autonomy?: AutonomyLevel };

export interface TranscriptState {
  items: TranscriptItem[];
  status: AgentStatus;
  statusDetail?: string;
  /** Live partial transcript of the user's speech. */
  partial: string;
  /** Usage accumulated since the last `done`. */
  usage: UsageTotals;
  /** Running index used to give ids to items that have none. */
  seq: number;
}

export const emptyUsage = (): UsageTotals => ({ calls: 0, inputTokens: 0, outputTokens: 0, images: 0 });

export function initialTranscript(status: AgentStatus = 'idle'): TranscriptState {
  return { items: [], status, partial: '', usage: emptyUsage(), seq: 0 };
}

function addUsage(t: UsageTotals, u: UsageInfo): UsageTotals {
  return {
    calls: t.calls + 1,
    inputTokens: t.inputTokens + u.inputTokens,
    outputTokens: t.outputTokens + u.outputTokens,
    images: t.images + (u.images ?? 0),
    costUsd: u.costUsd === undefined ? t.costUsd : (t.costUsd ?? 0) + u.costUsd,
  };
}

function patchLast<K extends TranscriptItem['kind']>(
  items: TranscriptItem[],
  match: (i: TranscriptItem) => i is Extract<TranscriptItem, { kind: K }>,
  patch: (i: Extract<TranscriptItem, { kind: K }>) => TranscriptItem,
): TranscriptItem[] {
  for (let idx = items.length - 1; idx >= 0; idx--) {
    const it = items[idx] as TranscriptItem;
    if (match(it)) {
      const next = items.slice();
      next[idx] = patch(it);
      return next;
    }
  }
  return items;
}

/** Interruption cards that stop being actionable once the agent moves on. */
function settleInterruptions(items: TranscriptItem[], status: AgentStatus, detail?: string): TranscriptItem[] {
  let changed = false;
  const next = items.map((it) => {
    if (it.kind === 'confirmation' && it.state === 'pending' && status !== 'awaiting-confirmation') {
      changed = true;
      return { ...it, state: 'expired' as const };
    }
    if (it.kind === 'question' && it.state === 'pending' && status !== 'awaiting-user') {
      changed = true;
      return { ...it, state: 'answered' as const };
    }
    if (it.kind === 'takeover' && it.state === 'active' && status !== 'paused') {
      changed = true;
      // The task ended while paused (Stop, an error, or it had just finished): the agent did NOT
      // "continue", say what really happened.
      const ended = status === 'idle' || status === 'error';
      const state = !ended ? ('resolved' as const) : detail === 'stopped' || status === 'error' ? ('stopped' as const) : ('ended' as const);
      return { ...it, state };
    }
    return it;
  });
  return changed ? next : items;
}

export function reduceEvent(s: TranscriptState, e: AgentEvent): TranscriptState {
  const seq = s.seq + 1;
  switch (e.type) {
    case 'status': {
      let items = settleInterruptions(s.items, e.status, e.detail);
      let usage = s.usage;
      // A text-only turn ends with `status: idle` and no `done`: close it with the usage line.
      if (e.status === 'idle' && usage.calls > 0) {
        items = [...items, { kind: 'usage', id: `usage-${seq}`, usage }];
        usage = emptyUsage();
      }
      return { ...s, items, usage, status: e.status, statusDetail: e.detail, seq };
    }
    case 'user-message':
      // The session emits the message that starts a task before leaving the idle / error status.
      return { ...s, items: [...s.items, { kind: 'user', id: e.id, text: e.text, via: e.via, startsTask: !IN_TASK.has(s.status) }], partial: '', seq };
    case 'user-partial':
      return { ...s, partial: e.text, seq };
    case 'assistant-delta': {
      const last = s.items[s.items.length - 1];
      if (last?.kind === 'assistant' && last.id === e.id) {
        const items = s.items.slice(0, -1);
        items.push({ ...last, text: last.text + e.delta, streaming: true });
        return { ...s, items, seq };
      }
      return { ...s, items: [...s.items, { kind: 'assistant', id: e.id, text: e.delta, streaming: true }], seq };
    }
    case 'assistant-message': {
      const idx = s.items.findIndex((i) => i.kind === 'assistant' && i.id === e.id);
      if (idx >= 0) {
        const items = s.items.slice();
        items[idx] = { kind: 'assistant', id: e.id, text: e.text, streaming: false };
        return { ...s, items, seq };
      }
      return { ...s, items: [...s.items, { kind: 'assistant', id: e.id, text: e.text, streaming: false }], seq };
    }
    case 'tool-call':
      return { ...s, items: [...s.items, { kind: 'tool', id: e.call.id, call: e.call, state: 'running', startedAt: Date.now() }], seq };
    case 'tool-result': {
      const idx = s.items.findIndex((i) => i.kind === 'tool' && i.id === e.id);
      if (idx < 0) return { ...s, seq };
      const items = s.items.slice();
      const it = items[idx] as Extract<TranscriptItem, { kind: 'tool' }>;
      items[idx] = { ...it, state: e.ok ? 'ok' : 'failed', result: e.summary, endedAt: Date.now() };
      return { ...s, items, seq };
    }
    case 'frame':
      return { ...s, items: [...s.items, { kind: 'frame', id: `frame-${e.frameId}-${seq}`, reason: e.reason, width: e.width, height: e.height, bytes: e.bytes }], seq };
    case 'skill-activated':
      return { ...s, items: [...s.items, { kind: 'skill', id: `skill-${seq}`, skillId: e.skillId, name: e.name }], seq };
    case 'confirmation-request':
      return {
        ...s,
        items: [...s.items, {
          kind: 'confirmation', id: e.id, call: e.call, expiresAt: e.expiresAt, state: 'pending',
          ...(e.key ? { key: e.key } : {}), ...(e.canAlwaysAllow !== undefined ? { canAlwaysAllow: e.canAlwaysAllow } : {}), ...(e.autonomy ? { autonomy: e.autonomy } : {}),
        }],
        seq,
      };
    case 'confirmation-resolved': {
      const items = patchLast(
        s.items,
        (i): i is Extract<TranscriptItem, { kind: 'confirmation' }> => i.kind === 'confirmation' && i.id === e.id,
        (i) => ({ ...i, state: e.approved ? 'approved' : 'denied', ...(e.scope ? { scope: e.scope } : {}) }),
      );
      return { ...s, items, seq };
    }
    case 'question':
      return { ...s, items: [...s.items, { kind: 'question', id: e.id, text: e.text, choices: e.choices, state: 'pending' }], seq };
    case 'takeover':
      return { ...s, items: [...s.items, { kind: 'takeover', id: `takeover-${seq}`, by: e.by, state: 'active' }], seq };
    case 'takeover-countdown': {
      const items = s.items.map((it) => (it.kind === 'takeover' && it.state === 'active' ? { ...it, resumeAt: e.resumeAt } : it));
      return { ...s, items, seq };
    }
    case 'blocked':
      return { ...s, items: [...s.items, { kind: 'blocked', id: `blocked-${seq}`, reason: e.reason }], seq };
    case 'usage':
      return { ...s, usage: addUsage(s.usage, e.usage), seq };
    case 'error':
      return { ...s, items: [...s.items, { kind: 'error', id: `error-${seq}`, message: e.message, recoverable: e.recoverable }], seq };
    case 'done': {
      // The model often says its summary as a message and then in `done`: show it once, in the done card.
      let items = s.items;
      for (let i = items.length - 1; i >= 0 && i >= items.length - 4; i--) {
        const it = items[i] as TranscriptItem;
        if (it.kind === 'assistant' && it.text.trim() === e.summary.trim()) {
          items = [...items.slice(0, i), ...items.slice(i + 1)];
          break;
        }
        if (it.kind === 'user') break;
      }
      return {
        ...s,
        items: [...items, { kind: 'done', id: `done-${seq}`, summary: e.summary, steps: e.steps, durationMs: e.durationMs, usage: s.usage, ...(e.autonomy ? { autonomy: e.autonomy } : {}) }],
        usage: emptyUsage(),
        seq,
      };
    }
    default:
      return { ...s, seq };
  }
}

export function reduceEvents(events: readonly AgentEvent[], from: TranscriptState = initialTranscript()): TranscriptState {
  return events.reduce(reduceEvent, from);
}

/** Mark a question answered locally (before the session echoes anything). */
export function markQuestionAnswered(s: TranscriptState, id: string, answer: string): TranscriptState {
  return {
    ...s,
    items: s.items.map((i) => (i.kind === 'question' && i.id === id ? { ...i, state: 'answered' as const, answer } : i)),
  };
}

/** Mark a confirmation resolved locally, so the card reacts instantly. */
export function markConfirmationResolved(s: TranscriptState, id: string, approved: boolean, scope?: ConfirmScope): TranscriptState {
  return {
    ...s,
    items: s.items.map((i) => (i.kind === 'confirmation' && i.id === id && i.state === 'pending' ? { ...i, state: approved ? ('approved' as const) : ('denied' as const), ...(approved && scope && scope !== 'once' ? { scope } : {}) } : i)),
  };
}

/** The interruption the user must act on now, if any (most recent first). */
export function pendingInterruption(items: readonly TranscriptItem[]): TranscriptItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i] as TranscriptItem;
    if (it.kind === 'confirmation' && it.state === 'pending') return it;
    if (it.kind === 'question' && it.state === 'pending') return it;
    if (it.kind === 'takeover' && it.state === 'active') return it;
  }
  return null;
}

const IN_TASK: ReadonlySet<AgentStatus> = new Set<AgentStatus>(['thinking', 'acting', 'awaiting-confirmation', 'awaiting-user', 'paused']);

/** Text of the last task the user asked for (what "Retry" sends again), not an answer or a mid-task instruction. */
export function lastUserText(items: readonly TranscriptItem[]): string | null {
  let fallback: string | null = null;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i] as TranscriptItem;
    if (it.kind !== 'user') continue;
    if (it.startsTask !== false) return it.text;
    fallback ??= it.text;
  }
  return fallback;
}

/** `true` while a task is in flight (everything but idle / error). */
export const isRunning = (status: AgentStatus): boolean => status !== 'idle' && status !== 'error';
