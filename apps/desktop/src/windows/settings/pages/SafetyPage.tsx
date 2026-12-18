import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AgentMode, ConfirmLevel, SensitiveKind } from '@opendive/core';
import { useSettings } from '@/settings/store';
import { ChipList, NumberRow, SelectRow, SwitchRow } from './components/fields';
import { Notice, Page, PageHeader, Row, Section } from './components/layout';
import { getShell } from './lib/shell';
import { useServices } from './lib/services';

const KINDS: SensitiveKind[] = ['send-message', 'delete', 'payment', 'credentials', 'install', 'shell', 'publish', 'system-settings'];

/** App names the user can pick from: installed apps and open windows (best effort, empty when unsupported). */
function useAppSuggestions(): string[] {
  const services = useServices();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!services) return;
    let alive = true;
    const { apps } = services.platform;
    Promise.allSettled([apps.installed(), apps.windows()]).then(([inst, wins]) => {
      if (!alive) return;
      const set = new Set<string>();
      if (inst.status === 'fulfilled') for (const a of inst.value) set.add(a.name.toLowerCase());
      if (wins.status === 'fulfilled') for (const w of wins.value) set.add(w.app.toLowerCase());
      setNames([...set].sort());
    });
    return () => {
      alive = false;
    };
  }, [services]);
  return names;
}

export function SafetyPage() {
  const { t } = useTranslation('settingsPages');
  const safety = useSettings((s) => s.settings.safety);
  const general = useSettings((s) => s.settings.general);
  const budget = useSettings((s) => s.settings.budget);
  const update = useSettings((s) => s.update);
  const suggestions = useAppSuggestions();
  const services = useServices();
  const [wayland, setWayland] = useState(false);
  useEffect(() => {
    if (!services) return;
    void services.platform.system
      .os()
      .then((o) => setWayland(o.sessionType === 'wayland'))
      .catch(() => undefined);
  }, [services]);

  const toggleKind = (k: SensitiveKind, on: boolean) => {
    const set = new Set(safety.sensitiveKinds);
    if (on) set.add(k);
    else set.delete(k);
    update({ safety: { sensitiveKinds: KINDS.filter((x) => set.has(x)) } });
  };

  const setLaunch = (v: boolean) => {
    update({ general: { launchAtLogin: v } });
    void getShell().then((s) => s?.app.setLaunchAtLogin(v).catch(() => undefined));
  };

  const blockActive = safety.appPolicy === 'blocklist';

  return (
    <Page>
      <PageHeader title={t('safety.title')} description={t('safety.description')} />

      <Section title={t('safety.behaviourTitle')}>
        <SelectRow
          label={t('safety.defaultMode')}
          hint={t('safety.defaultModeHint')}
          value={general.defaultMode}
          options={(['act', 'guide', 'ask'] as AgentMode[]).map((m) => ({ value: m, label: t(`safety.modes.${m}`) }))}
          onChange={(defaultMode) => update({ general: { defaultMode } })}
        />
        <SwitchRow label={t('safety.launchAtLogin')} hint={t('safety.launchAtLoginHint')} checked={general.launchAtLogin} onChange={setLaunch} />
        <SwitchRow
          label={t('safety.alwaysOnTop')}
          hint={t('safety.alwaysOnTopHint')}
          checked={general.window.alwaysOnTop}
          onChange={(alwaysOnTop) => update({ general: { window: { alwaysOnTop } } })}
        />
        <SwitchRow
          label={t('safety.showInTaskbar')}
          hint={t('safety.showInTaskbarHint')}
          checked={general.window.showInTaskbar}
          onChange={(showInTaskbar) => update({ general: { window: { showInTaskbar } } })}
        />
        <SwitchRow label={t('safety.pauseOnInput')} hint={t('safety.pauseOnInputHint')} checked={safety.pauseOnUserInput} onChange={(v) => update({ safety: { pauseOnUserInput: v } })} />
        <SwitchRow
          label={t('safety.autoResume')}
          hint={t('safety.autoResumeHint')}
          checked={safety.takeoverAutoResume !== false}
          disabled={!safety.pauseOnUserInput}
          onChange={(v) => update({ safety: { takeoverAutoResume: v } })}
        />
        <NumberRow label={t('safety.maxSteps')} hint={t('safety.maxStepsHint')} value={safety.maxStepsPerTask} min={1} max={1000} integer onCommit={(v) => update({ safety: { maxStepsPerTask: v } })} />
      </Section>

      <Section title={t('safety.confirmTitle')} description={t('safety.confirmDescription')}>
        <SelectRow
          label={t('safety.confirm')}
          hint={t(`safety.confirmLevels.${safety.confirm}Hint`)}
          value={safety.confirm}
          options={(['always', 'sensitive', 'never'] as ConfirmLevel[]).map((c) => ({ value: c, label: t(`safety.confirmLevels.${c}`) }))}
          onChange={(confirm) => update({ safety: { confirm } })}
        />
        {safety.confirm === 'never' && (
          <div className="px-4 py-3">
            <Notice tone="warn" title={t('safety.neverTitle')}>
              {t('safety.neverBody')}
            </Notice>
          </div>
        )}
        <Row label={t('safety.sensitiveKinds')} hint={t('safety.sensitiveKindsHint')} stacked>
          <div className="grid w-full gap-1.5 sm:grid-cols-2" role="group" aria-label={t('safety.sensitiveKinds')}>
            {KINDS.map((k) => (
              <label key={k} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={safety.sensitiveKinds.includes(k)} disabled={safety.confirm !== 'sensitive'} onChange={(e) => toggleKind(k, e.target.checked)} />
                {t(`safety.kinds.${k}`)}
              </label>
            ))}
          </div>
        </Row>
      </Section>

      <Section title={t('safety.appsTitle')} description={t('safety.appsDescription')}>
        <SelectRow
          label={t('safety.appPolicy')}
          hint={t(`safety.policies.${safety.appPolicy}Hint`)}
          value={safety.appPolicy}
          options={[
            { value: 'blocklist', label: t('safety.policies.blocklist') },
            { value: 'allowlist', label: t('safety.policies.allowlist') },
          ]}
          onChange={(appPolicy) => update({ safety: { appPolicy } })}
        />
        {wayland && (
          <div className="px-4 py-3">
            <Notice tone="info" title={t('safety.waylandListsTitle')}>
              {t('safety.waylandLists')}
            </Notice>
          </div>
        )}
        {safety.appPolicy === 'allowlist' && safety.allowedApps.length === 0 && (
          <div className="px-4 py-3">
            <Notice tone="warn">{t('safety.allowlistEmpty')}</Notice>
          </div>
        )}
        <Row label={t('safety.blockedApps')} hint={blockActive ? t('safety.listActive') : t('safety.listInactive')} stacked>
          <ChipList values={safety.blockedApps} suggestions={suggestions} ariaLabel={t('safety.blockedApps')} placeholder={t('safety.appPlaceholder')} emptyLabel={t('safety.noneListed')} onChange={(v) => update({ safety: { blockedApps: v } })} />
        </Row>
        <Row label={t('safety.allowedApps')} hint={!blockActive ? t('safety.listActive') : t('safety.listInactive')} stacked>
          <ChipList values={safety.allowedApps} suggestions={suggestions} ariaLabel={t('safety.allowedApps')} placeholder={t('safety.appPlaceholder')} emptyLabel={t('safety.noneListed')} onChange={(v) => update({ safety: { allowedApps: v } })} />
        </Row>
      </Section>

      <Section title={t('safety.shellTitle')}>
        {/* Not built: there is no shell tool, the agent can never run a command. The switch stays visible
            (people look for it) but disabled, with the reason. */}
        <SwitchRow label={t('safety.allowShell')} hint={t('safety.shellNotBuilt')} checked={false} disabled onChange={() => undefined} />
      </Section>

      <Section title={t('safety.budgetTitle')} description={t('safety.budgetDescription')}>
        <NumberRow label={t('safety.dailyBudget')} hint={t('safety.budgetHint')} unit="USD" value={budget.dailyUsd} min={0} max={100000} step={0.5} onCommit={(v) => update({ budget: { dailyUsd: v } })} />
        <NumberRow label={t('safety.sessionBudget')} hint={t('safety.budgetHint')} unit="USD" value={budget.sessionUsd} min={0} max={100000} step={0.5} onCommit={(v) => update({ budget: { sessionUsd: v } })} />
      </Section>

    </Page>
  );
}

export default SafetyPage;
