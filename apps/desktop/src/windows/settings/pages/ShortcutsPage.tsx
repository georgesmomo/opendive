import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defaultSettings, validateShortcuts, type ShortcutSettings } from '@opendive/core';
import { useSettings } from '@/settings/store';
import { SwitchRow } from './components/fields';
import { Notice, Page, PageHeader, Row, Section } from './components/layout';
import { ShortcutRecorder } from './components/ShortcutRecorder';
import { ShortcutStatus } from './components/ShortcutExtras';
import { useShortcutRegistration } from './lib/shortcutRegistration';
import { useSkills } from './lib/skills';
import { useServices } from './lib/services';

const FIELDS = ['togglePanel', 'pushToTalk', 'stop', 'toggleVoiceText', 'cycleMode', 'openSettings'] as const;

/** Conflicts for the owner key (`shortcuts.stop`, `skills.my-skill`): the other owners of the same combination. */
export function conflictFor(conflicts: ReturnType<typeof validateShortcuts>, owner: string): { kind: 'duplicate' | 'invalid'; others: string[] } | null {
  for (const c of conflicts) if (c.owners.includes(owner)) return { kind: c.kind, others: c.owners.filter((o) => o !== owner) };
  return null;
}

export function ShortcutsPage() {
  const { t } = useTranslation('settingsPages');
  const shortcuts = useSettings((s) => s.settings.shortcuts);
  const hotkeys = useSettings((s) => s.settings.skills.hotkeys);
  const update = useSettings((s) => s.update);
  const services = useServices();
  const reg = useShortcutRegistration();
  const { skills } = useSkills();
  const [os, setOs] = useState<'linux' | 'macos' | 'windows' | undefined>();
  useEffect(() => {
    void services?.platform.system.os().then((o) => setOs(o.platform)).catch(() => undefined);
  }, [services]);

  const defaults = defaultSettings().shortcuts;
  const conflicts = useMemo(() => validateShortcuts(shortcuts, hotkeys, os), [shortcuts, hotkeys, os]);

  const ownerLabel = (owner: string) =>
    owner.startsWith('skills.')
      ? t('shortcuts.skillOwner', { name: skills.find((s) => s.id === owner.slice(7))?.name ?? owner.slice(7) })
      : t(`shortcuts.fields.${owner.slice(10)}.label`, { defaultValue: owner });

  const note = (owner: string) => {
    const c = conflictFor(conflicts, owner);
    if (!c) return null;
    return c.kind === 'invalid' ? t('shortcuts.invalid') : t('shortcuts.duplicate', { others: c.others.map(ownerLabel).join(', ') });
  };

  const setShortcut = (key: keyof ShortcutSettings, v: string) => update({ shortcuts: { [key]: v } });
  const setHotkey = (id: string, v: string) => {
    const next = { ...hotkeys };
    if (v) next[id] = v;
    else delete next[id];
    update({ skills: { hotkeys: next } });
  };

  const failedIds = new Set(reg.failed);
  const withHotkeys = skills.filter((s) => s.enabled || hotkeys[s.id]);

  return (
    <Page>
      <PageHeader title={t('shortcuts.title')} description={t('shortcuts.description')} />
      <ShortcutStatus reg={reg} />
      <Section title={t('shortcuts.globalTitle')} description={t('shortcuts.globalDescription')}>
        {FIELDS.map((key) => {
          const warn = note(`shortcuts.${key}`);
          const failed = failedIds.has(key) && !!shortcuts[key];
          return (
            <Row key={key} label={t(`shortcuts.fields.${key}.label`)} hint={t(`shortcuts.fields.${key}.hint`)} error={warn ?? (failed ? t('shortcuts.notRegistered') : null)}>
              <ShortcutRecorder ariaLabel={t(`shortcuts.fields.${key}.label`)} value={shortcuts[key]} defaultValue={defaults[key]} invalid={!!warn || failed} onChange={(v) => setShortcut(key, v)} />
            </Row>
          );
        })}
        <SwitchRow label={t('shortcuts.doubleEscape')} hint={t('shortcuts.doubleEscapeHint')} checked={shortcuts.doubleEscapeStops} onChange={(v) => update({ shortcuts: { doubleEscapeStops: v } })} />
      </Section>

      <Section title={t('shortcuts.skillsTitle')} description={t('shortcuts.skillsDescription')}>
        {withHotkeys.length === 0 && <p className="px-4 py-3 text-sm text-dim">{t('shortcuts.noSkills')}</p>}
        {withHotkeys.map((s) => {
          const warn = note(`skills.${s.id}`);
          const failed = failedIds.has(`skill:${s.id}`) && !!hotkeys[s.id];
          return (
            <Row key={s.id} label={s.name} hint={s.description} error={warn ?? (failed ? t('shortcuts.notRegistered') : null)}>
              <ShortcutRecorder ariaLabel={t('shortcuts.skillHotkey', { name: s.name })} value={hotkeys[s.id] ?? ''} invalid={!!warn || failed} onChange={(v) => setHotkey(s.id, v)} />
            </Row>
          );
        })}
      </Section>
      {conflicts.length > 0 && <Notice tone="warn">{t('shortcuts.conflictsSummary', { count: conflicts.length })}</Notice>}
    </Page>
  );
}

export default ShortcutsPage;
