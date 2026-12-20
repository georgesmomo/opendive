/**
 * Confirmation policy: does this acting tool call need the user's approval, at the autonomy level
 * in force?
 */
import type { AutonomyLevel, SensitiveKind } from '../contracts/settings';
import type { SensitivityFinding } from './sensitivity';

export interface ConfirmDecisionInput {
  level: AutonomyLevel;
  /** Kinds that ask in semi-autopilot (settings.safety.sensitiveKinds). */
  sensitiveKinds: readonly SensitiveKind[];
  findings: SensitivityFinding[];
  /** The plain action's permission key in supervised mode (`action:click`…), null for actions that change nothing. */
  actionKey?: string | null;
  /** Kinds already allowed: for the rest of this task ("Allow for this task"), and for good ("Always allow this kind"). */
  allowedForTask?: ReadonlySet<string>;
  alwaysAllowed?: readonly string[];
}

export interface ConfirmDecision {
  required: boolean;
  /** The finding that triggered it (for the UI), if any. */
  finding?: SensitivityFinding;
  /** The permission key the card's "for this task" / "always" answers grant. */
  key?: string;
  why: 'supervised' | 'sensitive' | 'allowed-task' | 'allowed-always' | 'full' | 'none';
}

/**
 * - full: never asks;
 * - semi: asks for findings of the kinds enabled in Settings → Safety;
 * - supervised: asks for every finding, and for every action that changes something (actionKey);
 * - a kind allowed for this task or for good does not ask again.
 */
export function decideConfirmation(i: ConfirmDecisionInput): ConfirmDecision {
  if (i.level === 'full') return { required: false, why: 'full' };
  const relevant = i.level === 'supervised' ? i.findings : i.findings.filter((f) => i.sensitiveKinds.includes(f.kind));
  const finding = relevant[0];
  const key = finding ? finding.kind : i.level === 'supervised' ? (i.actionKey ?? undefined) : undefined;
  if (!key) return { required: false, why: 'none' };
  // every finding must be allowed (a "Delete" button that also sends: both kinds)
  const keys = finding ? [...new Set(relevant.map((f) => f.kind as string))] : [key];
  if (keys.every((k) => i.allowedForTask?.has(k))) return { required: false, why: 'allowed-task', key };
  if (keys.every((k) => i.allowedForTask?.has(k) || i.alwaysAllowed?.includes(k))) return { required: false, why: 'allowed-always', key };
  const base = { required: true as const, key, why: finding ? (i.level === 'supervised' ? 'supervised' as const : 'sensitive' as const) : 'supervised' as const };
  return finding ? { ...base, finding } : base;
}
