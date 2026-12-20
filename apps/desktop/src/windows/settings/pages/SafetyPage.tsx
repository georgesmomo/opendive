import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck, ShieldHalf, Zap } from 'lucide-react';
import { AUTONOMY_LEVELS, autonomyPatch, fullAutopilotOf, type AgentMode, type AutonomyLevel, type AutopilotScope, type SensitiveKind } from '@opendive/core';
import { useSettings } from '@/settings/store';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { fmtInt } from '@/i18n/format';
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

const RETURN_CHOICES = [0, 15, 30, 60, 120, 240];
/** Wall clock, read in event handlers only (when a level is chosen). */
const clock = (): number => Date.now();
const LEVEL_ICON = { supervised: ShieldCheck, semi: ShieldHalf, full: Zap } as const;

/** The three levels, explained, and the options of full autopilot (Settings → Safety, first section). */
export function AutonomySection({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation(['settingsPages', 'panel']);
  const safety = useSettings((s) => s.settings.safety);
  const maxSteps = useSettings((s) => s.settings.safety.maxStepsPerTask);
  const update = useSettings((s) => s.update);
  const level = safety.autonomy ?? 'semi';
  const full = fullAutopilotOf(safety);
  const [asking, setAsking] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const minutes = (m: number) => (m === 0 ? t('panel:autonomy.enable.autoReturnNever') : m < 60 ? t('panel:autonomy.enable.minutes', { n: fmtInt(m) }) : t('panel:autonomy.enable.hours', { n: fmtInt(m / 60) }));
  const choose = (l: AutonomyLevel) => {
    if (l === 'full' && level !== 'full') {
      setAsking(true);
      setUnderstood(false);
      return;
    }
    setAsking(false);
    update({ safety: autonomyPatch(safety, l, { now: clock() }) });
  };
  const turnOn = () => {
    update({ safety: autonomyPatch(safety, 'full', { now: clock(), acknowledged: true }) });
    setAsking(false);
  };
  return (
    <>
      <Section title={t('safety.autonomyTitle')} description={t('safety.autonomyDescription')}>
        <div className="flex flex-col gap-2 px-4 py-3" role="radiogroup" aria-label={t('safety.autonomyTitle')} data-testid="settings-autonomy">
          {AUTONOMY_LEVELS.map((l) => {
            const Icon = LEVEL_ICON[l];
            const active = l === level;
            return (
              <button
                key={l}
                type="button"
                role="radio"
                aria-checked={active}
                data-level={l}
                onClick={() => choose(l)}
                className={cn('flex items-start gap-3 rounded-xl border p-3 text-start transition-colors', active ? (l === 'full' ? 'border-warn bg-warn-soft' : 'border-brand/60 bg-brand-soft') : 'border-line hover:border-line-strong')}
              >
                <Icon aria-hidden className={cn('mt-0.5 size-5 shrink-0', l === 'full' ? 'text-warn' : 'text-brand-text')} />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-foreground">
                    {t(`panel:autonomy.levels.${l}`)}
                    {l === 'semi' && <span className="ms-2 text-xs font-normal text-dim">{t('safety.recommended')}</span>}
                  </span>
                  <span className="mt-0.5 block text-sm text-dim">{t(`safety.levelDesc.${l}`)}</span>
                </span>
              </button>
            );
          })}
        </div>
        {asking && (
          <div className="px-4 pb-3" data-testid="settings-autopilot-enable">
            <Notice tone="warn" title={t('panel:autonomy.enable.title')}>
              <div className="space-y-1.5">
                {!full.acknowledged && (
                  <>
                    <p>{t('panel:autonomy.enable.warning1')}</p>
                    <p>{t('panel:autonomy.enable.warning2')}</p>
                    <p>{t('panel:autonomy.enable.warning3')}</p>
                  </>
                )}
                {full.acknowledged && <p>{t('panel:autonomy.enable.reminder')}</p>}
                {!full.acknowledged && (
                  <label className="flex items-start gap-2 font-medium">
                    <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-0.5" />
                    {t('panel:autonomy.enable.understand')}
                  </label>
                )}
                <div className="flex justify-end gap-2 pt-1">
                  <Button variant="ghost" className="h-8" autoFocus onClick={() => setAsking(false)}>
                    {t('panel:autonomy.enable.cancel')}
                  </Button>
                  <Button className="h-8 bg-warn font-semibold text-[oklch(0.22_0.03_60)] hover:bg-warn/85" disabled={!full.acknowledged && !understood} onClick={turnOn}>
                    <Zap /> {t('panel:autonomy.enable.confirm')}
                  </Button>
                </div>
              </div>
            </Notice>
          </div>
        )}
      </Section>

      {!compact && <Section title={t('safety.fullTitle')} description={t('safety.fullDescription')}>
        <SelectRow
          label={t('safety.fullScope')}
          hint={t('safety.fullScopeHint')}
          value={full.scope}
          options={(['task', 'conversation', 'until-off'] as AutopilotScope[]).map((s) => ({ value: s, label: t(`panel:autonomy.enable.scopes.${s}`) }))}
          onChange={(scope) => update({ safety: { fullAutopilot: { ...full, scope } } })}
        />
        <SelectRow
          label={t('safety.fullAutoReturn')}
          hint={t('safety.fullAutoReturnHint')}
          value={String(full.autoReturnMinutes)}
          options={RETURN_CHOICES.map((m) => ({ value: String(m), label: minutes(m) }))}
          onChange={(v) => update({ safety: { fullAutopilot: { ...full, autoReturnMinutes: Number(v) } } })}
        />
        <SwitchRow label={t('safety.fullKeepBlockList')} hint={t(full.keepBlockList ? 'safety.fullKeepBlockListOn' : 'safety.fullKeepBlockListOff')} checked={full.keepBlockList} onChange={(keepBlockList) => update({ safety: { fullAutopilot: { ...full, keepBlockList } } })} />
        <SelectRow
          label={t('safety.fullQuestions')}
          hint={t(`safety.fullQuestionsHint.${full.questions}`)}
          value={full.questions}
          options={(['decide', 'ask'] as const).map((q) => ({ value: q, label: t(`safety.fullQuestionsOptions.${q}`) }))}
          onChange={(questions) => update({ safety: { fullAutopilot: { ...full, questions } } })}
        />
        <div className="space-y-2 px-4 py-3">
          <Notice tone="info" title={t('safety.fullInjectionTitle')}>
            {t('safety.fullInjection')}
          </Notice>
          <Notice tone="info" title={t('safety.fullLimitsTitle')}>
            {t('safety.fullLimits', { steps: fmtInt(maxSteps) })}
          </Notice>
        </div>
        {full.acknowledged && (
          <Row label={t('safety.fullResetWarning')} hint={t('safety.fullResetWarningHint')}>
            <Button variant="outline" className="h-8" onClick={() => update({ safety: { fullAutopilot: { ...full, acknowledged: false } } })}>
              {t('safety.fullResetWarningAction')}
            </Button>
          </Row>
        )}
      </Section>}
    </>
  );
}

export function SafetyPage() {
  const { t } = useTranslation('settingsPages');
  const safety = useSettings((s) => s.settings.safety);
  const level = safety.autonomy ?? 'semi';
  /** A permission key of "Always allow" in words. */
  const permissionLabel = (k: string) => (k.startsWith('action:') ? t(`safety.actionKinds.${k.slice(7)}`, { defaultValue: k }) : t(`safety.kinds.${k}`, { defaultValue: k }));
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

      <AutonomySection />

      <Section title={t('safety.approvalsTitle')} description={t('safety.approvalsDescription')}>
        <Row label={t('safety.sensitiveKinds')} hint={t('safety.sensitiveKindsHint')} stacked>
          <div className="grid w-full gap-1.5 sm:grid-cols-2" role="group" aria-label={t('safety.sensitiveKinds')}>
            {KINDS.map((k) => (
              <label key={k} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={safety.sensitiveKinds.includes(k)} disabled={level !== 'semi'} onChange={(e) => toggleKind(k, e.target.checked)} />
                {t(`safety.kinds.${k}`)}
              </label>
            ))}
          </div>
        </Row>
        <Row label={t('safety.alwaysAllowed')} hint={t('safety.alwaysAllowedHint')} stacked>
          {(safety.alwaysAllow ?? []).length === 0 ? (
            <p className="text-sm text-dim" data-testid="always-allowed-none">{t('safety.alwaysAllowedNone')}</p>
          ) : (
            <ul className="flex w-full flex-col gap-1" data-testid="always-allowed">
              {(safety.alwaysAllow ?? []).map((k) => (
                <li key={k} className="flex items-center justify-between gap-2 rounded-lg bg-surface-sunken px-3 py-1.5 text-sm" data-key={k}>
                  <span>{permissionLabel(k)}</span>
                  <Button variant="outline" className="h-7 px-2.5 text-xs" onClick={() => update({ safety: { alwaysAllow: (safety.alwaysAllow ?? []).filter((x) => x !== k) } })} data-testid="always-allowed-revoke">
                    {t('safety.revoke')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Row>
        <SwitchRow label={t('safety.skillsMayRaise')} hint={t('safety.skillsMayRaiseHint')} checked={safety.skillsMayRaise === true} onChange={(v) => update({ safety: { skillsMayRaise: v } })} />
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
