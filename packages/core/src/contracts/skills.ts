/**
 * Skills = user-defined workflows. On disk: `<skills dir>/<id>/SKILL.md` (+ optional resources),
 * Markdown with YAML front matter, compatible with the open "Agent Skills" format
 * (`name`, `description`) and extended with OpenDive fields under the same front matter.
 *
 * ---
 * name: weekly-report
 * description: Builds the weekly sales report from the CRM export
 * triggers: ["weekly report", "/report"]
 * params:
 *   - name: week
 *     description: Which week?
 *     required: false
 *     default: last week
 * models:
 *   orchestrator: { provider: deepseek, model: deepseek-reasoner }
 * apps: [excel, chrome]
 * autonomy: confirm-sensitive
 * hotkey: Ctrl+Alt+R
 * ---
 * 1. Open the CRM in Chrome …
 */
import type { ModelBinding } from './settings';

export interface SkillParam {
  name: string;
  description?: string;
  required: boolean;
  default?: string;
  choices?: string[];
}

export type SkillAutonomy = 'guide' | 'confirm-each' | 'confirm-sensitive' | 'autonomous';

export interface Skill {
  /** Folder name; [a-z0-9-]+ */
  id: string;
  name: string;
  description: string;
  /** Phrases or "/commands" that select the skill explicitly. */
  triggers: string[];
  params: SkillParam[];
  models?: { orchestrator?: ModelBinding; vision?: ModelBinding; fast?: ModelBinding };
  /** If set, the agent may only act inside these apps while the skill runs. */
  apps?: string[];
  autonomy?: SkillAutonomy;
  hotkey?: string;
  /** Markdown instructions (front matter removed). */
  body: string;
  /** Relative paths of bundled files the agent may read on demand. */
  resources: string[];
  source: 'user' | 'builtin';
  enabled: boolean;
  /** Parse problems that did not prevent loading. */
  warnings: string[];
}

export interface SkillMatch {
  skill: Skill;
  /** explicit = trigger / slash command / hotkey; suggested = picked from the description by the model. */
  how: 'explicit' | 'suggested';
  /** Params already extracted from the utterance. */
  params: Record<string, string>;
  /** Required params still missing → the agent asks the user. */
  missing: SkillParam[];
}

/** What the editor / "make it a skill" flow hands over to be written as SKILL.md. */
export type SkillDraft = Pick<Skill, 'name' | 'description' | 'body'> &
  Partial<Pick<Skill, 'id' | 'triggers' | 'params' | 'models' | 'apps' | 'autonomy' | 'hotkey'>>;

/** Implemented in ../skills; consumed by the agent loop and the UI. */
export interface SkillRegistry {
  /** Re-read the skills folders. */
  reload(): Promise<void>;
  all(): Skill[];
  get(id: string): Skill | undefined;
  /** Cheap, no LLM: trigger phrase or "/command args". Only enabled skills. */
  matchExplicit(utterance: string): SkillMatch | null;
  /** Compact list put in the system prompt so the orchestrator can pick one with the `use_skill` tool. */
  catalog(): Array<Pick<Skill, 'id' | 'name' | 'description' | 'params'>>;
  /** Apply defaults and report required params that are still missing. */
  resolveParams(skill: Skill, given: Record<string, string>): { params: Record<string, string>; missing: SkillParam[] };
  parse(id: string, skillMd: string, source?: Skill['source']): Skill;
  serialize(draft: SkillDraft): string;
  save(draft: SkillDraft): Promise<Skill>;
  remove(id: string): Promise<void>;
  readResource(id: string, relPath: string): Promise<string>;
}
