/** Pure helpers of the composer: `/skill` autocomplete with param hints, and input-history recall. */
import type { Skill, SkillParam } from '@opendive/core';

export interface SlashSuggestion {
  skill: Skill;
  /** What gets inserted, e.g. `/email`. */
  command: string;
  params: SkillParam[];
}

/** The slash command a skill is invoked with: its first `/trigger`, else `/<id>`. */
export function skillCommand(skill: Skill): string {
  return skill.triggers.find((t) => t.trim().startsWith('/'))?.trim() ?? `/${skill.id}`;
}

/** `/em` -> `em`; `null` when the text is not a (still being typed) slash command. */
export function slashQuery(text: string): string | null {
  const m = /^\/([^\s/]*)$/.exec(text);
  return m ? (m[1] as string).toLowerCase() : null;
}

export function suggestSkills(text: string, skills: readonly Skill[], limit = 6): SlashSuggestion[] {
  const q = slashQuery(text);
  if (q === null) return [];
  const scored: Array<{ s: SlashSuggestion; rank: number }> = [];
  for (const skill of skills) {
    if (!skill.enabled) continue;
    const command = skillCommand(skill);
    const names = [skill.id, command.slice(1), skill.name].map((n) => n.toLowerCase());
    let rank = -1;
    if (q === '') rank = 3;
    else if (names.slice(0, 2).some((n) => n.startsWith(q))) rank = 0;
    else if (names[2]!.startsWith(q)) rank = 1;
    else if (names.some((n) => n.includes(q)) || skill.description.toLowerCase().includes(q)) rank = 2;
    if (rank >= 0) scored.push({ s: { skill, command, params: skill.params }, rank });
  }
  scored.sort((a, b) => a.rank - b.rank || a.s.command.localeCompare(b.s.command));
  return scored.slice(0, limit).map((x) => x.s);
}

/** Text of the composer once a suggestion is accepted. */
export const applySuggestion = (s: SlashSuggestion): string => `${s.command} `;

/** After `/email ` was typed: the parameters the user can still give. */
export function paramHint(text: string, skills: readonly Skill[]): { skill: Skill; command: string; params: SkillParam[] } | null {
  const m = /^(\/[^\s]+)\s/.exec(text);
  if (!m) return null;
  const cmd = (m[1] as string).toLowerCase();
  for (const skill of skills) {
    if (!skill.enabled) continue;
    const command = skillCommand(skill);
    if (command.toLowerCase() === cmd || `/${skill.id}` === cmd) {
      return skill.params.length ? { skill, command, params: skill.params } : null;
    }
  }
  return null;
}

/** `intent*` for required, `tone` for optional parameters. */
export const formatParam = (p: SkillParam): string => (p.required ? `${p.name}*` : p.name);

// ───────────────────────────── history recall ─────────────────────────────

/**
 * Shell-like recall. `index` is the position in `history` (oldest first) or `null` when not
 * browsing. Up from "not browsing" goes to the newest; Down from the newest leaves browsing.
 */
export function historyStep(history: readonly string[], index: number | null, dir: 'up' | 'down'): { index: number | null; text: string | null } {
  if (history.length === 0) return { index: null, text: null };
  if (dir === 'up') {
    const next = index === null ? history.length - 1 : Math.max(0, index - 1);
    return { index: next, text: history[next]! };
  }
  if (index === null) return { index: null, text: null };
  if (index >= history.length - 1) return { index: null, text: '' };
  return { index: index + 1, text: history[index + 1]! };
}

/** Distinct consecutive user messages, oldest first. */
export function userHistory(items: ReadonlyArray<{ kind: string; text?: string }>): string[] {
  const out: string[] = [];
  for (const it of items) {
    if (it.kind === 'user' && it.text && out[out.length - 1] !== it.text) out.push(it.text);
  }
  return out;
}
