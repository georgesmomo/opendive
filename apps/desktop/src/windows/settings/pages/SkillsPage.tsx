/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useEffect, useState } from 'react';
import { Copy, FolderOpen, Import, Pencil, Plus, Trash2, TriangleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Skill, SkillDraft } from '@opendive/core';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useSettings } from '@/settings/store';
import { Notice, Page, PageHeader, Section } from './components/layout';
import { draftFromSkill, emptyDraft, SkillEditor } from './components/SkillEditor';
import { pickPath } from './lib/files';
import { errMessage, openPath } from './lib/shell';
import { useServices } from './lib/services';
import { useSkills } from './lib/skills';

type Editing = { draft: SkillDraft; isNew: boolean } | null;

function ImportDialog({ open, onOpenChange, onImported }: { open: boolean; onOpenChange: (o: boolean) => void; onImported: (ids: string[]) => void }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [source, setSource] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string[] | null>(null);

  useEffect(() => {
    if (open) {
      setSource('');
      setReviewed(false);
      setError(null);
      setResult(null);
    }
  }, [open]);

  const run = async () => {
    if (!services || !source.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const ids = await services.platform.skillsFs.import(source.trim());
      setResult(ids);
      onImported(ids);
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const choose = async (kind: 'folder' | 'zip') => {
    const p = await pickPath(kind);
    if (p) setSource(p);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('skills.importTitle')}</DialogTitle>
          <DialogDescription>{t('skills.importDescription')}</DialogDescription>
        </DialogHeader>
        <Notice tone="warn" title={t('skills.importNoticeTitle')}>
          {t('skills.importNotice')}
        </Notice>
        <div className="space-y-2">
          <label htmlFor="skill-import-source" className="text-sm font-medium">
            {t('skills.importSource')}
          </label>
          <Input id="skill-import-source" value={source} onChange={(e) => setSource(e.target.value)} placeholder={t('skills.importPlaceholder')} className="font-mono text-xs" />
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void choose('folder')}>
              {t('skills.chooseFolder')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => void choose('zip')}>
              {t('skills.chooseZip')}
            </Button>
          </div>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />
          <span>{t('skills.importAck')}</span>
        </label>
        {error && <Notice tone="danger">{error}</Notice>}
        {result && (
          <Notice tone={result.length ? 'good' : 'warn'} role="status">
            {result.length ? t('skills.imported', { count: result.length, ids: result.join(', ') }) : t('skills.importedNone')}
          </Notice>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.close')}
          </Button>
          <Button type="button" disabled={!reviewed || !source.trim() || busy} onClick={() => void run()}>
            <Import /> {t('skills.import')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SkillRow({ skill, hotkey, onEdit, onDuplicate, onDelete, onToggle }: { skill: Skill; hotkey?: string; onEdit: () => void; onDuplicate: () => void; onDelete: () => void; onToggle: (v: boolean) => void }) {
  const { t } = useTranslation('settingsPages');
  const [confirming, setConfirming] = useState(false);
  const builtin = skill.source === 'builtin';
  return (
    <li className="flex items-start gap-3 px-4 py-3" data-testid={`skill-${skill.id}`}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium">{skill.name}</span>
          <code className="text-2xs text-dim">{skill.id}</code>
          <Badge variant="outline" className="text-2xs">
            {builtin ? t('skills.builtin') : t('skills.user')}
          </Badge>
          {skill.warnings.length > 0 && (
            <span className="inline-flex items-center gap-1 text-2xs text-warn" title={skill.warnings.join('\n')}>
              <TriangleAlert className="size-3" /> {t('skills.warnings', { count: skill.warnings.length })}
            </span>
          )}
        </div>
        {skill.description && <p className="text-xs text-dim">{skill.description}</p>}
        <div className="flex flex-wrap items-center gap-1.5">
          {skill.triggers.map((x) => (
            <Badge key={x} variant="secondary" className="text-2xs">
              {x}
            </Badge>
          ))}
          {hotkey && <Badge className="font-mono text-2xs">{hotkey}</Badge>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Switch checked={skill.enabled} onCheckedChange={onToggle} aria-label={t('skills.enabledLabel', { name: skill.name })} />
        {!builtin && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('skills.editLabel', { name: skill.name })} title={t('skills.edit')} onClick={onEdit}>
            <Pencil />
          </Button>
        )}
        <Button type="button" variant="ghost" size="icon-sm" aria-label={t(builtin ? 'skills.customiseLabel' : 'skills.duplicateLabel', { name: skill.name })} title={builtin ? t('skills.customise') : t('skills.duplicate')} onClick={onDuplicate}>
          <Copy />
        </Button>
        {!builtin &&
          (confirming ? (
            <>
              <Button type="button" variant="destructive" size="xs" onClick={onDelete}>
                {t('skills.confirmDelete')}
              </Button>
              <Button type="button" variant="ghost" size="xs" onClick={() => setConfirming(false)}>
                {t('common.cancel')}
              </Button>
            </>
          ) : (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('skills.deleteLabel', { name: skill.name })} title={t('skills.delete')} onClick={() => setConfirming(true)}>
              <Trash2 />
            </Button>
          ))}
      </div>
    </li>
  );
}

export function SkillsPage() {
  const { t } = useTranslation('settingsPages');
  const { skills, loading, error, reload, refreshView, services } = useSkills();
  const disabled = useSettings((s) => s.settings.skills.disabled);
  const hotkeys = useSettings((s) => s.settings.skills.hotkeys);
  const update = useSettings((s) => s.update);
  const [editing, setEditing] = useState<Editing>(null);
  const [importing, setImporting] = useState(false);
  const [folderMsg, setFolderMsg] = useState<string | null>(null);
  const [apps, setApps] = useState<string[]>([]);

  useEffect(() => {
    if (!services) return;
    void services.platform.apps.installed().then((a) => setApps([...new Set(a.map((x) => x.name.toLowerCase()))].sort())).catch(() => undefined);
  }, [services]);
  useEffect(() => refreshView(), [disabled, refreshView]);

  const toggle = (id: string, enabled: boolean) => {
    const set = new Set(disabled);
    if (enabled) set.delete(id);
    else set.add(id);
    update({ skills: { disabled: [...set] } });
  };

  const remove = async (s: Skill) => {
    if (!services) return;
    await services.registry.remove(s.id);
    const nextHotkeys = { ...hotkeys };
    delete nextHotkeys[s.id];
    update({ skills: { hotkeys: nextHotkeys, disabled: disabled.filter((x) => x !== s.id) } });
    await reload();
  };

  const duplicate = (s: Skill) => {
    const d = draftFromSkill(s);
    delete d.id;
    delete d.hotkey;
    d.name = t('skills.copyName', { name: s.name });
    setEditing({ draft: d, isNew: true });
  };

  const openFolder = async () => {
    if (!services) return;
    try {
      const dir = await services.platform.skillsFs.userDir();
      const ok = await openPath(dir);
      setFolderMsg(ok ? null : t('skills.folderIs', { dir }));
    } catch (e) {
      setFolderMsg(errMessage(e));
    }
  };

  if (editing && services) {
    return (
      <Page wide>
        <SkillEditor
          registry={services.registry}
          initial={editing.draft}
          isNew={editing.isNew}
          suggestions={apps}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refreshView();
          }}
        />
      </Page>
    );
  }

  const mine = skills.filter((s) => s.source === 'user');
  const builtin = skills.filter((s) => s.source === 'builtin');
  const rowFor = (s: Skill) => (
    <SkillRow
      key={s.id}
      skill={s}
      hotkey={hotkeys[s.id] ?? s.hotkey}
      onToggle={(v) => toggle(s.id, v)}
      onEdit={() => setEditing({ draft: draftFromSkill(s), isNew: false })}
      onDuplicate={() => duplicate(s)}
      onDelete={() => void remove(s)}
    />
  );

  return (
    <Page wide>
      <PageHeader
        title={t('skills.title')}
        description={t('skills.description')}
        actions={
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => void openFolder()}>
              <FolderOpen /> {t('skills.openFolder')}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setImporting(true)}>
              <Import /> {t('skills.import')}
            </Button>
            <Button type="button" size="sm" onClick={() => setEditing({ draft: emptyDraft(), isNew: true })}>
              <Plus /> {t('skills.new')}
            </Button>
          </>
        }
      />
      {folderMsg && <Notice tone="info">{folderMsg}</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
      <Section title={t('skills.yours')} description={t('skills.yoursDescription')}>
        {loading && <p className="px-4 py-3 text-sm text-dim">{t('common.loading')}</p>}
        {!loading && mine.length === 0 && <p className="px-4 py-4 text-sm text-dim">{t('skills.noneYours')}</p>}
        <ul className="divide-y divide-line">{mine.map(rowFor)}</ul>
      </Section>
      <Section title={t('skills.builtins')} description={t('skills.builtinsDescription')}>
        {!loading && builtin.length === 0 && <p className="px-4 py-4 text-sm text-dim">{t('skills.noneBuiltin')}</p>}
        <ul className="divide-y divide-line">{builtin.map(rowFor)}</ul>
      </Section>
      <ImportDialog
        open={importing}
        onOpenChange={setImporting}
        onImported={() => {
          void reload();
        }}
      />
    </Page>
  );
}

export default SkillsPage;
