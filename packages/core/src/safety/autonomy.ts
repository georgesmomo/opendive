/**
 * Autonomy levels: which level is in force (user setting, its scope and time limit, a skill's
 * `autonomy:`), and when full autopilot goes back to semi-autopilot by itself.
 * Pure functions: the session reads the level at every acting call, the app applies the returns.
 */
import type { AutonomyLevel, AutopilotScope, ConfirmLevel, FullAutopilotSettings, SafetySettings } from '../contracts/settings';
import type { SkillAutonomy } from '../contracts/skills';
import { defaultFullAutopilot } from '../settings/defaults';

export const AUTONOMY_LEVELS: readonly AutonomyLevel[] = ['supervised', 'semi', 'full'];

const RANK: Record<AutonomyLevel, number> = { supervised: 0, semi: 1, full: 2 };

export function isAutonomyLevel(v: unknown): v is AutonomyLevel {
  return v === 'supervised' || v === 'semi' || v === 'full';
}

/** The legacy `confirm` value that matches a level (kept in the settings file for older versions). */
export function confirmForLevel(level: AutonomyLevel): ConfirmLevel {
  return level === 'supervised' ? 'always' : level === 'full' ? 'never' : 'sensitive';
}

/** The level an older settings file meant (`confirm` only): `sensitive` (the 0.5.0 default) is semi-autopilot. */
export function levelForConfirm(confirm: ConfirmLevel): AutonomyLevel {
  return confirm === 'always' ? 'supervised' : confirm === 'never' ? 'full' : 'semi';
}

export function fullAutopilotOf(safety: Pick<SafetySettings, 'fullAutopilot'>): FullAutopilotSettings {
  return { ...defaultFullAutopilot(), ...(safety.fullAutopilot ?? {}) };
}

/** A skill's `autonomy:` as a level (`guide` is a mode, not a level: null). */
export function skillLevel(a: SkillAutonomy | undefined): AutonomyLevel | null {
  switch (a) {
    case 'confirm-each': return 'supervised';
    case 'confirm-sensitive': return 'semi';
    case 'autonomous': return 'full';
    default: return null;
  }
}

export interface UserLevelContext {
  now: number;
  /** Id of the current conversation (scope `conversation`). */
  conversationId?: string;
}

/**
 * Why full autopilot no longer applies, or null while it does: the time limit passed, or it was
 * turned on for another conversation.
 */
export function fullAutopilotExpired(safety: Pick<SafetySettings, 'autonomy' | 'fullAutopilot'>, ctx: UserLevelContext): 'time' | 'conversation' | null {
  if (safety.autonomy !== 'full') return null;
  const f = fullAutopilotOf(safety);
  if (f.autoReturnMinutes > 0 && f.since !== undefined && ctx.now - f.since >= f.autoReturnMinutes * 60_000) return 'time';
  if (f.scope === 'conversation' && f.conversationId && ctx.conversationId && f.conversationId !== ctx.conversationId) return 'conversation';
  return null;
}

/** The user's level right now (an expired full autopilot already counts as semi-autopilot). */
export function userAutonomy(safety: Pick<SafetySettings, 'autonomy' | 'confirm' | 'fullAutopilot'>, ctx: UserLevelContext): AutonomyLevel {
  // `confirm` disagreeing with `autonomy` was written by a host that only knows `confirm` (≤ 0.5.0
  // API): it wins. OpenDive itself always writes both (autonomyPatch, and the settings parser syncs them).
  const level = safety.autonomy && confirmForLevel(safety.autonomy) === safety.confirm ? safety.autonomy : levelForConfirm(safety.confirm);
  if (level === 'full' && fullAutopilotExpired({ ...safety, autonomy: level }, ctx)) return 'semi';
  return level;
}

export interface EffectiveAutonomy {
  level: AutonomyLevel;
  /** Where it comes from: the user's setting, or the active skill (which lowered or raised it). */
  source: 'user' | 'skill';
  /** The user's own level (shown when a skill changed it). */
  user: AutonomyLevel;
}

/**
 * The level in force for an action: the user's level, lowered by a skill whose `autonomy:` is
 * stricter; raised by a skill only when the user allowed it (`safety.skillsMayRaise`).
 */
export function effectiveAutonomy(user: AutonomyLevel, skill: SkillAutonomy | undefined, skillsMayRaise = false): EffectiveAutonomy {
  const s = skillLevel(skill);
  if (!s || s === user) return { level: user, source: 'user', user };
  if (RANK[s] < RANK[user]) return { level: s, source: 'skill', user };
  return skillsMayRaise ? { level: s, source: 'skill', user } : { level: user, source: 'user', user };
}

export type AutonomyReturnReason = 'task-ended' | 'conversation-ended' | 'time';

/**
 * Full autopilot goes back to semi-autopilot by itself: scope "this task only" when a task ends,
 * scope "this conversation" when the conversation ends, any scope when its time limit passed.
 * Returns the reason, or null when it stays on.
 */
export function autopilotReturnDue(
  safety: Pick<SafetySettings, 'autonomy' | 'fullAutopilot'>,
  event: 'task-end' | 'conversation-end' | 'tick',
  now: number,
): AutonomyReturnReason | null {
  if (safety.autonomy !== 'full') return null;
  const f = fullAutopilotOf(safety);
  if (f.autoReturnMinutes > 0 && f.since !== undefined && now - f.since >= f.autoReturnMinutes * 60_000) return 'time';
  if (event === 'task-end' && f.scope === 'task') return 'task-ended';
  if (event === 'conversation-end' && (f.scope === 'task' || f.scope === 'conversation')) return 'conversation-ended';
  return null;
}

/** The `safety` patch that sets a level (full: with its scope, time limit and start time). */
export function autonomyPatch(
  current: Pick<SafetySettings, 'fullAutopilot'>,
  level: AutonomyLevel,
  opts: { now: number; scope?: AutopilotScope; autoReturnMinutes?: number; conversationId?: string; acknowledged?: boolean } = { now: Date.now() },
): Pick<SafetySettings, 'autonomy' | 'confirm' | 'fullAutopilot'> {
  const f = fullAutopilotOf(current);
  if (level !== 'full') {
    const { since: _s, conversationId: _c, ...rest } = f;
    return { autonomy: level, confirm: confirmForLevel(level), fullAutopilot: rest };
  }
  const scope = opts.scope ?? f.scope;
  const next: FullAutopilotSettings = {
    ...f,
    scope,
    autoReturnMinutes: opts.autoReturnMinutes ?? f.autoReturnMinutes,
    acknowledged: opts.acknowledged ?? f.acknowledged,
    since: opts.now,
  };
  if (scope === 'conversation' && opts.conversationId) next.conversationId = opts.conversationId;
  else delete next.conversationId;
  return { autonomy: 'full', confirm: 'never', fullAutopilot: next };
}

/** Permission keys a card may grant for good ("Always allow this kind"): never payment or credentials. */
export function canAlwaysAllow(key: string): boolean {
  return key !== 'payment' && key !== 'credentials' && key.length > 0 && key.length <= 64;
}

/** The permission key of an action that is not sensitive, for supervised mode. */
export function actionKey(tool: string): string | null {
  switch (tool) {
    case 'click': case 'drag': case 'activate_item': return 'action:click';
    case 'type_text': return 'action:type';
    case 'press_key': return 'action:key';
    case 'open_app': case 'open_url': return 'action:open';
    case 'write_clipboard': return 'action:clipboard';
    // scroll, move_mouse, focus_window change nothing: never asked
    default: return null;
  }
}
