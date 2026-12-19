/**
 * Model-role problems as the panel sees them, and translated agent errors.
 *
 * - `chatModelIssue(settings)`: the first chat role (orchestrator / fast / vision) bound to a model that
 *   cannot play it (the realtime-model-as-orchestrator case), with the one-click fix.
 * - `fixChatModelIssues(store)`: applies every suggested fix.
 * - `localizeAgentError(event)`: replaces the English `message` of an `error` agent event by the
 *   translation of its `code` (`panel:errors.<code>`) when one exists.
 */
import { checkRoleBindings, type AgentEvent, type ModelBinding, type RoleBindingIssue, type RoleSettings, type Settings } from '@opendive/core';
import i18n from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import type { SettingsStore } from '@/settings/store';

export interface ModelIssueView {
  role: 'orchestrator' | 'vision' | 'fast';
  model: string;
  /** Translated, one sentence: what is wrong and what to do. */
  text: string;
  /** Model the fix will bind (absent when there is no recommendation). */
  fixModel?: string;
}

const CHAT_ROLES = ['orchestrator', 'fast', 'vision'] as const;

function issuesOf(s: Pick<Settings, 'providers' | 'roles'>): RoleBindingIssue[] {
  return checkRoleBindings(s, undefined, CHAT_ROLES);
}

const ROLE_KEYS = new Set(['orchestrator', 'vision', 'fast']);
const roleKey = (r: string | undefined) => (r && ROLE_KEYS.has(r) ? r : 'orchestrator');

/**
 * Three whole sentences, each one translatable string with named placeholders (no role word or reason
 * fragment spliced into another sentence): which model plays which role, why it cannot, what to do.
 * `errors.modelIssue.text` puts them together (translators choose the separator).
 */
export function describeModelIssue(i: RoleBindingIssue): string {
  const reason = i18n.exists(`panel:errors.modelIssue.reason.${i.reason}`) ? i.reason : 'not-chat';
  return i18n.t('panel:errors.modelIssue.text', {
    role: i18n.t(`panel:errors.modelIssue.role.${roleKey(i.role)}`, { model: i.binding.model, provider: i.providerLabel }),
    reason: i18n.t(`panel:errors.modelIssue.reason.${reason}`),
    fix: i.suggestion ? i18n.t('panel:errors.role.fix', { model: i.suggestion.model }) : i18n.t('panel:errors.role.fixManual'),
  });
}

export function chatModelIssue(s: Pick<Settings, 'providers' | 'roles'>): ModelIssueView | null {
  const [i] = issuesOf(s);
  if (!i) return null;
  const v: ModelIssueView = { role: i.role as ModelIssueView['role'], model: i.binding.model, text: describeModelIssue(i) };
  if (i.suggestion) v.fixModel = i.suggestion.model;
  return v;
}

/** Applies every suggested fix; vision goes back to "same as orchestrator" when that one now sees images. */
export function fixChatModelIssues(store: SettingsStore): boolean {
  const { settings, update } = store.getState();
  const issues = issuesOf(settings).filter((i) => i.suggestion);
  if (!issues.length) return false;
  const orchFixed = issues.some((i) => i.role === 'orchestrator');
  const patch: Record<string, unknown> = {};
  for (const i of issues) {
    const cur = settings.roles[i.role] as ModelBinding | null;
    patch[i.role] = i.role === 'vision' && orchFixed ? null : { ...(cur ?? {}), ...i.suggestion };
  }
  update({ roles: patch as Partial<RoleSettings> });
  return true;
}

/** Safety refusals worded by the core for the model; the panel shows the user a translated sentence. */
const BLOCKED: Array<[RegExp, string]> = [
  [/^The app "(?<app>[^"]+)" is on the user's block list/, 'blockList'],
  [/^The app "(?<app>[^"]+)" is not on the user's allow list/, 'allowList'],
  [/^The target is an OpenDive window/, 'self'],
  [/^The target app could not be identified/, 'unknownApp'],
  [/^Step limit reached \((?<n>\d+) steps\)/, 'stepLimit'],
  [/^(?<tool>\w+) is not allowed in (?<mode>\w+) mode/, 'mode'],
  [/^Session budget reached \(\$(?<spent>[\d.]+) of \$(?<cap>[\d.]+)\)/, 'sessionBudget'],
  [/^Daily budget reached \(\$(?<spent>[\d.]+) of \$(?<cap>[\d.]+)\)/, 'dailyBudget'],
];

/** Translated copy of a `blocked` event (known core reasons only; anything else is shown as given). */
export function localizeBlocked(e: AgentEvent): AgentEvent {
  if (e.type !== 'blocked') return e;
  for (const [re, key] of BLOCKED) {
    const m = re.exec(e.reason);
    if (!m) continue;
    const g: Record<string, string> = { ...(m.groups ?? {}) };
    // amounts in the language's number format (the translation places the currency sign)
    for (const k of ['spent', 'cap'] as const) {
      const n = g[k] !== undefined ? Number(g[k]) : NaN;
      if (Number.isFinite(n)) g[k] = fmtNumber(n, { minimumFractionDigits: 2, maximumFractionDigits: n > 0 && n < 0.01 ? 4 : 2 });
    }
    return { ...e, reason: i18n.t(`panel:blockedReason.${key}`, g) };
  }
  return e;
}

/** Translated copy of an `error` (or `blocked`) event (other events are returned unchanged). */
export function localizeAgentError(e: AgentEvent): AgentEvent {
  if (e.type === 'blocked') return localizeBlocked(e);
  if (e.type !== 'error' || !e.code) return e;
  const p = e.params ?? {};
  if (e.code === 'role.incompatible') {
    // The full explanation (what is wrong, which model to use) lives in the model-issue banner above the
    // composer, with its one-click fix. The error card stays short and points to it, so the same text is
    // never shown twice.
    const text = i18n.t(`panel:errors.roleRefused.${roleKey(p.role)}`, { model: p.model ?? '' });
    return { ...e, message: text };
  }
  const key = `panel:errors.${e.code}`;
  if (!i18n.exists(key)) return e;
  // A rejected key needs no provider text (it repeats the masked key and a URL): keep the card short.
  const detail = p.detail && e.code !== 'llm.invalid-key' ? i18n.t('panel:errors.detail', { detail: p.detail }) : '';
  const wait = p.retryAfter ? i18n.t('panel:errors.retryAfter', { s: p.retryAfter }) : '';
  // No provider name known: the sentence written for that case (`<key>_unnamed`: "The provider…"),
  // never a translated noun spliced in where the name would go.
  const unnamed = !p.provider && i18n.exists(`${key}_unnamed`);
  const text = i18n.t(unnamed ? `${key}_unnamed` : key, { ...p, provider: p.provider ?? '', model: p.model ?? '', status: p.status ?? '' });
  const prefix = e.message.startsWith('Vision model: ') ? `${i18n.t('panel:errors.visionPrefix')} ` : '';
  return { ...e, message: `${prefix}${text}${wait ? ` ${wait}` : ''}${detail ? ` ${detail}` : ''}` };
}
