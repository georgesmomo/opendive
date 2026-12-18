/**
 * SKILL.md <-> Skill. Tolerant by design: anything odd becomes a `warning`, nothing throws.
 * Plain Agent Skills files (front matter with only `name` and `description`) are valid input.
 */
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { ModelBinding, ReasoningEffort } from '../contracts/settings';
import type { Skill, SkillAutonomy, SkillDraft, SkillParam } from '../contracts/skills';
import { slugify } from './slug';

const AUTONOMY: readonly SkillAutonomy[] = ['guide', 'confirm-each', 'confirm-sensitive', 'autonomous'];
const EFFORT: readonly ReasoningEffort[] = ['none', 'low', 'medium', 'high'];
const MODEL_ROLES = ['orchestrator', 'vision', 'fast'] as const;
const KNOWN_KEYS = new Set(['name', 'description', 'triggers', 'params', 'models', 'apps', 'autonomy', 'hotkey']);
/** Open Agent Skills fields we do not use but must not complain about. */
const IGNORED_KEYS = new Set(['license', 'compatibility', 'metadata', 'allowed-tools', 'version']);

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function scalar(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return undefined;
}

export function splitFrontMatter(text: string): { yaml: string | null; body: string; unterminated: boolean } {
  const t = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^\s*\n/, '');
  if (!/^---[ \t]*(\n|$)/.test(t)) return { yaml: null, body: t, unterminated: false };
  const m = /^---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/.exec(t);
  if (!m) return { yaml: null, body: t, unterminated: true };
  return { yaml: m[1] ?? '', body: t.slice(m[0].length), unterminated: false };
}

/** When the YAML is broken (typically an unquoted colon in `description`), salvage the two core fields. */
function salvage(yamlText: string): Obj {
  const out: Obj = {};
  for (const key of ['name', 'description']) {
    const m = new RegExp(`^${key}:[ \\t]*(.+)$`, 'm').exec(yamlText);
    if (m?.[1]) out[key] = m[1].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

function strList(v: unknown, field: string, warnings: string[], lower = false): string[] {
  if (v === undefined || v === null) return [];
  const items = Array.isArray(v) ? v : [v];
  const out: string[] = [];
  for (const item of items) {
    const s = scalar(item)?.trim();
    if (s === undefined) {
      warnings.push(`${field}: entry ${JSON.stringify(item)} is not text, ignored`);
      continue;
    }
    if (s === '') continue;
    const val = lower ? s.toLowerCase() : s;
    if (!out.includes(val)) out.push(val);
  }
  return out;
}

function parseParam(name: string, raw: unknown, warnings: string[]): SkillParam | null {
  const p: SkillParam = { name, required: false };
  if (raw === null || raw === undefined) return p;
  if (typeof raw === 'string') {
    p.description = raw;
    return p;
  }
  if (!isObj(raw)) {
    warnings.push(`params.${name}: expected a mapping, ignored`);
    return null;
  }
  const d = scalar(raw.description);
  if (d !== undefined) p.description = d;
  if (raw.required !== undefined) {
    if (typeof raw.required === 'boolean') p.required = raw.required;
    else if (raw.required === 'true' || raw.required === 'false') p.required = raw.required === 'true';
    else warnings.push(`params.${name}.required: expected true or false, assuming false`);
  }
  const def = scalar(raw.default);
  if (def !== undefined) p.default = def;
  else if (raw.default !== undefined && raw.default !== null) warnings.push(`params.${name}.default: expected text, ignored`);
  if (raw.choices !== undefined) {
    const choices = strList(raw.choices, `params.${name}.choices`, warnings);
    if (choices.length > 0) p.choices = choices;
  }
  if (p.choices && p.default !== undefined && !p.choices.includes(p.default)) {
    warnings.push(`params.${name}.default: "${p.default}" is not one of the choices`);
  }
  for (const k of Object.keys(raw)) {
    if (!['name', 'description', 'required', 'default', 'choices'].includes(k)) warnings.push(`params.${name}.${k}: unknown field ignored`);
  }
  return p;
}

function parseParams(v: unknown, warnings: string[]): SkillParam[] {
  if (v === undefined || v === null) return [];
  const out: SkillParam[] = [];
  const add = (p: SkillParam | null) => {
    if (!p) return;
    if (out.some((o) => o.name === p.name)) warnings.push(`params: duplicate "${p.name}" ignored`);
    else out.push(p);
  };
  const checkName = (n: string): boolean => {
    if (/^[A-Za-z_][\w-]*$/.test(n)) return true;
    warnings.push(`params: "${n}" is not a valid parameter name (letters, digits, _ and -), ignored`);
    return false;
  };
  if (Array.isArray(v)) {
    for (const item of v) {
      if (typeof item === 'string') {
        if (checkName(item.trim())) add({ name: item.trim(), required: false });
      } else if (isObj(item) && scalar(item.name)?.trim()) {
        const name = (scalar(item.name) as string).trim();
        if (checkName(name)) add(parseParam(name, item, warnings));
      } else {
        warnings.push('params: entry without a name ignored');
      }
    }
  } else if (isObj(v)) {
    for (const [name, raw] of Object.entries(v)) if (checkName(name)) add(parseParam(name, raw, warnings));
  } else {
    warnings.push('params: expected a list, ignored');
  }
  return out;
}

function parseBinding(role: string, raw: unknown, warnings: string[]): ModelBinding | null {
  if (!isObj(raw)) {
    warnings.push(`models.${role}: expected { provider, model }, ignored`);
    return null;
  }
  const providerId = scalar(raw.provider ?? raw.providerId)?.trim();
  const model = scalar(raw.model)?.trim();
  if (!providerId || !model) {
    warnings.push(`models.${role}: needs both "provider" and "model", ignored`);
    return null;
  }
  const b: ModelBinding = { providerId, model };
  if (raw.temperature !== undefined) {
    if (typeof raw.temperature === 'number') b.temperature = raw.temperature;
    else warnings.push(`models.${role}.temperature: expected a number, ignored`);
  }
  if (raw.reasoningEffort !== undefined) {
    if (EFFORT.includes(raw.reasoningEffort as ReasoningEffort)) b.reasoningEffort = raw.reasoningEffort as ReasoningEffort;
    else warnings.push(`models.${role}.reasoningEffort: expected none, low, medium or high, ignored`);
  }
  if (raw.maxOutputTokens !== undefined) {
    if (typeof raw.maxOutputTokens === 'number' && raw.maxOutputTokens > 0) b.maxOutputTokens = Math.floor(raw.maxOutputTokens);
    else warnings.push(`models.${role}.maxOutputTokens: expected a positive number, ignored`);
  }
  return b;
}

function parseModels(v: unknown, warnings: string[]): Skill['models'] {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) {
    warnings.push('models: expected a mapping of role to { provider, model }, ignored');
    return undefined;
  }
  const out: NonNullable<Skill['models']> = {};
  for (const [role, raw] of Object.entries(v)) {
    if (!(MODEL_ROLES as readonly string[]).includes(role)) {
      warnings.push(`models.${role}: unknown role (use orchestrator, vision or fast), ignored`);
      continue;
    }
    const b = parseBinding(role, raw, warnings);
    if (b) out[role as (typeof MODEL_ROLES)[number]] = b;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function firstHeading(body: string): string | undefined {
  return /^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/m.exec(body)?.[1]?.trim();
}

function firstParagraphLine(body: string): string | undefined {
  for (const line of body.split('\n')) {
    const l = line.trim();
    if (l && !l.startsWith('#') && !l.startsWith('---')) return l.length > 200 ? `${l.slice(0, 197)}...` : l;
  }
  return undefined;
}

/**
 * Parse the text of a SKILL.md. `id` is the folder name (normalised to `[a-z0-9-]+`).
 * `resources` is left empty: the caller (registry) knows the folder content.
 */
export function parseSkillMd(id: string, text: string, source: Skill['source'] = 'user'): Skill {
  const warnings: string[] = [];
  const normId = slugify(id);
  if (normId !== id) warnings.push(`id "${id}" normalised to "${normId}"`);

  const { yaml, body: rawBody, unterminated } = splitFrontMatter(String(text ?? ''));
  const body = rawBody.trim();
  let fm: Obj = {};

  if (unterminated) {
    warnings.push('front matter is not closed with a "---" line, treated as plain text');
  } else if (yaml === null) {
    warnings.push('no front matter: name and description were guessed from the text');
  } else if (yaml.trim() !== '') {
    try {
      const parsed: unknown = parseYaml(yaml);
      if (isObj(parsed)) fm = parsed;
      else warnings.push('front matter is not a mapping, ignored');
    } catch (e) {
      const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
      warnings.push(`front matter is not valid YAML (${msg}); only name and description were recovered`);
      fm = salvage(yaml);
    }
  }

  let name = scalar(fm.name)?.trim();
  if (fm.name !== undefined && name === undefined) warnings.push('name: expected text, ignored');
  if (!name) {
    name = firstHeading(body) ?? normId;
    if (yaml !== null) warnings.push('missing "name", using the first heading or the folder name');
  }
  let description = scalar(fm.description)?.trim();
  if (fm.description !== undefined && description === undefined) warnings.push('description: expected text, ignored');
  if (!description) {
    description = yaml === null ? firstParagraphLine(body) ?? '' : '';
    if (yaml !== null) warnings.push('missing "description": the agent cannot pick this skill on its own');
  }

  for (const k of Object.keys(fm)) {
    if (!KNOWN_KEYS.has(k) && !IGNORED_KEYS.has(k)) warnings.push(`unknown front matter key "${k}" ignored`);
  }

  const skill: Skill = {
    id: normId,
    name,
    description,
    triggers: strList(fm.triggers, 'triggers', warnings),
    params: parseParams(fm.params, warnings),
    body,
    resources: [],
    source,
    enabled: true,
    warnings,
  };
  const models = parseModels(fm.models, warnings);
  if (models) skill.models = models;
  const apps = strList(fm.apps, 'apps', warnings, true);
  if (apps.length > 0) skill.apps = apps;
  if (fm.autonomy !== undefined) {
    if (AUTONOMY.includes(fm.autonomy as SkillAutonomy)) skill.autonomy = fm.autonomy as SkillAutonomy;
    else warnings.push(`autonomy: "${String(fm.autonomy)}" is not one of ${AUTONOMY.join(', ')}, ignored`);
  }
  const hotkey = scalar(fm.hotkey)?.trim();
  if (hotkey) skill.hotkey = hotkey;
  else if (fm.hotkey !== undefined && fm.hotkey !== null && fm.hotkey !== '') warnings.push('hotkey: expected text, ignored');
  return skill;
}

function serializeBinding(b: ModelBinding): Obj {
  const o: Obj = { provider: b.providerId, model: b.model };
  if (b.temperature !== undefined) o.temperature = b.temperature;
  if (b.reasoningEffort !== undefined) o.reasoningEffort = b.reasoningEffort;
  if (b.maxOutputTokens !== undefined) o.maxOutputTokens = b.maxOutputTokens;
  return o;
}

/** Draft -> SKILL.md text. `parseSkillMd(id, serializeSkill(d))` gives back the same fields. */
export function serializeSkill(draft: SkillDraft): string {
  const fm: Obj = { name: draft.name, description: draft.description };
  if (draft.triggers && draft.triggers.length > 0) fm.triggers = draft.triggers;
  if (draft.params && draft.params.length > 0) {
    fm.params = draft.params.map((p) => {
      const o: Obj = { name: p.name };
      if (p.description) o.description = p.description;
      o.required = p.required;
      if (p.default !== undefined) o.default = p.default;
      if (p.choices && p.choices.length > 0) o.choices = p.choices;
      return o;
    });
  }
  if (draft.models) {
    const m: Obj = {};
    for (const role of MODEL_ROLES) {
      const b = draft.models[role];
      if (b) m[role] = serializeBinding(b);
    }
    if (Object.keys(m).length > 0) fm.models = m;
  }
  if (draft.apps && draft.apps.length > 0) fm.apps = draft.apps;
  if (draft.autonomy) fm.autonomy = draft.autonomy;
  if (draft.hotkey) fm.hotkey = draft.hotkey;
  const yaml = stringifyYaml(fm, { lineWidth: 0 });
  const body = (draft.body ?? '').replace(/\r\n?/g, '\n').trim();
  return `---\n${yaml}---\n\n${body}${body ? '\n' : ''}`;
}
