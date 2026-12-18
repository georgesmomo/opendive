import type { Skill, SkillParam } from '../contracts/skills';

function lookup(given: Record<string, string>, name: string): string | undefined {
  if (name in given) return given[name];
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(given)) if (k.toLowerCase() === lower) return v;
  return undefined;
}

function inChoices(p: SkillParam, value: string): string | undefined {
  if (!p.choices || p.choices.length === 0) return value;
  const v = value.trim().toLowerCase();
  return p.choices.find((c) => c.trim().toLowerCase() === v);
}

/**
 * Fill parameters: given value, else default. Values outside `choices` are rejected (case-insensitive
 * match, returned in the choice's spelling). A required parameter without a usable value is reported
 * in `missing`; an optional one is simply left out. Undeclared names in `given` are dropped.
 */
export function resolveParams(skill: Pick<Skill, 'params'>, given: Record<string, string>): { params: Record<string, string>; missing: SkillParam[] } {
  const params: Record<string, string> = {};
  const missing: SkillParam[] = [];
  for (const p of skill.params) {
    const raw = lookup(given, p.name)?.trim();
    let value: string | undefined;
    if (raw) value = inChoices(p, raw);
    if (value === undefined && p.default !== undefined && p.default !== '') value = inChoices(p, p.default) ?? p.default;
    if (value !== undefined) params[p.name] = value;
    else if (p.required) missing.push(p);
  }
  return { params, missing };
}
