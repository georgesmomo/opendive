/**
 * Explicit skill selection, no LLM: `/command args` or a trigger phrase inside the utterance.
 */
import type { Skill, SkillMatch, SkillParam } from '../contracts/skills';
import { resolveParams } from './params';
import { normalizePhrase } from './slug';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findParam(params: SkillParam[], name: string): SkillParam | undefined {
  const l = name.toLowerCase();
  return params.find((p) => p.name.toLowerCase() === l);
}

// ───────────────────────────── slash commands ─────────────────────────────

const ARG_TOKEN = /(?:([\p{L}_][\p{L}\p{N}_-]*)=)?(?:"([^"]*)"|'([^']*)'|“([^”]*)”|«([^»]*)»|(\S+))/gu;

/**
 * `key=value` (value may be quoted) fills the named parameter; everything else is positional text,
 * joined and given to the first parameter left unfilled.
 */
export function parseSlashArgs(rest: string, params: SkillParam[]): Record<string, string> {
  const out: Record<string, string> = {};
  const positional: string[] = [];
  for (const m of rest.matchAll(ARG_TOKEN)) {
    const [raw, key, q1, q2, q3, q4, bare] = m;
    const value = q1 ?? q2 ?? q3 ?? q4 ?? bare ?? '';
    const p = key ? findParam(params, key) : undefined;
    if (p) out[p.name] = value;
    else positional.push(key ? raw : value);
  }
  const text = positional.join(' ').trim();
  if (text) {
    const target = params.find((p) => !(p.name in out));
    if (target) out[target.name] = text;
  }
  return out;
}

function matchSlash(skills: Skill[], utterance: string): { skill: Skill; params: Record<string, string> } | null {
  const trimmed = utterance.trim();
  const m = /^(\/[^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!m) return null;
  const cmd = (m[1] as string).toLowerCase().replace(/[.,;:!?]+$/, '');
  const rest = m[2] ?? '';
  for (const skill of skills) {
    const hit = skill.id === cmd.slice(1) || skill.triggers.some((t) => t.startsWith('/') && t.trim().toLowerCase() === cmd);
    if (hit) return { skill, params: parseSlashArgs(rest, skill.params) };
  }
  return null;
}

// ───────────────────────────── trigger phrases ─────────────────────────────

/** Pull `name: value` / `name=value` pairs for declared parameters out of free text. */
export function extractKeyValues(utterance: string, params: SkillParam[]): Record<string, string> {
  if (params.length === 0) return {};
  const names = params.map((p) => escapeRegExp(p.name)).sort((a, b) => b.length - a.length);
  const re = new RegExp(`(?<![\\p{L}\\p{N}_-])(${names.join('|')})[ \\t]*[:=][ \\t]*`, 'giu');
  const hits = [...utterance.matchAll(re)];
  const out: Record<string, string> = {};
  hits.forEach((h, i) => {
    const start = (h.index ?? 0) + h[0].length;
    const end = hits[i + 1]?.index ?? utterance.length;
    let v = utterance.slice(start, end).trim();
    const q = /^(["'“«])([\s\S]*?)(["'”»])/.exec(v);
    v = q ? (q[2] as string) : v.replace(/[\s,;.]+$/, '');
    v = v.trim();
    const p = findParam(params, h[1] as string);
    if (p && v && !(p.name in out)) out[p.name] = v;
  });
  return out;
}

function matchPhrase(skills: Skill[], utterance: string): { skill: Skill; params: Record<string, string> } | null {
  const text = ` ${normalizePhrase(utterance)} `;
  if (text.trim() === '') return null;
  let best: { skill: Skill; len: number; words: number } | null = null;
  for (const skill of skills) {
    for (const t of skill.triggers) {
      if (t.trim().startsWith('/')) continue;
      const n = normalizePhrase(t);
      if (n === '' || !text.includes(` ${n} `)) continue;
      const cand = { skill, len: n.length, words: n.split(' ').length };
      // `skills` is ordered user-first, so on a tie the earlier skill stays.
      if (!best || cand.len > best.len || (cand.len === best.len && cand.words > best.words)) best = cand;
    }
  }
  return best ? { skill: best.skill, params: extractKeyValues(utterance, best.skill.params) } : null;
}

/**
 * `skills` must already be the *enabled* ones, ordered by priority (user skills first).
 * A leading `/command` only ever matches slash triggers or `/<id>`.
 */
export function matchExplicitIn(skills: Skill[], utterance: string): SkillMatch | null {
  const hit = utterance.trimStart().startsWith('/') ? matchSlash(skills, utterance) : matchPhrase(skills, utterance);
  if (!hit) return null;
  return {
    skill: hit.skill,
    how: 'explicit',
    params: hit.params,
    missing: resolveParams(hit.skill, hit.params).missing,
  };
}
