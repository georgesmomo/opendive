/**
 * Confirmation policy: does this acting tool call need the user's approval?
 */
import type { ConfirmLevel, SensitiveKind } from '../contracts/settings';
import type { SkillAutonomy } from '../contracts/skills';
import { HARD_SENSITIVE_KINDS, type SensitivityFinding } from './sensitivity';

export interface ConfirmDecisionInput {
  confirm: ConfirmLevel;
  /** Kinds the user wants confirmed (settings.safety.sensitiveKinds). */
  sensitiveKinds: SensitiveKind[];
  /** Skill autonomy, when a skill is active. */
  autonomy?: SkillAutonomy;
  findings: SensitivityFinding[];
}

export interface ConfirmDecision {
  required: boolean;
  /** The finding that triggered it (for the UI), if any. */
  finding?: SensitivityFinding;
  why: 'always' | 'confirm-each' | 'sensitive' | 'none';
}

/**
 * - skill `confirm-each` or settings `always` → every acting call;
 * - settings `never` → nothing (the user's explicit choice);
 * - otherwise sensitive kinds enabled in settings; under skill `autonomous` only the hard kinds
 *   (payment, credentials, delete, install, shell).
 */
export function decideConfirmation(i: ConfirmDecisionInput): ConfirmDecision {
  const first = i.findings[0];
  if (i.autonomy === 'confirm-each' || i.confirm === 'always') {
    return first ? { required: true, why: i.confirm === 'always' ? 'always' : 'confirm-each', finding: first } : { required: true, why: i.confirm === 'always' ? 'always' : 'confirm-each' };
  }
  if (i.confirm === 'never') return { required: false, why: 'none' };
  const relevant = i.findings.filter((f) => i.sensitiveKinds.includes(f.kind) && (i.autonomy !== 'autonomous' || HARD_SENSITIVE_KINDS.includes(f.kind)));
  if (relevant[0]) return { required: true, why: 'sensitive', finding: relevant[0] };
  return { required: false, why: 'none' };
}
