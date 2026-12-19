import { useMemo, useState } from 'react';
import { ArrowLeft, Plus, Save, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { slugify, type Skill, type SkillAutonomy, type SkillDraft, type SkillParam, type SkillRegistry } from '@opendive/core';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useSettings } from '@/settings/store';
import { errMessage } from '../lib/shell';
import { ChipList, SelectControl } from './fields';
import { ModelPicker } from './ModelPicker';
import { Notice, Row, Section } from './layout';
import { ShortcutRecorder } from './ShortcutRecorder';

const AUTONOMY: SkillAutonomy[] = ['guide', 'confirm-each', 'confirm-sensitive', 'autonomous'];
const GLOBAL = '__global__';
const MODEL_ROLES = ['orchestrator', 'vision', 'fast'] as const;

export function draftFromSkill(s: Skill): SkillDraft {
  const d: SkillDraft = { id: s.id, name: s.name, description: s.description, body: s.body, triggers: [...s.triggers], params: s.params.map((p) => ({ ...p })) };
  if (s.models) d.models = { ...s.models };
  if (s.apps) d.apps = [...s.apps];
  if (s.autonomy) d.autonomy = s.autonomy;
  if (s.hotkey) d.hotkey = s.hotkey;
  return d;
}

export const emptyDraft = (): SkillDraft => ({ name: '', description: '', body: '', triggers: [], params: [] });

function ParamEditor({ value, onChange }: { value: SkillParam[]; onChange: (v: SkillParam[]) => void }) {
  const { t } = useTranslation('settingsPages');
  const set = (i: number, p: Partial<SkillParam>) => onChange(value.map((x, j) => (j === i ? stripEmpty({ ...x, ...p }) : x)));
  return (
    <div className="w-full space-y-2">
      {value.map((p, i) => (
        <div key={i} className="space-y-2 rounded-md border border-line p-3">
          <div className="flex items-center gap-2">
            <Input value={p.name} placeholder={t('skills.paramName')} aria-label={t('skills.paramName')} className="h-8 w-40 font-mono text-xs" onChange={(e) => set(i, { name: e.target.value })} />
            <Input value={p.description ?? ''} placeholder={t('skills.paramDescription')} aria-label={t('skills.paramDescription')} className="h-8" onChange={(e) => set(i, { description: e.target.value })} />
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('skills.removeParam')} onClick={() => onChange(value.filter((_, j) => j !== i))}>
              <Trash2 />
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs">
              <Switch size="sm" checked={p.required} onCheckedChange={(v) => set(i, { required: v })} aria-label={t('skills.paramRequired')} /> {t('skills.paramRequired')}
            </label>
            <Input value={p.default ?? ''} placeholder={t('skills.paramDefault')} aria-label={t('skills.paramDefault')} className="h-8 w-44 text-xs" onChange={(e) => set(i, { default: e.target.value === '' ? undefined : e.target.value })} />
          </div>
          <ChipList values={p.choices ?? []} ariaLabel={t('skills.paramChoices')} placeholder={t('skills.paramChoicesPlaceholder')} onChange={(c) => set(i, { choices: c })} />
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" onClick={() => onChange([...value, { name: '', required: false }])}>
        <Plus /> {t('skills.addParam')}
      </Button>
    </div>
  );
}

function stripEmpty(p: SkillParam): SkillParam {
  const out = { ...p };
  if (!out.choices?.length) delete out.choices;
  if (out.default === undefined) delete out.default;
  if (!out.description) delete out.description;
  return out;
}

export function SkillEditor({
  registry,
  initial,
  isNew,
  suggestions,
  onClose,
  onSaved,
}: {
  registry: SkillRegistry;
  initial: SkillDraft;
  /** New skill (or a duplicate): the id is chosen on save. */
  isNew: boolean;
  suggestions: string[];
  onClose: () => void;
  onSaved: (s: Skill) => void;
}) {
  const { t } = useTranslation('settingsPages');
  const providers = useSettings((s) => s.settings.providers);
  const hotkeys = useSettings((s) => s.settings.skills.hotkeys);
  const update = useSettings((s) => s.update);
  const start = useMemo<SkillDraft>(() => {
    const hk = initial.hotkey ?? (!isNew && initial.id ? hotkeys[initial.id] : undefined);
    return hk ? { ...initial, hotkey: hk } : initial;
    // only the initial value matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [draft, setDraft] = useState<SkillDraft>(start);
  const [raw, setRaw] = useState(() => registry.serialize(start));
  const [tab, setTab] = useState('form');
  const [idText, setIdText] = useState(initial.id ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveId = isNew ? (idText.trim() ? slugify(idText) : undefined) : initial.id;
  const parsed = useMemo(() => registry.parse(effectiveId ?? 'new-skill', raw), [registry, effectiveId, raw]);
  const hotkey = draft.hotkey ?? '';

  const setForm = (patch: Partial<SkillDraft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    setRaw(registry.serialize(next));
  };
  const setRawText = (text: string) => {
    setRaw(text);
    setDraft((cur) => ({ ...draftFromSkill(registry.parse(effectiveId ?? 'new-skill', text)), id: cur.id }));
  };
  const setModel = (role: (typeof MODEL_ROLES)[number], v: { providerId: string; model: string } | null) => {
    const models = { ...(draft.models ?? {}) };
    if (v) models[role] = { ...(models[role] ?? {}), ...v };
    else delete models[role];
    setForm({ models: Object.keys(models).length ? models : undefined });
  };

  const problems: string[] = [];
  if (!draft.name.trim()) problems.push(t('skills.errName'));
  if (draft.params?.some((p) => !p.name.trim())) problems.push(t('skills.errParamName'));
  if (draft.params && new Set(draft.params.map((p) => p.name.trim())).size !== draft.params.length) problems.push(t('skills.errParamDup'));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const toSave: SkillDraft = { ...draft, id: effectiveId };
      if (!toSave.id) delete toSave.id;
      const saved = await registry.save(toSave);
      // Per-skill hotkey also lives in the settings (the Shortcuts page edits it there).
      const next = { ...hotkeys };
      if (draft.hotkey) next[saved.id] = draft.hotkey;
      else delete next[saved.id];
      if (JSON.stringify(next) !== JSON.stringify(hotkeys)) update({ skills: { hotkeys: next } });
      onSaved(saved);
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const warnings = parsed.warnings;
  const form = (
    <Section>
      <Row label={t('skills.name')} hint={t('skills.nameHint')} stacked>
        <Input value={draft.name} aria-label={t('skills.name')} placeholder={t('skills.namePlaceholder')} onChange={(e) => setForm({ name: e.target.value })} />
      </Row>
      <Row label={t('skills.id')} hint={isNew ? t('skills.idHintNew', { id: slugify(draft.name || 'skill') }) : t('skills.idHint')}>
        {isNew ? <Input value={idText} aria-label={t('skills.id')} placeholder={slugify(draft.name || 'skill')} className="w-60 font-mono text-xs" onChange={(e) => setIdText(e.target.value)} /> : <code className="rounded bg-surface-2 px-2 py-1 text-xs">{initial.id}</code>}
      </Row>
      <Row label={t('skills.descriptionField')} hint={t('skills.descriptionHint')} stacked>
        <Textarea value={draft.description} rows={2} aria-label={t('skills.descriptionField')} onChange={(e) => setForm({ description: e.target.value })} />
      </Row>
      <Row label={t('skills.triggers')} hint={t('skills.triggersHint')} stacked>
        <ChipList values={draft.triggers ?? []} ariaLabel={t('skills.triggers')} placeholder={t('skills.triggerPlaceholder')} onChange={(v) => setForm({ triggers: v })} />
      </Row>
      <Row label={t('skills.hotkey')} hint={t('skills.hotkeyHint')}>
        <ShortcutRecorder ariaLabel={t('skills.hotkey')} value={hotkey} onChange={(v) => setForm({ hotkey: v || undefined })} />
      </Row>
      <Row label={t('skills.params')} hint={t('skills.paramsHint')} stacked>
        <ParamEditor value={draft.params ?? []} onChange={(v) => setForm({ params: v })} />
      </Row>
      <Row label={t('skills.models')} hint={t('skills.modelsHint')} stacked>
        <div className="w-full space-y-3">
          {providers.length === 0 && <p className="text-xs text-dim">{t('skills.modelsNoProviders')}</p>}
          {providers.length > 0 &&
            MODEL_ROLES.map((r) => (
              <div key={r} className="space-y-1">
                <div className="text-xs font-medium">{t(`models.roles.${r}.title`)}</div>
                <ModelPicker role={r} ariaPrefix={`${t('skills.models')} ${t(`models.roles.${r}.title`)}`} value={draft.models?.[r] ?? null} nullLabel={t('skills.globalModel')} onChange={(v) => setModel(r, v)} />
              </div>
            ))}
        </div>
      </Row>
      <Row label={t('skills.apps')} hint={t('skills.appsHint')} stacked>
        <ChipList values={draft.apps ?? []} suggestions={suggestions} ariaLabel={t('skills.apps')} placeholder={t('skills.appPlaceholder')} onChange={(v) => setForm({ apps: v.length ? v : undefined })} />
      </Row>
      <Row label={t('skills.autonomy')} hint={t(draft.autonomy ? `skills.autonomies.${draft.autonomy}Hint` : 'skills.autonomyDefaultHint')}>
        <SelectControl
          value={draft.autonomy ?? GLOBAL}
          ariaLabel={t('skills.autonomy')}
          options={[{ value: GLOBAL, label: t('skills.autonomyDefault') }, ...AUTONOMY.map((a) => ({ value: a, label: t(`skills.autonomies.${a}`) }))]}
          onChange={(v) => setForm({ autonomy: v === GLOBAL ? undefined : (v as SkillAutonomy) })}
        />
      </Row>
      <Row label={t('skills.body')} hint={t('skills.bodyHint')} stacked>
        <Textarea value={draft.body} rows={14} aria-label={t('skills.body')} className="font-mono text-xs" placeholder={t('skills.bodyPlaceholder')} onChange={(e) => setForm({ body: e.target.value })} />
      </Row>
    </Section>
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          <ArrowLeft className="rtl:-scale-x-100" /> {t('skills.back')}
        </Button>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="button" size="sm" disabled={saving || problems.length > 0} onClick={() => void save()}>
            <Save /> {t('skills.save')}
          </Button>
        </div>
      </div>
      {problems.length > 0 && (
        <Notice tone="warn">
          <ul className="list-disc ps-4">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </Notice>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
      {warnings.length > 0 && (
        <Notice tone="warn" title={t('skills.warnings', { count: warnings.length })}>
          <ul className="list-disc ps-4" aria-label={t('skills.parseWarnings')}>
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Notice>
      )}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="form">{t('skills.tabForm')}</TabsTrigger>
          <TabsTrigger value="raw">{t('skills.tabRaw')}</TabsTrigger>
        </TabsList>
        <TabsContent value="form" className="mt-3">
          {form}
        </TabsContent>
        <TabsContent value="raw" className="mt-3">
          <Section>
            <div className="space-y-2 p-4">
              <label htmlFor="skill-raw" className="text-sm font-medium">
                SKILL.md
              </label>
              <Textarea id="skill-raw" value={raw} rows={24} spellCheck={false} className="font-mono text-xs" onChange={(e) => setRawText(e.target.value)} />
              <p className="text-xs text-dim">{t('skills.rawHint')}</p>
            </div>
          </Section>
        </TabsContent>
      </Tabs>
    </div>
  );
}
