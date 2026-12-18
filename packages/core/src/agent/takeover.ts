/**
 * When does human mouse / keyboard activity count as "the user took control" (takeover → pause)?
 *
 * The watcher reports every human move while a task runs, including the user's own interaction with
 * OpenDive (clicking Send or the microphone and then moving the mouse away, typing a follow-up in the
 * panel). Pausing on that made a task silently stop before its first action ("nothing happens").
 * A takeover only matters while the agent is actually driving the mouse / keyboard:
 *   - during an input action (click, type, key, scroll, drag, move), or in the short tail right after
 *     one (the pointer poller cannot see a move while the agent injects, it notices it just after);
 *     opening an app or focusing a window does not touch the pointer and does not count; moving the
 *     mouse while the agent only types into the focused field does not count either (keys do);
 *   - never while the model thinks, waits for an answer or a confirmation, or is already paused;
 *   - never in the grace period that follows the user's own interaction with the panel (send,
 *     follow-up message, Resume, answering a question or a confirmation).
 * The host filters what it can see better (activity over OpenDive's own windows, see
 * `src-tauri/src/native/input.rs`); the agent's injected input never reaches this function.
 */
import type { AgentStatus } from '../contracts/agent';
import type { AgentMode } from '../contracts/settings';

/** Grace after the user's own interaction with the panel (send, follow-up, Resume). */
export const TAKEOVER_INTERACTION_GRACE_MS = 2000;
/** Activity seen this long after an action ended still counts as fighting the agent for the pointer. */
export const TAKEOVER_ACTION_TAIL_MS = 1500;

export interface TakeoverContext {
  /** A task is running and not aborted. */
  taskRunning: boolean;
  /** `settings.safety.pauseOnUserInput`. */
  enabled: boolean;
  mode: AgentMode;
  status: AgentStatus;
  paused: boolean;
  now: number;
  /** No takeover before this time (grace after the user's own interaction). */
  graceUntil: number;
  /** What the agent is injecting right now: the pointer (click, scroll, drag, move, a click before
   *  typing), the keyboard only (typing into the focused field, a key press), or nothing (thinking,
   *  opening an app, focusing a window, writing the clipboard). */
  driving: InputUse;
  /** End of the latest input action (0 = none yet in this task) and what it used. */
  lastActionEndedAt: number;
  lastActionUse?: InputUse;
  /** Which device the human used. */
  activity?: 'mouse' | 'keyboard';
  actionTailMs?: number;
  /**
   * Events of that device seen since the agent's action began (within the last
   * `TAKEOVER_SUSTAIN_WINDOW_MS`), this one included. A takeover needs a sustained movement:
   * at least `TAKEOVER_SUSTAINED_EVENTS[device]` of them (the watcher reports at most one event per
   * device every 200 ms, so 3 mouse events ≈ half a second of moving). Absent = 1 (legacy callers).
   */
  recentEvents?: number;
}

/** Window in which the events of a sustained takeover must fall. */
export const TAKEOVER_SUSTAIN_WINDOW_MS = 1500;
/** Events needed per device: a hand brushing the mouse or a key bumped once does not pause the agent. */
export const TAKEOVER_SUSTAINED_EVENTS = { mouse: 3, keyboard: 2 } as const;
/** Before an input action, wait while the user's mouse / keyboard was active this recently… */
export const SETTLE_ACTIVE_MS = 600;
/** …until it has been quiet this long, but never longer than this in total (then act anyway). */
export const SETTLE_QUIET_MS = 600;
export const SETTLE_MAX_MS = 4000;
/** After a takeover pause, resume by itself once the user has been idle this long (setting `safety.takeoverAutoResume`). */
export const TAKEOVER_AUTO_RESUME_IDLE_MS = 3000;

/** Does the human's device conflict with what the agent is about to drive? (keys always, the mouse only for pointer actions) */
export function conflictsWith(use: InputUse, activity: 'mouse' | 'keyboard'): boolean {
  return use !== 'none' && (activity === 'keyboard' || use === 'pointer');
}

/**
 * How long to wait before an input action given the user's latest activity: 0 when the user is idle
 * (no conflicting event in the last `SETTLE_ACTIVE_MS`), else until `SETTLE_QUIET_MS` of quiet after
 * their last event. The caller re-checks after waiting and gives up after `SETTLE_MAX_MS` in total.
 */
export function settleDelay(use: InputUse, events: ReadonlyArray<{ kind: 'mouse' | 'keyboard'; at: number }>, now: number): number {
  let last = 0;
  for (const e of events) if (conflictsWith(use, e.kind) && e.at > last) last = e.at;
  if (!last || now - last > SETTLE_ACTIVE_MS) return 0;
  return Math.max(50, last + SETTLE_QUIET_MS - now);
}

/** Devices an agent action drives. A mouse move does not disturb pure typing; a key press does. */
export type InputUse = 'none' | 'keyboard' | 'pointer';

export type TakeoverDecision =
  | { takeover: true }
  | { takeover: false; reason: 'no-task' | 'disabled' | 'not-acting-mode' | 'already-waiting' | 'grace' | 'agent-not-in-control' | 'other-device' | 'incidental' };

const conflicts = conflictsWith;

export function decideTakeover(c: TakeoverContext): TakeoverDecision {
  if (!c.taskRunning) return { takeover: false, reason: 'no-task' };
  if (!c.enabled) return { takeover: false, reason: 'disabled' };
  if (c.mode !== 'act') return { takeover: false, reason: 'not-acting-mode' };
  if (c.paused || c.status === 'paused' || c.status === 'awaiting-confirmation' || c.status === 'awaiting-user') {
    return { takeover: false, reason: 'already-waiting' };
  }
  if (c.now < c.graceUntil) return { takeover: false, reason: 'grace' };
  const activity = c.activity ?? 'mouse';
  const tail = c.actionTailMs ?? TAKEOVER_ACTION_TAIL_MS;
  const inTail = c.lastActionEndedAt > 0 && c.now - c.lastActionEndedAt <= tail;
  const use: InputUse = c.driving !== 'none' ? c.driving : inTail ? (c.lastActionUse ?? 'pointer') : 'none';
  if (use === 'none') return { takeover: false, reason: 'agent-not-in-control' };
  if (!conflicts(use, activity)) return { takeover: false, reason: 'other-device' };
  if ((c.recentEvents ?? 1) < TAKEOVER_SUSTAINED_EVENTS[activity] && c.recentEvents !== undefined) return { takeover: false, reason: 'incidental' };
  return { takeover: true };
}
