import type { Settings } from '../contracts/settings';
import type { SkillFileEntry, SkillsFsApi } from '../contracts/platform';
import type { Skill, SkillDraft, SkillRegistry } from '../contracts/skills';
import { matchExplicitIn } from './match';
import { parseSkillMd, serializeSkill } from './parse';
import { resolveParams } from './params';
import { slugify } from './slug';

export interface SkillRegistryDeps {
  fs: SkillsFsApi;
  /** Read on every query, so toggling a skill in the settings applies without a reload. */
  getSettings: () => Pick<Settings, 'skills'>;
}

export function createSkillRegistry({ fs, getSettings }: SkillRegistryDeps): SkillRegistry {
  /** Parsed skills keyed by id; `enabled` is applied when read. */
  let cache = new Map<string, Skill>();

  const withEnabled = (s: Skill): Skill => ({
    ...s,
    enabled: !getSettings().skills.disabled.includes(s.id),
  });

  const fromEntry = (e: SkillFileEntry): Skill => {
    const skill = parseSkillMd(e.id, e.skillMd, e.source);
    skill.resources = [...e.resources];
    return skill;
  };

  /** User skills first, then built-ins; alphabetical inside each group. */
  const ordered = (): Skill[] =>
    [...cache.values()]
      .sort((a, b) => (a.source === b.source ? a.id.localeCompare(b.id) : a.source === 'user' ? -1 : 1))
      .map(withEnabled);

  const requireSkill = (id: string): Skill => {
    const s = cache.get(id);
    if (!s) throw new Error(`Unknown skill "${id}"`);
    return s;
  };

  const reload = async (): Promise<void> => {
      const next = new Map<string, Skill>();
      for (const entry of await fs.list()) {
        const skill = fromEntry(entry);
        const existing = next.get(skill.id);
        // A user skill overrides a built-in with the same id; between equals the first one wins.
        if (existing && !(existing.source === 'builtin' && skill.source === 'user')) {
          existing.warnings.push(`another skill folder normalises to the same id "${skill.id}", ignored`);
          continue;
        }
        next.set(skill.id, skill);
      }
      cache = next;
  };

  return {
    reload,

    all: ordered,

    get(id) {
      const s = cache.get(id);
      return s ? withEnabled(s) : undefined;
    },

    matchExplicit(utterance) {
      return matchExplicitIn(ordered().filter((s) => s.enabled), utterance);
    },

    catalog() {
      return ordered()
        .filter((s) => s.enabled)
        .map(({ id, name, description, params }) => ({ id, name, description, params }));
    },

    resolveParams,

    parse(id, skillMd, source = 'user') {
      return withEnabled(parseSkillMd(id, skillMd, source));
    },

    serialize: serializeSkill,

    async save(draft: SkillDraft) {
      let id: string;
      if (draft.id) {
        // Explicit id = edit (or override a built-in): overwrite.
        id = slugify(draft.id);
      } else {
        const base = slugify(draft.name);
        id = base;
        for (let n = 2; cache.has(id); n++) id = `${base.slice(0, 60)}-${n}`;
      }
      const entry = await fs.write(id, serializeSkill(draft));
      const skill = fromEntry({ ...entry, id: entry.id || id });
      cache.set(skill.id, skill);
      return withEnabled(skill);
    },

    async remove(id) {
      await fs.delete(id);
      await reload();
    },

    async readResource(id, relPath) {
      const parts = relPath.split(/[\\/]/);
      if (relPath === '' || relPath.startsWith('/') || /^[A-Za-z]:/.test(relPath) || parts.includes('..')) {
        throw new Error(`Invalid resource path "${relPath}"`);
      }
      requireSkill(id);
      return fs.readResource(id, relPath);
    },
  };
}
