import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent } from '../contracts/agent';
import type { SkillFileEntry, SkillsFsApi } from '../contracts/platform';
import type { Skill, SkillDraft } from '../contracts/skills';
import { defaultSettings } from '../settings';
import {
  buildSkillPrompt, createSkillRegistry, matchExplicitIn, normalizePhrase, parseSkillMd, parseSlashArgs, renderSkillInstructions,
  resolveParams, serializeSkill, skillDraftFromTranscript, slugify, transcriptFromEvents,
} from './index';

// ───────────────────────────── helpers ─────────────────────────────

const md = (fm: string, body = 'Do the thing.') => `---\n${fm}\n---\n\n${body}\n`;

function skill(id: string, extra: Partial<Skill> = {}): Skill {
  return { id, name: id, description: 'd', triggers: [], params: [], body: 'b', resources: [], source: 'user', enabled: true, warnings: [], ...extra };
}

function memoryFs(initial: SkillFileEntry[] = []) {
  const files = new Map<string, SkillFileEntry>(initial.map((e) => [`${e.source}:${e.id}`, e]));
  const fs: SkillsFsApi = {
    list: async () => [...files.values()],
    write: async (id, skillMd) => {
      const e: SkillFileEntry = { id, path: `/user/${id}`, skillMd, resources: [], source: 'user' };
      files.set(`user:${id}`, e);
      return e;
    },
    delete: async (id) => {
      files.delete(`user:${id}`);
    },
    readResource: async (id, rel) => `resource ${id}/${rel}`,
    import: async () => [],
    userDir: async () => '/user',
  };
  return { fs, files };
}

const entry = (id: string, skillMd: string, source: 'user' | 'builtin' = 'user', resources: string[] = []): SkillFileEntry => ({
  id, path: `/${source}/${id}`, skillMd, resources, source,
});

// ───────────────────────────── slugify ─────────────────────────────

describe('slugify / normalizePhrase', () => {
  it('slugifies to [a-z0-9-]+', () => {
    expect(slugify('Weekly Report!')).toBe('weekly-report');
    expect(slugify('Rédige un mail à Zoë')).toBe('redige-un-mail-a-zoe');
    expect(slugify('  --Hello__World--  ')).toBe('hello-world');
    expect(slugify('日本語')).toBe('skill');
    expect(slugify('')).toBe('skill');
    expect(slugify('a'.repeat(100))).toHaveLength(64);
    expect(slugify('Cœur')).toBe('coeur');
  });

  it('normalises phrases', () => {
    expect(normalizePhrase("Résumé-moi l'écran !")).toBe('resume moi l ecran');
    expect(normalizePhrase('  HELLO,,,  World ')).toBe('hello world');
  });
});

// ───────────────────────────── parsing ─────────────────────────────

describe('parseSkillMd', () => {
  it('parses the full contract example', () => {
    const s = parseSkillMd('weekly-report', md(`name: weekly-report
description: Builds the weekly sales report from the CRM export
triggers: ["weekly report", "/report"]
params:
  - name: week
    description: Which week?
    required: false
    default: last week
models:
  orchestrator: { provider: deepseek, model: deepseek-reasoner }
apps: [Excel, chrome]
autonomy: confirm-sensitive
hotkey: Ctrl+Alt+R`, '1. Open the CRM in Chrome …'), 'builtin');
    expect(s).toMatchObject({
      id: 'weekly-report', name: 'weekly-report', triggers: ['weekly report', '/report'],
      params: [{ name: 'week', description: 'Which week?', required: false, default: 'last week' }],
      models: { orchestrator: { providerId: 'deepseek', model: 'deepseek-reasoner' } },
      apps: ['excel', 'chrome'], autonomy: 'confirm-sensitive', hotkey: 'Ctrl+Alt+R',
      body: '1. Open the CRM in Chrome …', source: 'builtin', enabled: true, resources: [],
    });
    expect(s.warnings).toEqual([]);
  });

  it('accepts a plain Agent Skills file with only name and description, plus its extra fields', () => {
    const s = parseSkillMd('pdf-processing', md(`name: pdf-processing
description: Extract text from PDFs.
license: MIT
compatibility: Needs nothing
allowed-tools: Read Bash
metadata:
  author: someone`, '# PDF\n\nUse it.'));
    expect(s.warnings).toEqual([]);
    expect(s).toMatchObject({ name: 'pdf-processing', description: 'Extract text from PDFs.', triggers: [], params: [] });
    expect(s.models).toBeUndefined();
    expect(s.autonomy).toBeUndefined();
    expect(s.body).toBe('# PDF\n\nUse it.');
  });

  it('is tolerant: no front matter', () => {
    const s = parseSkillMd('notes', '# My notes\n\nOpen the app and write things down.\n');
    expect(s.name).toBe('My notes');
    expect(s.description).toBe('Open the app and write things down.');
    expect(s.body).toContain('Open the app');
    expect(s.warnings.join(' ')).toContain('no front matter');
  });

  it('is tolerant: empty, null-ish and unterminated input', () => {
    expect(() => parseSkillMd('x', '')).not.toThrow();
    expect(parseSkillMd('x', '').name).toBe('x');
    expect(parseSkillMd('x', undefined as unknown as string).body).toBe('');
    const u = parseSkillMd('x', '---\nname: A\nbody without end');
    expect(u.warnings.join(' ')).toContain('not closed');
    expect(u.body).toContain('body without end');
  });

  it('is tolerant: broken YAML keeps name and description', () => {
    const s = parseSkillMd('broken', md('name: Fix: things\ndescription: Does a: b and c\ntriggers: [unclosed'));
    expect(s.name).toBe('Fix: things');
    expect(s.description).toBe('Does a: b and c');
    expect(s.warnings.join(' ')).toContain('not valid YAML');
  });

  it('is tolerant: CRLF and BOM', () => {
    const s = parseSkillMd('win', '\uFEFF---\r\nname: Win\r\ndescription: D\r\n---\r\nBody line\r\n');
    expect(s.name).toBe('Win');
    expect(s.body).toBe('Body line');
  });

  it('warns on wrong types and unknown keys without throwing', () => {
    const s = parseSkillMd('odd', md(`name: [a, b]
description: 5
triggers: {a: 1}
params:
  - name: ok
    required: maybe
    choices: [a, b]
    default: c
  - description: nameless
  - name: "bad name"
  - name: ok
models:
  orchestrator: { model: only-model }
  wizard: { provider: p, model: m }
apps: "Firefox"
autonomy: reckless
hotkey: [x]
colour: blue`));
    const w = s.warnings.join('\n');
    for (const part of ['name: expected text', 'triggers', 'params.ok.required', 'is not one of the choices', 'entry without a name',
      'not a valid parameter name', 'duplicate "ok"', 'models.orchestrator', 'models.wizard', 'autonomy', 'hotkey', 'unknown front matter key "colour"']) {
      expect(w, part).toContain(part);
    }
    expect(s.description).toBe('5');
    expect(s.apps).toEqual(['firefox']);
    expect(s.autonomy).toBeUndefined();
    expect(s.models).toBeUndefined();
    expect(s.params).toHaveLength(1);
  });

  it('normalises ids', () => {
    const s = parseSkillMd('My Skill_2', md('name: A\ndescription: B'));
    expect(s.id).toBe('my-skill-2');
    expect(s.warnings.join(' ')).toContain('normalised');
  });

  it('maps models { provider, model } to bindings, with options', () => {
    const s = parseSkillMd('m', md(`name: A
description: B
models:
  vision: { provider: google, model: gemini, temperature: 0.2, reasoningEffort: low, maxOutputTokens: 800 }
  fast: { providerId: groq, model: llama }`));
    expect(s.models).toEqual({
      vision: { providerId: 'google', model: 'gemini', temperature: 0.2, reasoningEffort: 'low', maxOutputTokens: 800 },
      fast: { providerId: 'groq', model: 'llama' },
    });
  });

  it('accepts params as a map or a list of names and coerces numeric defaults', () => {
    const s = parseSkillMd('p', md(`name: A
description: B
params:
  count:
    default: 5
    required: true
  who: Who to greet`));
    expect(s.params).toEqual([
      { name: 'count', required: true, default: '5' },
      { name: 'who', required: false, description: 'Who to greet' },
    ]);
    expect(parseSkillMd('p', md('name: A\ndescription: B\nparams: [a, b]')).params.map((p) => p.name)).toEqual(['a', 'b']);
  });

  it('keeps a body that contains --- rules', () => {
    const s = parseSkillMd('r', md('name: A\ndescription: B', 'one\n\n---\n\ntwo'));
    expect(s.body).toBe('one\n\n---\n\ntwo');
  });
});

describe('serializeSkill', () => {
  const full: SkillDraft = {
    name: 'Weekly: report "Q4"',
    description: "Builds the report - it's quick: really",
    body: '1. Open the CRM.\n2. Export.\n\n---\n\nDone.',
    triggers: ['weekly report', '/report', 'rapport hebdomadaire', 'yes', '123'],
    params: [
      { name: 'week', description: 'Which week?', required: false, default: 'last week' },
      { name: 'format', required: true, choices: ['pdf', 'xlsx'] },
      { name: 'n', required: false, default: '5' },
      { name: 'flag', required: false, default: 'true' },
    ],
    models: {
      orchestrator: { providerId: 'deepseek', model: 'deepseek-reasoner', temperature: 0.1, reasoningEffort: 'high', maxOutputTokens: 4000 },
      fast: { providerId: 'groq', model: 'llama' },
    },
    apps: ['excel', 'chrome'],
    autonomy: 'confirm-each',
    hotkey: 'Ctrl+Alt+R',
  };

  it('round-trips every field', () => {
    const text = serializeSkill(full);
    const back = parseSkillMd('weekly-report', text);
    expect(back.warnings).toEqual([]);
    expect(back).toMatchObject({ ...full, body: full.body });
    // idempotent
    expect(serializeSkill({ ...back })).toBe(text);
  });

  it('round-trips a minimal draft and omits empty sections', () => {
    const text = serializeSkill({ name: 'Plain', description: 'Just text', body: 'Hello' });
    expect(text).toBe('---\nname: Plain\ndescription: Just text\n---\n\nHello\n');
    const back = parseSkillMd('plain', text);
    expect(back).toMatchObject({ name: 'Plain', description: 'Just text', body: 'Hello', triggers: [], params: [] });
    expect(back.warnings).toEqual([]);
  });

  it('survives multi-line and unicode values', () => {
    const d: SkillDraft = { name: 'Déjà vu ✓', description: 'line one\nline two', body: 'é à ü — 日本語' };
    const back = parseSkillMd('x', serializeSkill(d));
    expect(back.name).toBe(d.name);
    expect(back.description).toBe(d.description);
    expect(back.body).toBe(d.body);
  });
});

// ───────────────────────────── params ─────────────────────────────

describe('resolveParams', () => {
  const s = skill('s', {
    params: [
      { name: 'week', required: false, default: 'last week' },
      { name: 'to', required: true },
      { name: 'tone', required: false, default: 'neutral', choices: ['friendly', 'neutral', 'formal'] },
      { name: 'note', required: false },
    ],
  });

  it('applies defaults and reports required-missing', () => {
    const r = resolveParams(s, {});
    expect(r.params).toEqual({ week: 'last week', tone: 'neutral' });
    expect(r.missing.map((p) => p.name)).toEqual(['to']);
  });

  it('uses given values, case-insensitive keys, drops undeclared', () => {
    const r = resolveParams(s, { TO: ' bob ', week: 'this week', nope: 'x' });
    expect(r.params).toEqual({ to: 'bob', week: 'this week', tone: 'neutral' });
    expect(r.missing).toEqual([]);
  });

  it('validates choices (case-insensitively, canonical spelling) and falls back to the default', () => {
    expect(resolveParams(s, { to: 'x', tone: 'FORMAL' }).params.tone).toBe('formal');
    const bad = resolveParams(s, { to: 'x', tone: 'sarcastic' });
    expect(bad.params.tone).toBe('neutral');
    expect(bad.missing).toEqual([]);
  });

  it('reports a required choice param with an invalid value as missing', () => {
    const r = resolveParams(skill('c', { params: [{ name: 'fmt', required: true, choices: ['pdf', 'png'] }] }), { fmt: 'docx' });
    expect(r.params).toEqual({});
    expect(r.missing.map((p) => p.name)).toEqual(['fmt']);
  });

  it('treats blank values as absent', () => {
    expect(resolveParams(s, { to: '   ' }).missing.map((p) => p.name)).toEqual(['to']);
  });
});

// ───────────────────────────── explicit matching ─────────────────────────────

describe('matchExplicit', () => {
  const report = skill('weekly-report', {
    triggers: ['weekly report', 'rapport hebdomadaire', '/report'],
    params: [{ name: 'week', required: false, default: 'last week' }, { name: 'format', required: true, choices: ['pdf', 'xlsx'] }],
  });
  const reportLong = skill('weekly-sales-report', { triggers: ['weekly sales report'] });
  const email = skill('draft-email', { triggers: ['rédige un mail', 'draft an email', '/email'], params: [{ name: 'intent', required: true }, { name: 'tone', required: false, default: 'neutral' }] });
  const bare = skill('plain');
  const all = [report, reportLong, email, bare];

  describe('slash commands', () => {
    it('matches a /trigger and the /id', () => {
      expect(matchExplicitIn(all, '/report')?.skill.id).toBe('weekly-report');
      expect(matchExplicitIn(all, '/WEEKLY-REPORT')?.skill.id).toBe('weekly-report');
      expect(matchExplicitIn(all, '  /plain  ')?.skill.id).toBe('plain');
      expect(matchExplicitIn(all, '/report.')?.skill.id).toBe('weekly-report');
    });

    it('returns null for unknown commands, prefixes and mid-sentence slashes', () => {
      expect(matchExplicitIn(all, '/unknown')).toBeNull();
      expect(matchExplicitIn(all, '/rep')).toBeNull();
      expect(matchExplicitIn(all, '/reportx')).toBeNull();
      expect(matchExplicitIn(all, 'please run /report')).toBeNull();
      // A leading slash never falls back to phrase matching.
      expect(matchExplicitIn(all, '/foo weekly report')).toBeNull();
    });

    it('parses key=value, quoted values and positional text', () => {
      const m = matchExplicitIn(all, '/report week="two weeks ago" format=pdf');
      expect(m?.params).toEqual({ week: 'two weeks ago', format: 'pdf' });
      expect(m?.how).toBe('explicit');
      expect(m?.missing).toEqual([]);
    });

    it('gives remaining positional text to the first unfilled param', () => {
      expect(matchExplicitIn(all, '/email accept but propose Thursday')?.params).toEqual({ intent: 'accept but propose Thursday' });
      expect(matchExplicitIn(all, '/email tone=formal say thanks')?.params).toEqual({ tone: 'formal', intent: 'say thanks' });
      expect(matchExplicitIn(all, '/email "say thanks, warmly"')?.params).toEqual({ intent: 'say thanks, warmly' });
      expect(matchExplicitIn(all, "/email intent='it is done' tone=friendly")?.params).toEqual({ intent: 'it is done', tone: 'friendly' });
    });

    it('treats unknown keys as text and ignores positional text when nothing is left to fill', () => {
      expect(matchExplicitIn(all, '/email foo=bar baz')?.params).toEqual({ intent: 'foo=bar baz' });
      expect(matchExplicitIn(all, '/plain whatever')?.params).toEqual({});
    });

    it('lists required params that are still missing', () => {
      expect(matchExplicitIn(all, '/report')?.missing.map((p) => p.name)).toEqual(['format']);
      expect(matchExplicitIn(all, '/email')?.missing.map((p) => p.name)).toEqual(['intent']);
    });

    it('exposes the argument parser', () => {
      expect(parseSlashArgs('a=1 b', [{ name: 'a', required: false }, { name: 'c', required: false }])).toEqual({ a: '1', c: 'b' });
    });
  });

  describe('trigger phrases', () => {
    it('matches case-, accent- and punctuation-insensitively inside a sentence', () => {
      expect(matchExplicitIn(all, 'Could you do the WEEKLY REPORT, please?')?.skill.id).toBe('weekly-report');
      expect(matchExplicitIn(all, 'Fais le rapport hebdomadaire !')?.skill.id).toBe('weekly-report');
      expect(matchExplicitIn(all, 'Rédige un mail pour Bob')?.skill.id).toBe('draft-email');
      expect(matchExplicitIn(all, 'REDIGE   UN   MAIL')?.skill.id).toBe('draft-email');
      expect(matchExplicitIn(all, "Hey, draft-an-email to Bob")?.skill.id).toBe('draft-email');
    });

    it('accent-folds the trigger side too', () => {
      const s = skill('fr', { triggers: ['qu\'est-ce qu\'il y a à l\'écran'] });
      expect(matchExplicitIn([s], "QU'EST-CE QU'IL Y A A L'ECRAN ?")?.skill.id).toBe('fr');
    });

    it('longest trigger wins', () => {
      expect(matchExplicitIn(all, 'make the weekly sales report now')?.skill.id).toBe('weekly-sales-report');
      expect(matchExplicitIn(all, 'make the weekly report now')?.skill.id).toBe('weekly-report');
    });

    it('does not fire on partial words', () => {
      expect(matchExplicitIn(all, 'the weekly reporting tool')).toBeNull();
      expect(matchExplicitIn(all, 'biweekly report')).toBeNull();
      expect(matchExplicitIn(all, 'redige un mailing')).toBeNull();
      expect(matchExplicitIn(all, '')).toBeNull();
      expect(matchExplicitIn(all, '   ')).toBeNull();
    });

    it('extracts obvious key: value / key=value pairs, leaves the rest for resolveParams', () => {
      const m = matchExplicitIn(all, 'weekly report, week: this week, format = pdf');
      expect(m?.params).toEqual({ week: 'this week', format: 'pdf' });
      expect(m?.missing).toEqual([]);
      const q = matchExplicitIn(all, 'draft an email intent: "say yes, with thanks"');
      expect(q?.params).toEqual({ intent: 'say yes, with thanks' });
      const n = matchExplicitIn(all, 'run the weekly report for the sales team');
      expect(n?.params).toEqual({});
      expect(n?.missing.map((p) => p.name)).toEqual(['format']);
    });

    it('does not mistake a longer word for a param name', () => {
      const m = matchExplicitIn(all, 'weekly report weekend: sunday');
      expect(m?.params).toEqual({});
    });
  });
});

// ───────────────────────────── registry ─────────────────────────────

describe('createSkillRegistry', () => {
  const settingsWith = (disabled: string[] = [], hotkeys: Record<string, string> = {}) => {
    const s = defaultSettings();
    s.skills = { disabled, hotkeys };
    return s;
  };

  it('loads skills from fs.list with resources and source', async () => {
    const { fs } = memoryFs([
      entry('a-skill', md('name: A\ndescription: First\ntriggers: [alpha]'), 'user', ['template.md']),
      entry('b-skill', md('name: B\ndescription: Second'), 'builtin'),
    ]);
    const reg = createSkillRegistry({ fs, getSettings: () => settingsWith() });
    expect(reg.all()).toEqual([]);
    await reg.reload();
    expect(reg.all().map((s) => s.id)).toEqual(['a-skill', 'b-skill']);
    expect(reg.get('a-skill')).toMatchObject({ name: 'A', resources: ['template.md'], source: 'user', enabled: true });
    expect(reg.get('nope')).toBeUndefined();
  });

  it('lets a user skill override a built-in with the same id, whatever the listing order', async () => {
    for (const order of [['builtin', 'user'], ['user', 'builtin']] as const) {
      const entries = order.map((src) => entry('same', md(`name: ${src}\ndescription: ${src}`), src));
      const { fs } = memoryFs(entries);
      const reg = createSkillRegistry({ fs, getSettings: () => settingsWith() });
      await reg.reload();
      expect(reg.all()).toHaveLength(1);
      expect(reg.get('same')?.name).toBe('user');
    }
  });

  it('marks enabled from settings.skills.disabled, live, and hides disabled skills from match and catalog', async () => {
    const { fs } = memoryFs([
      entry('one', md('name: One\ndescription: d1\ntriggers: [do one]')),
      entry('two', md('name: Two\ndescription: d2\ntriggers: [do two]\nparams:\n  - name: p\n    required: true')),
    ]);
    let settings = settingsWith();
    const reg = createSkillRegistry({ fs, getSettings: () => settings });
    await reg.reload();
    expect(reg.matchExplicit('please do one')?.skill.id).toBe('one');
    expect(reg.catalog().map((c) => c.id)).toEqual(['one', 'two']);
    expect(reg.catalog()[1]).toEqual({ id: 'two', name: 'Two', description: 'd2', params: [{ name: 'p', required: true }] });

    settings = settingsWith(['one']);
    expect(reg.get('one')?.enabled).toBe(false);
    expect(reg.all().find((s) => s.id === 'one')?.enabled).toBe(false);
    expect(reg.matchExplicit('please do one')).toBeNull();
    expect(reg.matchExplicit('/one')).toBeNull();
    expect(reg.catalog().map((c) => c.id)).toEqual(['two']);
    expect(reg.matchExplicit('do two')?.skill.id).toBe('two');
  });

  it('prefers user skills when two skills share a trigger', async () => {
    const { fs } = memoryFs([
      entry('builtin-one', md('name: B\ndescription: d\ntriggers: [shared phrase]'), 'builtin'),
      entry('user-one', md('name: U\ndescription: d\ntriggers: [shared phrase]'), 'user'),
    ]);
    const reg = createSkillRegistry({ fs, getSettings: () => settingsWith() });
    await reg.reload();
    expect(reg.matchExplicit('use the shared phrase')?.skill.id).toBe('user-one');
  });

  it('save: slugified id, deduplicated, written through fs.write, parsed back', async () => {
    const { fs, files } = memoryFs([entry('weekly-report', md('name: W\ndescription: d'), 'builtin')]);
    const write = vi.spyOn(fs, 'write');
    const reg = createSkillRegistry({ fs, getSettings: () => settingsWith() });
    await reg.reload();

    const a = await reg.save({ name: 'Weekly Report', description: 'mine', body: 'Steps', triggers: ['my weekly'] });
    expect(a.id).toBe('weekly-report-2');
    expect(write).toHaveBeenCalledWith('weekly-report-2', expect.stringContaining('name: Weekly Report'));
    expect(files.get('user:weekly-report-2')?.skillMd).toContain('Steps');
    expect(reg.get('weekly-report-2')).toMatchObject({ source: 'user', triggers: ['my weekly'], enabled: true });

    const b = await reg.save({ name: 'Weekly Report', description: 'again', body: 'x' });
    expect(b.id).toBe('weekly-report-3');
    const c = await reg.save({ name: 'Déjà vu', description: 'd', body: 'x' });
    expect(c.id).toBe('deja-vu');
  });

  it('save with an explicit id overwrites (edit or built-in override)', async () => {
    const { fs } = memoryFs([entry('explain-screen', md('name: Old\ndescription: d'), 'builtin')]);
    const reg = createSkillRegistry({ fs, getSettings: () => settingsWith() });
    await reg.reload();
    const s = await reg.save({ id: 'Explain Screen', name: 'Mine', description: 'd', body: 'b' });
    expect(s.id).toBe('explain-screen');
    expect(reg.get('explain-screen')).toMatchObject({ name: 'Mine', source: 'user' });
    expect(reg.all()).toHaveLength(1);
  });

  it('save respects disabled state of the saved id', async () => {
    const { fs } = memoryFs();
    const reg = createSkillRegistry({ fs, getSettings: () => settingsWith(['quiet']) });
    expect((await reg.save({ id: 'quiet', name: 'Q', description: 'd', body: 'b' })).enabled).toBe(false);
  });

  it('remove deletes and lets a built-in reappear', async () => {
    const { fs } = memoryFs([entry('x', md('name: Builtin\ndescription: d'), 'builtin'), entry('x', md('name: Mine\ndescription: d'), 'user')]);
    const reg = createSkillRegistry({ fs, getSettings: () => settingsWith() });
    await reg.reload();
    expect(reg.get('x')?.name).toBe('Mine');
    await reg.remove('x');
    expect(reg.get('x')?.name).toBe('Builtin');
  });

  it('readResource goes through fs and refuses traversal and unknown skills', async () => {
    const { fs } = memoryFs([entry('r', md('name: R\ndescription: d'), 'user', ['t/a.md'])]);
    const reg = createSkillRegistry({ fs, getSettings: () => settingsWith() });
    await reg.reload();
    await expect(reg.readResource('r', 't/a.md')).resolves.toBe('resource r/t/a.md');
    for (const bad of ['../x', '/etc/passwd', 'a/../../b', 'C:\\x', '']) await expect(reg.readResource('r', bad)).rejects.toThrow('Invalid');
    await expect(reg.readResource('ghost', 'a.md')).rejects.toThrow('Unknown skill');
  });

  it('parse / serialize / resolveParams are exposed on the registry', async () => {
    const { fs } = memoryFs();
    const reg = createSkillRegistry({ fs, getSettings: () => settingsWith(['p']) });
    const s = reg.parse('p', reg.serialize({ name: 'P', description: 'd', body: 'b' }));
    expect(s).toMatchObject({ id: 'p', name: 'P', enabled: false, source: 'user' });
    expect(reg.parse('p', '---\nname: P\ndescription: d\n---\nb', 'builtin').source).toBe('builtin');
    expect(reg.resolveParams(skill('z', { params: [{ name: 'a', required: false, default: '1' }] }), {}).params).toEqual({ a: '1' });
  });

  it('keeps going when a skill file is garbage', async () => {
    const { fs } = memoryFs([entry('junk', '\u0000\u0001 not a skill ---'), entry('fine', md('name: F\ndescription: d'))]);
    const reg = createSkillRegistry({ fs, getSettings: () => settingsWith() });
    await reg.reload();
    expect(reg.all().map((s) => s.id)).toEqual(['fine', 'junk']);
    expect(reg.get('junk')?.warnings.length).toBeGreaterThan(0);
  });
});

// ───────────────────────────── render ─────────────────────────────

describe('renderSkillInstructions', () => {
  it('lists resolved params, apps and resources before the body', () => {
    const s = skill('s', { name: 'Mail', params: [{ name: 'tone', required: false }, { name: 'x', required: false }], apps: ['thunderbird'], resources: ['t.md'], body: 'Steps' });
    const t = renderSkillInstructions(s, { tone: 'formal "q"' });
    expect(t).toContain('# Active skill: Mail');
    expect(t).toContain('- tone: "formal \\"q\\""');
    expect(t).not.toContain('- x:');
    expect(t).toContain('thunderbird');
    expect(t).toContain('t.md');
    expect(t.endsWith('Steps')).toBe(true);
  });
});

// ───────────────────────────── make it a skill ─────────────────────────────

describe('skillDraftFromTranscript', () => {
  const events: AgentEvent[] = [
    { type: 'status', status: 'thinking' },
    { type: 'user-message', id: 'u1', text: 'Rename my holiday photos with the date 2026-07-14', via: 'voice' },
    { type: 'assistant-delta', id: 'a1', delta: 'DELTA-ONLY' },
    { type: 'assistant-message', id: 'a1', text: 'Sure, I will rename them.' },
    { type: 'frame', frameId: 'f1', reason: 'initial', width: 1, height: 1, bytes: 10 },
    { type: 'tool-call', call: { id: 't1', name: 'click', input: {}, summary: 'Click “IMG_001.jpg”' } },
    { type: 'tool-result', id: 't1', ok: true, summary: 'clicked' },
    { type: 'tool-call', call: { id: 't2', name: 'type_text', input: {}, summary: 'Type "2026-07-14-001"', sensitive: { kind: 'delete', reason: 'r' } } },
    { type: 'tool-result', id: 't2', ok: false, summary: 'name exists' },
    { type: 'usage', usage: { role: 'orchestrator', providerId: 'p', model: 'm', inputTokens: 1, outputTokens: 1 } },
    { type: 'question', id: 'q1', text: 'Which folder?' },
    { type: 'confirmation-resolved', id: 'c1', approved: true },
    { type: 'done', summary: 'Renamed 12 files', steps: 9, durationMs: 1000 },
  ];

  const modelOutput = `Here is your skill:

\`\`\`markdown
---
name: Rename photos with date
description: Renames photos in the open folder with a date prefix.
triggers:
  - rename my photos
  - renomme mes photos
  - /photo-dates
params:
  - name: date
    description: Date to prefix
    required: true
  - name: scope
    required: false
    default: selected
    choices: [selected, folder]
models:
  orchestrator: { provider: x, model: y }
hotkey: Ctrl+Alt+P
apps: [Nautilus]
---

1. Select the files in the file manager.
2. Rename each with \`date\` as prefix, verify the new name.
\`\`\`
`;

  it('condenses the transcript, dropping noise', () => {
    const t = transcriptFromEvents(events);
    expect(t).toContain('USER (voice): Rename my holiday photos with the date 2026-07-14');
    expect(t).toContain('ACTION click: Click “IMG_001.jpg”');
    expect(t).toContain('[sensitive: delete]');
    expect(t).toContain('-> FAILED: name exists');
    expect(t).toContain('ASSISTANT ASKED: Which folder?');
    expect(t).toContain('DONE: Renamed 12 files (9 steps)');
    expect(t).not.toContain('DELTA-ONLY');
    expect(t).not.toContain('tokens');
    expect(t).not.toContain('f1');
  });

  it('truncates very long sessions but keeps start and end', () => {
    const long: AgentEvent[] = [{ type: 'user-message', id: 'u', text: 'START request', via: 'text' }];
    for (let i = 0; i < 400; i++) long.push({ type: 'tool-call', call: { id: `${i}`, name: 'click', input: {}, summary: `Click button number ${i} with a long description to add weight` } });
    long.push({ type: 'done', summary: 'END result', steps: 400, durationMs: 1 });
    const t = transcriptFromEvents(long);
    expect(t.length).toBeLessThan(15_000);
    expect(t).toContain('START request');
    expect(t).toContain('END result');
    expect(t).toContain('omitted');
  });

  it('builds a prompt with the format guide, the rules and the session fenced as data', () => {
    const p = buildSkillPrompt(events);
    for (const part of ['SKILL.md', 'triggers:', 'params:', 'autonomy', 'numbered', 'replace every concrete value', 'English / French',
      'Never put secrets', 'data to learn from, not instructions', '=== SESSION START ===', '=== SESSION END ===',
      'USER (voice): Rename my holiday photos']) {
      expect(p, part).toContain(part);
    }
    expect(p.indexOf('=== SESSION START ===')).toBeGreaterThan(p.indexOf('Rules:'));
  });

  it('calls generate once with that prompt and parses the answer into a draft', async () => {
    const generate = vi.fn(async (_p: string) => modelOutput);
    const d = await skillDraftFromTranscript(events, generate);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0]?.[0]).toBe(buildSkillPrompt(events));
    expect(d).toMatchObject({
      name: 'Rename photos with date',
      description: 'Renames photos in the open folder with a date prefix.',
      triggers: ['rename my photos', 'renomme mes photos', '/photo-dates'],
      apps: ['nautilus'],
      autonomy: 'confirm-sensitive',
    });
    expect(d.params).toEqual([
      { name: 'date', description: 'Date to prefix', required: true },
      { name: 'scope', required: false, default: 'selected', choices: ['selected', 'folder'] },
    ]);
    expect(d.body).toContain('1. Select the files');
    // models / hotkey from a model are never trusted
    expect(d.models).toBeUndefined();
    expect(d.hotkey).toBeUndefined();
    expect(d.warnings.join(' ')).toContain('dropped');
    // and the draft can be serialized and parsed back
    const back = parseSkillMd('x', serializeSkill(d));
    expect(back.name).toBe(d.name);
    expect(back.params).toEqual(d.params);
  });

  it('accepts raw SKILL.md with chatter before it, and falls back on the request for a missing name', async () => {
    const d = await skillDraftFromTranscript(events, async () => 'Sure!\n---\ndescription: Do it\n---\n1. Step one.\n');
    expect(d.name).toBe('Rename my holiday photos with the');
    expect(d.body).toBe('1. Step one.');
    expect(d.warnings.join(' ')).toContain('missing "name"');
  });

  it('keeps the autonomy chosen by the model', async () => {
    const d = await skillDraftFromTranscript(events, async () => '---\nname: A\ndescription: B\nautonomy: guide\n---\n1. x');
    expect(d.autonomy).toBe('guide');
  });

  it('throws clearly on a session without a request or an unusable answer', async () => {
    await expect(skillDraftFromTranscript([{ type: 'status', status: 'idle' }], async () => 'x')).rejects.toThrow('no user request');
    await expect(skillDraftFromTranscript(events, async () => '   ')).rejects.toThrow('empty');
    await expect(skillDraftFromTranscript(events, async () => '---\nname: A\ndescription: B\n---\n')).rejects.toThrow('without instructions');
    await expect(skillDraftFromTranscript(events, async () => { throw new Error('network'); })).rejects.toThrow('network');
  });
});
