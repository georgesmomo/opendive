import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SkillFileEntry, SkillsFsApi } from '../../src/contracts/platform';
import { defaultSettings } from '../../src/settings';
import { createSkillRegistry, parseSkillMd, serializeSkill } from '../../src/skills';

const SKILLS_DIR = resolve(__dirname, '../../../../skills');

function loadEntries(): SkillFileEntry[] {
  return readdirSync(SKILLS_DIR)
    .filter((d) => statSync(join(SKILLS_DIR, d)).isDirectory())
    .map((id) => ({
      id,
      path: join(SKILLS_DIR, id),
      skillMd: readFileSync(join(SKILLS_DIR, id, 'SKILL.md'), 'utf8'),
      resources: readdirSync(join(SKILLS_DIR, id)).filter((f) => f !== 'SKILL.md'),
      source: 'builtin' as const,
    }));
}

/** In-memory SkillsFsApi serving the built-in folder. */
function memoryFs(entries: SkillFileEntry[]): SkillsFsApi {
  return {
    list: async () => entries,
    write: async () => { throw new Error('read-only'); },
    delete: async () => { throw new Error('read-only'); },
    readResource: async () => '',
    import: async () => [],
    userDir: async () => '/nowhere',
  };
}

describe('built-in skills', () => {
  const entries = loadEntries();

  it('ships the documented set', () => {
    expect(entries.map((e) => e.id).sort()).toEqual([
      'draft-email', 'explain-screen', 'fill-form-from-clipboard', 'meeting-notes', 'rename-files', 'show-me-how',
    ]);
  });

  it('all parse without warnings through the registry', async () => {
    const registry = createSkillRegistry({ fs: memoryFs(entries), getSettings: defaultSettings });
    await registry.reload();
    expect(registry.all()).toHaveLength(entries.length);
    for (const s of registry.all()) {
      expect(s.warnings, s.id).toEqual([]);
      expect(s.source).toBe('builtin');
      expect(s.enabled).toBe(true);
    }
  });

  for (const e of entries) {
    describe(e.id, () => {
      const s = parseSkillMd(e.id, e.skillMd, 'builtin');

      it('is well formed', () => {
        expect(s.id).toBe(e.id);
        expect(s.name.length).toBeGreaterThan(2);
        expect(s.description.length).toBeGreaterThan(20);
        expect(s.autonomy).toBeDefined();
        expect(s.body.length).toBeGreaterThan(400);
        expect(s.triggers.some((t) => t.startsWith('/'))).toBe(true);
        // English and French phrases.
        expect(s.triggers.filter((t) => !t.startsWith('/')).length).toBeGreaterThanOrEqual(4);
        expect(s.triggers.some((t) => /[éèàçù]|montre|explique|rédige|remplis|renomm|prends|guide/i.test(t))).toBe(true);
      });

      it('mentions every parameter in its instructions', () => {
        for (const p of s.params) expect(s.body, p.name).toContain(`\`${p.name}\``);
      });

      it('round-trips through serialize / parse', () => {
        const again = parseSkillMd(e.id, serializeSkill(s), 'builtin');
        expect(again).toEqual(s);
      });

      it('has sound parameters', () => {
        for (const p of s.params) {
          if (p.choices && p.default !== undefined) expect(p.choices).toContain(p.default);
        }
      });
    });
  }

  it('every built-in trigger is reachable by explicit matching, with no collision', async () => {
    const registry = createSkillRegistry({ fs: memoryFs(entries), getSettings: defaultSettings });
    await registry.reload();
    for (const s of registry.all()) {
      for (const t of s.triggers) {
        const utterance = t.startsWith('/') ? t : `please ${t} thing`;
        expect(registry.matchExplicit(utterance)?.skill.id, `${s.id}: ${t}`).toBe(s.id);
      }
    }
  });
});
