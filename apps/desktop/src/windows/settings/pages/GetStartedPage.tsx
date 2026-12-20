/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, ExternalLink, Loader2, PartyPopper, RefreshCw, RotateCcw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { defaultSettings, getPreset, validateShortcuts, type ConnectionTestResult, type PermissionStatus, type ProviderConfig, type ProviderPreset, type RoleSettings } from '@opendive/core';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { getBus } from '@/app/bus';
import { useSettings } from '@/settings/store';
import { cn } from '@/lib/utils';
import { BrandMark } from '@/components/brand';
import { LanguageLabel, LanguagePicker } from '@/components/LanguagePicker';
import { VersionTag } from '@/components/version';
import { Notice, Row, Section } from './components/layout';
import { ModelPicker, type PickedModel } from './components/ModelPicker';
import { PresetGrid, isSpeechPreset } from './components/PresetGrid';
import { ApiKeyField, SecretBackendNote, TestPanel } from './components/provider-parts';
import { ShortcutRecorder } from './components/ShortcutRecorder';
import { ShortcutStatus } from './components/ShortcutExtras';
import { TextControl } from './components/fields';
import { Presets, Warnings } from './ModelsPage';
import { isLocalBaseUrl, isValidBaseUrl } from './ProvidersPage';
import { addProvider, applyProviderDefaults, patchProvider } from './lib/providerActions';
import { createProvider } from './lib/providers';
import { useServices } from './lib/services';
import { errMessage, getShell } from './lib/shell';
import { useShortcutRegistration } from './lib/shortcutRegistration';
import { AutonomySection } from './SafetyPage';

export const STEPS = ['welcome', 'provider', 'key', 'test', 'models', 'permissions', 'autonomy', 'shortcuts', 'done'] as const;
export type StepId = (typeof STEPS)[number];

const STEP_KEY = 'opendive.onboarding.step';
const PROVIDER_KEY = 'opendive.onboarding.provider';

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeStored(key: string, v: string | null): void {
  try {
    if (v === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, v);
  } catch {
    /* private mode: the wizard just is not resumable */
  }
}

function Welcome() {
  const { t } = useTranslation('settingsPages');
  return (
    <div className="space-y-4">
      <p className="text-sm">{t('getStarted.welcome.intro')}</p>
      <ul className="space-y-2">
        {(['screen', 'voice', 'anyLlm', 'safe'] as const).map((k) => (
          <li key={k} className="flex gap-2 text-sm">
            <Check className="mt-0.5 size-4 shrink-0 text-good" aria-hidden /> <span>{t(`getStarted.welcome.points.${k}`)}</span>
          </li>
        ))}
      </ul>
      <Notice tone="info" title={t('getStarted.welcome.privacyTitle')}>
        <p>{t('getStarted.welcome.leaves')}</p>
        <p className="mt-1">{t('getStarted.welcome.noTelemetry')}</p>
      </Notice>
    </div>
  );
}

function ChooseProvider({ onChosen, selectedKind }: { onChosen: (p: ProviderConfig) => void; selectedKind: string | null }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const providers = useSettings((s) => s.settings.providers);
  const presets = useMemo(() => (services ? services.router.presets().filter((p) => !isSpeechPreset(p)) : []), [services]);

  const pick = (preset: ProviderPreset) => {
    const existing = providers.find((p) => p.kind === preset.kind && p.enabled);
    if (existing) return onChosen(existing);
    const p = createProvider(preset, providers);
    addProvider(p);
    onChosen(p);
  };
  return (
    <div className="space-y-3">
      <p className="text-sm text-dim">{t('getStarted.provider.intro')}</p>
      {services ? <PresetGrid presets={presets} onPick={pick} selectedKind={selectedKind} /> : <p className="text-sm text-dim">{t('common.loading')}</p>}
    </div>
  );
}

function KeyStep({ provider }: { provider: ProviderConfig }) {
  const { t } = useTranslation('settingsPages');
  const preset = getPreset(provider.kind);
  const [urlError, setUrlError] = useState<string | null>(null);
  return (
    <div className="space-y-4">
      <p className="text-sm text-dim">{t('getStarted.key.intro', { provider: provider.label })}</p>
      <Section>
        {provider.kind !== 'local' && (
          <Row label={t('providers.baseUrl')} hint={urlError ?? (preset?.defaultBaseUrl ? t('providers.baseUrlDefault', { url: preset.defaultBaseUrl }) : t('providers.baseUrlRequired'))} stacked>
            <TextControl
              value={provider.baseUrl ?? ''}
              mono
              ariaLabel={t('providers.baseUrl')}
              placeholder={preset?.defaultBaseUrl ?? 'https://host/v1'}
              className="w-full"
              validate={(v) => (isValidBaseUrl(v) ? null : t('providers.baseUrlInvalid'))}
              onError={setUrlError}
              onCommit={(v) => patchProvider(provider.id, { baseUrl: v.trim() })}
            />
          </Row>
        )}
        <Row label={t('providers.apiKey')} hint={preset?.needsApiKey ? t('providers.keyRequired') : t('providers.keyOptional')} stacked>
          <div className="w-full space-y-1.5">
            <ApiKeyField provider={provider} autoFocus />
            <SecretBackendNote />
          </div>
        </Row>
      </Section>
    </div>
  );
}

function ModelsStep() {
  const { t } = useTranslation('settingsPages');
  const roles = useSettings((s) => s.settings.roles);
  const update = useSettings((s) => s.update);
  const pick = (role: 'orchestrator' | 'vision' | 'fast') => (v: PickedModel | null) => update({ roles: { [role]: v ? { ...(roles[role] ?? {}), ...v } : null } as Partial<RoleSettings> });
  return (
    <div className="space-y-4">
      <p className="text-sm text-dim">{t('getStarted.models.intro')}</p>
      {roles.orchestrator && (
        <Notice tone="info" role="status">
          {t('getStarted.models.defaultsApplied')}
        </Notice>
      )}
      <Presets compact />
      <Section>
        <Row label={t('models.roles.orchestrator.title')} hint={t('models.roles.orchestrator.description')} stacked>
          <ModelPicker role="orchestrator" ariaPrefix={t('models.roles.orchestrator.title')} value={roles.orchestrator} onChange={pick('orchestrator')} />
        </Row>
        <Row label={t('models.roles.vision.title')} hint={t('models.roles.vision.description')} stacked>
          <ModelPicker role="vision" ariaPrefix={t('models.roles.vision.title')} value={roles.vision} nullLabel={t('models.sameAsOrchestrator')} onChange={pick('vision')} />
        </Row>
        <Row label={t('models.roles.fast.title')} hint={t('models.roles.fast.description')} stacked>
          <ModelPicker role="fast" ariaPrefix={t('models.roles.fast.title')} value={roles.fast} nullLabel={t('models.sameAsOrchestrator')} onChange={pick('fast')} />
        </Row>
      </Section>
      <Warnings />
    </div>
  );
}

function PermissionsStep() {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [perms, setPerms] = useState<PermissionStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!services) return;
    try {
      setPerms(await services.platform.system.permissions());
      setError(null);
    } catch (e) {
      setError(errMessage(e));
      setPerms([]);
    }
  }, [services]);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  const request = async (kind: PermissionStatus['kind']) => {
    if (!services) return;
    setBusy(kind);
    try {
      await services.platform.system.requestPermission(kind);
    } catch (e) {
      setError(errMessage(e));
    }
    setBusy(null);
    await refresh();
  };
  const openSettings = async (kind: PermissionStatus['kind']) => {
    try {
      await services?.platform.system.openPermissionSettings(kind);
    } catch (e) {
      setError(errMessage(e));
    }
  };

  const tone = (s: PermissionStatus['state']) => (s === 'granted' || s === 'not-needed' ? 'bg-good-soft text-good' : s === 'denied' ? 'bg-danger-soft text-danger' : 'bg-warn-soft text-warn');

  return (
    <div className="space-y-4">
      <p className="text-sm text-dim">{t('getStarted.permissions.intro')}</p>
      {error && <Notice tone="danger">{error}</Notice>}
      <Section>
        {perms === null && <p className="px-4 py-3 text-sm text-dim">{t('common.loading')}</p>}
        {perms?.map((p) => (
          <div key={p.kind} className="flex items-start justify-between gap-4 px-4 py-3">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2 text-sm font-medium">
                {t(`getStarted.permissions.kinds.${p.kind}`)}
                <Badge className={cn('text-2xs', tone(p.state))}>{t(`getStarted.permissions.states.${p.state}`)}</Badge>
              </div>
              <p className="text-xs text-dim">{t(`getStarted.permissions.why.${p.kind}`)}</p>
              {p.hint && p.state !== 'granted' && p.state !== 'not-needed' && <p className="text-xs text-foreground">{p.hint}</p>}
            </div>
            {p.state !== 'granted' && p.state !== 'not-needed' && (
              <div className="flex shrink-0 gap-2">
                <Button type="button" variant="outline" size="sm" disabled={busy === p.kind} onClick={() => void request(p.kind)}>
                  {busy === p.kind && <Loader2 className="animate-spin" />} {t('getStarted.permissions.request')}
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => void openSettings(p.kind)}>
                  <ExternalLink /> {t('getStarted.permissions.openSettings')}
                </Button>
              </div>
            )}
          </div>
        ))}
      </Section>
      <Button type="button" variant="ghost" size="sm" onClick={() => void refresh()}>
        <RefreshCw /> {t('getStarted.permissions.recheck')}
      </Button>
    </div>
  );
}

function ShortcutsStep() {
  const { t } = useTranslation('settingsPages');
  const shortcuts = useSettings((s) => s.settings.shortcuts);
  const hotkeys = useSettings((s) => s.settings.skills.hotkeys);
  const update = useSettings((s) => s.update);
  const reg = useShortcutRegistration();
  const defaults = defaultSettings().shortcuts;
  const conflicts = validateShortcuts(shortcuts, hotkeys);
  const owned = (key: string) => conflicts.find((c) => c.owners.includes(`shortcuts.${key}`));
  const rows = [
    { key: 'togglePanel', label: t('shortcuts.fields.togglePanel.label'), hint: t('getStarted.shortcuts.toggleHint') },
    { key: 'pushToTalk', label: t('shortcuts.fields.pushToTalk.label'), hint: t('getStarted.shortcuts.pttHint') },
  ] as const;
  return (
    <div className="space-y-4">
      <p className="text-sm text-dim">{t('getStarted.shortcuts.intro')}</p>
      <ShortcutStatus reg={reg} />
      <Section>
        {rows.map((r) => {
          const c = owned(r.key);
          const failed = reg.failed.includes(r.key) && !!shortcuts[r.key];
          return (
            <Row key={r.key} label={r.label} hint={r.hint} error={c ? (c.kind === 'invalid' ? t('shortcuts.invalid') : t('shortcuts.duplicate', { others: c.owners.filter((o) => o !== `shortcuts.${r.key}`).join(', ') })) : failed ? t('shortcuts.notRegistered') : null}>
              <ShortcutRecorder ariaLabel={r.label} value={shortcuts[r.key]} defaultValue={defaults[r.key]} invalid={!!c || failed} onChange={(v) => update({ shortcuts: { [r.key]: v } })} />
            </Row>
          );
        })}
      </Section>
      {!reg.failed.length && !conflicts.length && shortcuts.togglePanel && reg.sessionType !== 'wayland' && (
        <Notice tone="good" role="status">
          {t('getStarted.shortcuts.registered')}
        </Notice>
      )}
    </div>
  );
}

function Done({ onRestart }: { onRestart: () => void }) {
  const { t } = useTranslation('settingsPages');
  const roles = useSettings((s) => s.settings.roles);
  const providers = useSettings((s) => s.settings.providers);
  const toggle = useSettings((s) => s.settings.shortcuts.togglePanel);
  const [msg, setMsg] = useState<string | null>(null);

  const tryTask = async () => {
    try {
      const shell = await getShell();
      if (shell) await shell.panel.show();
      else getBus().publish({ type: 'panel', action: 'show' });
      getBus().publish({ type: 'panel', action: 'focus-input' });
      setMsg(null);
      // Set-up finished: get out of the way so the panel (and the apps behind) are visible.
      if (shell) await shell.settingsWindow.close().catch(() => undefined);
    } catch (e) {
      setMsg(errMessage(e));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 text-sm font-medium">
        <PartyPopper className="size-4 text-brand" /> {t('getStarted.done.ready')}
      </div>
      <Section>
        <Row label={t('getStarted.done.provider')}>
          <span className="text-sm">{providers.filter((p) => p.enabled).map((p) => p.label).join(', ') || t('getStarted.done.none')}</span>
        </Row>
        <Row label={t('models.roles.orchestrator.title')}>
          <span className="font-mono text-xs">{roles.orchestrator ? `${roles.orchestrator.providerId} / ${roles.orchestrator.model}` : t('getStarted.done.none')}</span>
        </Row>
        <Row label={t('shortcuts.fields.togglePanel.label')}>
          <span className="font-mono text-xs">{toggle || t('shortcuts.unbound')}</span>
        </Row>
      </Section>
      <Notice tone="info" title={t('getStarted.done.tryTitle')}>
        {t('getStarted.done.tryBody')}
      </Notice>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => void tryTask()}>
          <ArrowRight className="rtl:-scale-x-100" /> {t('getStarted.done.tryButton')}
        </Button>
        <Button type="button" variant="ghost" onClick={onRestart}>
          <RotateCcw /> {t('getStarted.done.again')}
        </Button>
      </div>
      {msg && <p className="text-xs text-danger">{msg}</p>}
    </div>
  );
}

export function GetStartedPage() {
  const { t } = useTranslation('settingsPages');
  const providers = useSettings((s) => s.settings.providers);
  const roles = useSettings((s) => s.settings.roles);
  const onboardingDone = useSettings((s) => s.settings.onboardingDone);
  const update = useSettings((s) => s.update);
  const [step, setStep] = useState<StepId>(() => {
    const s = readStored(STEP_KEY);
    return (STEPS as readonly string[]).includes(s ?? '') ? (s as StepId) : 'welcome';
  });
  const [providerId, setProviderId] = useState<string | null>(() => readStored(PROVIDER_KEY));
  const [testOk, setTestOk] = useState<boolean | null>(null);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  // Nothing left to grant (Linux, Windows; macOS once the permissions are given): after a passing
  // test the wizard can finish at once, the remaining steps only hold working defaults.
  const [permsReady, setPermsReady] = useState(false);
  const services = useServices();
  useEffect(() => {
    if (!services || step !== 'test') return;
    let live = true;
    services.platform.system
      .permissions()
      .then((ps) => live && setPermsReady(ps.every((p) => p.state === 'granted' || p.state === 'not-needed')))
      .catch(() => live && setPermsReady(false));
    return () => {
      live = false;
    };
  }, [services, step]);

  const provider = providers.find((p) => p.id === providerId) ?? null;
  const preset = provider ? getPreset(provider.kind) : undefined;
  const idx = STEPS.indexOf(step);

  const go = useCallback((s: StepId) => {
    setStep(s);
    writeStored(STEP_KEY, s);
  }, []);
  const choose = (p: ProviderConfig) => {
    // Every role gets this provider's recommended model right away (refined from the live list after the test).
    applyProviderDefaults(p);
    setProviderId(p.id);
    writeStored(PROVIDER_KEY, p.id);
    setTestOk(null);
    setTestResult(null);
    go('key');
  };

  const finish = () => {
    update({ onboardingDone: true });
    writeStored(STEP_KEY, null);
    writeStored(PROVIDER_KEY, null);
  };
  const skipAll = () => {
    finish();
    go('done');
  };
  const restart = () => {
    update({ onboardingDone: false });
    setTestOk(null);
    go('welcome');
  };

  // Steps that need a provider fall back to the provider choice when it vanished.
  useEffect(() => {
    if (!provider && (step === 'key' || step === 'test')) setStep('provider');
  }, [provider, step]);

  // A provider that needs a key needs it whatever the base URL, unless that URL is a local relay /
  // proxy (which holds the key itself): typing an address must not let the user skip the key.
  const needsKey = !!preset?.needsApiKey && !provider?.apiKeyRef && !isLocalBaseUrl(provider?.baseUrl);
  const needsUrl = provider && !preset?.defaultBaseUrl && !provider.baseUrl?.trim() && provider.kind !== 'local';
  const nextDisabled =
    (step === 'key' && (!!needsKey || !!needsUrl || (provider ? !isValidBaseUrl(provider.baseUrl ?? '') : true))) ||
    (step === 'test' && testOk === null) ||
    (step === 'models' && !roles.orchestrator);
  const nextHint =
    step === 'key' && needsKey
      ? provider?.baseUrl?.trim()
        ? t('getStarted.hints.needKeyCustomUrl', { provider: provider.label })
        : t('getStarted.hints.needKey')
      : step === 'key' && needsUrl ? t('getStarted.hints.needUrl') : step === 'test' && testOk === null ? t('getStarted.hints.needTest') : step === 'models' && !roles.orchestrator ? t('getStarted.hints.needOrchestrator') : null;

  const next = () => {
    if (step === 'done') return;
    const n = STEPS[idx + 1] as StepId;
    if (n === 'done') finish();
    go(n);
  };
  const back = () => idx > 0 && go(STEPS[idx - 1] as StepId);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5 px-8 py-7">
      <header className="flex items-center gap-4">
        <div className="flex shrink-0 flex-col items-center gap-1.5">
          <BrandMark className="size-14" />
          <VersionTag testId="onboarding-version" />
        </div>
        <div className="min-w-0 space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">{t('getStarted.title')}</h1>
          <p className="text-sm text-dim">{t('getStarted.description')}</p>
        </div>
      </header>

      {onboardingDone && step !== 'done' && (
        <Notice tone="good" title={t('getStarted.alreadyDoneTitle')}>
          {t('getStarted.alreadyDone')}
        </Notice>
      )}

      <nav aria-label={t('getStarted.stepsLabel')}>
        <ol className="flex flex-wrap gap-1.5">
          {STEPS.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                aria-current={s === step ? 'step' : undefined}
                onClick={() => go(s)}
                className={cn(
                  'flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                  s === step ? 'border-brand bg-brand-soft text-brand-text' : i < idx ? 'border-line text-foreground' : 'border-line text-dim',
                )}
              >
                <span className={cn('flex size-4 items-center justify-center rounded-full text-2xs', i < idx ? 'bg-good text-brand-fg' : 'bg-surface-sunken')}>{i < idx ? <Check className="size-3" /> : i + 1}</span>
                {t(`getStarted.steps.${s}`)}
              </button>
            </li>
          ))}
        </ol>
      </nav>

      <section aria-live="polite" className="rounded-xl border border-line bg-surface p-6 shadow-[0_1px_2px_oklch(0.2_0.02_245/0.05)]">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h2 className="text-base font-semibold">{t(`getStarted.steps.${step}`)}</h2>
          {/* First thing on the first screen (and on its first line), so a user who does not read
              English switches before reading anything else; "Follow the system" is in Settings → General. */}
          {step === 'welcome' && (
            <div className="flex flex-wrap items-center gap-2 text-sm font-medium" data-testid="onboarding-language" title={t('getStarted.languageHint')}>
              <LanguageLabel />
              <LanguagePicker size="sm" includeSystem={false} />
            </div>
          )}
        </div>
        {step === 'welcome' && <Welcome />}
        {step === 'provider' && <ChooseProvider onChosen={choose} selectedKind={provider?.kind ?? null} />}
        {step === 'key' && provider && <KeyStep provider={provider} />}
        {step === 'test' && provider && (
          <div className="space-y-3">
            <p className="text-sm text-dim">{t('getStarted.test.intro')}</p>
            <TestPanel
              provider={provider}
              autoRun
              onResult={(r) => {
                setTestResult(r);
                setTestOk(r.ok);
                if (r.ok && services) {
                  void services.router
                    .listModelsDetailed(provider)
                    .then((l) => l.source !== 'suggested' && applyProviderDefaults(provider, l.models))
                    .catch(() => undefined);
                }
              }}
            />
            {testResult && !testResult.ok && <p className="text-xs text-dim">{t('getStarted.test.continueAnyway')}</p>}
          </div>
        )}
        {step === 'models' && <ModelsStep />}
        {step === 'permissions' && <PermissionsStep />}
        {step === 'autonomy' && (
          <div className="space-y-3" data-testid="onboarding-autonomy">
            <p className="text-sm text-dim">{t('getStarted.autonomy.intro')}</p>
            <AutonomySection compact />
          </div>
        )}
        {step === 'shortcuts' && <ShortcutsStep />}
        {step === 'done' && <Done onRestart={restart} />}
      </section>

      <footer className="flex items-center justify-between gap-3">
        <div className="flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={back} disabled={idx === 0}>
            <ArrowLeft className="rtl:-scale-x-100" /> {t('getStarted.back')}
          </Button>
          {step !== 'done' && (
            <Button type="button" variant="ghost" size="sm" onClick={skipAll}>
              {t('getStarted.skipAll')}
            </Button>
          )}
        </div>
        <div className="flex items-center gap-3">
          {nextHint && <span className="text-xs text-dim">{nextHint}</span>}
          {step !== 'done' && step !== 'provider' && (
            <>
              {step !== 'welcome' && step !== 'key' && step !== 'test' && (
                <Button type="button" variant="ghost" size="sm" onClick={next}>
                  {t('getStarted.skipStep')}
                </Button>
              )}
              {step === 'test' && testOk === true && permsReady && (
                <Button type="button" variant="outline" onClick={skipAll} data-testid="wizard-finish-early">
                  <Check /> {t('getStarted.finish')}
                </Button>
              )}
              <Button type="button" onClick={next} disabled={nextDisabled} data-testid="wizard-next">
                {step === 'shortcuts' ? t('getStarted.finish') : step === 'welcome' ? t('getStarted.start') : t('getStarted.next')} <ArrowRight className="rtl:-scale-x-100" />
              </Button>
            </>
          )}
        </div>
      </footer>
    </div>
  );
}

export default GetStartedPage;
