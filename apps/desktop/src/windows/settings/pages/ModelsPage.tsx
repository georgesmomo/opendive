/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Loader2, PlayCircle, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { checkRoleBindings, getPreset, rolePresets, type CursorSpeed, type ModelBinding, type ReasoningEffort, type RoleSettings, type RoleTestResult } from '@opendive/core';
import { getBus } from '@/app/bus';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useSettings } from '@/settings/store';
import { SelectControl, SelectRow } from './components/fields';
import { Notice, Page, PageHeader, Row, Section } from './components/layout';
import { ModelPicker, type PickedModel, type PickerRole } from './components/ModelPicker';
import { discoverAllModels, useResolvedModel } from './lib/models';
import { getVoiceRoleTest, useServices } from './lib/services';

type ChatRole = 'orchestrator' | 'vision' | 'fast';
type AnyRole = PickerRole;

const DEFAULT = '__default__';

/** Empty string = "use the provider default" (property removed). */
function OptionalNumber({ label, hint, value, onCommit, min, max, step, integer, placeholder }: { label: string; hint?: string; value: number | undefined; onCommit: (v: number | undefined) => void; min: number; max: number; step?: number; integer?: boolean; placeholder: string }) {
  const { t } = useTranslation('settingsPages');
  const id = useId();
  const [text, setText] = useState(value === undefined ? '' : String(value));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setText((cur) => (cur.trim() !== '' && Number(cur) === value ? cur : value === undefined ? '' : String(value)));
  }, [value]);
  return (
    <Row label={label} hint={hint} htmlFor={id} error={error}>
      <Input
        id={id}
        type="number"
        className="w-56 text-right tabular-nums"
        value={text}
        min={min}
        max={max}
        step={step}
        placeholder={placeholder}
        aria-invalid={!!error || undefined}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          if (raw.trim() === '') {
            setError(null);
            onCommit(undefined);
            return;
          }
          const n = Number(raw);
          if (!Number.isFinite(n)) return setError(t('common.errors.number'));
          if (integer && !Number.isInteger(n)) return setError(t('common.errors.integer'));
          if (n < min) return setError(t('common.errors.min', { min }));
          if (n > max) return setError(t('common.errors.max', { max }));
          setError(null);
          onCommit(n);
        }}
      />
    </Row>
  );
}

function useRoles() {
  const roles = useSettings((s) => s.settings.roles);
  const update = useSettings((s) => s.update);
  return { roles, update };
}

function stripUndefined<T extends object>(o: T): T {
  const out = { ...o } as Record<string, unknown>;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out as T;
}

function ChatParams({ role, binding }: { role: ChatRole | 'realtime'; binding: ModelBinding }) {
  const { t } = useTranslation('settingsPages');
  const { update } = useRoles();
  const patch = (p: Partial<ModelBinding>) => update({ roles: { [role]: stripUndefined({ ...binding, ...p }) } });
  const resolved = useResolvedModel(binding);
  return (
    <>
      <OptionalNumber label={t('models.temperature')} hint={t('models.temperatureHint')} value={binding.temperature} min={0} max={2} step={0.1} placeholder={t('models.providerDefault')} onCommit={(v) => patch({ temperature: v })} />
      <Row label={t('models.reasoningEffort')} hint={resolved.capabilities.reasoning === false ? t('models.reasoningUnsupported') : t('models.reasoningHint')}>
        <SelectControl
          value={binding.reasoningEffort ?? DEFAULT}
          ariaLabel={`${t(`models.roles.${role}.title`)} - ${t('models.reasoningEffort')}`}
          options={[
            { value: DEFAULT, label: t('models.providerDefault') },
            ...(['none', 'low', 'medium', 'high'] as ReasoningEffort[]).map((e) => ({ value: e, label: t(`models.effort.${e}`) })),
          ]}
          onChange={(v) => patch({ reasoningEffort: v === DEFAULT ? undefined : (v as ReasoningEffort) })}
        />
      </Row>
      <OptionalNumber label={t('models.maxOutputTokens')} hint={t('models.maxOutputTokensHint')} value={binding.maxOutputTokens} min={1} max={1_000_000} integer placeholder={t('models.providerDefault')} onCommit={(v) => patch({ maxOutputTokens: v })} />
    </>
  );
}

function FallbackList({ role }: { role: ChatRole }) {
  const { t } = useTranslation('settingsPages');
  const { roles, update } = useRoles();
  const providers = useSettings((s) => s.settings.providers);
  const list = roles.fallbacks?.[role] ?? [];
  const primary = roles[role];
  const set = (next: ModelBinding[]) => {
    const fallbacks = { ...(roles.fallbacks ?? {}) };
    if (next.length) fallbacks[role] = next;
    else delete fallbacks[role];
    update({ roles: { fallbacks } });
  };
  const add = () => {
    const candidate = providers
      .filter((p) => p.enabled && (getPreset(p.kind)?.roles ?? []).includes(role))
      .map((p) => ({ p, m: getPreset(p.kind)?.suggestedModels?.[role]?.find((m) => !(primary && primary.providerId === p.id && primary.model === m)) }))
      .find((c) => c.m);
    if (candidate?.m) set([...list, { providerId: candidate.p.id, model: candidate.m }]);
    else if (primary) set([...list, { providerId: primary.providerId, model: primary.model }]);
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...list];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x as ModelBinding);
    set(next);
  };
  return (
    <Row label={t('models.fallbacks')} hint={t('models.fallbacksHint')} stacked>
      <div className="w-full space-y-2">
        {list.map((b, i) => (
          <div key={i} className="flex items-start gap-2 rounded-md border border-line p-2">
            <span className="mt-1.5 w-4 text-xs tabular-nums text-dim">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <ModelPicker role={role} ariaPrefix={`${t(`models.roles.${role}.title`)} ${t('models.fallback')} ${i + 1}`} value={b} onChange={(v) => v && set(list.map((x, j) => (j === i ? { ...x, ...v } : x)))} />
            </div>
            <Button type="button" variant="ghost" size="icon-sm" disabled={i === 0} aria-label={t('models.moveUp')} onClick={() => move(i, -1)}>
              <ArrowUp />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" disabled={i === list.length - 1} aria-label={t('models.moveDown')} onClick={() => move(i, 1)}>
              <ArrowDown />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('models.removeFallback')} onClick={() => set(list.filter((_, j) => j !== i))}>
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={add} disabled={!primary}>
          <Plus /> {t('models.addFallback')}
        </Button>
      </div>
    </Row>
  );
}

/** "Test" action: a tiny real call with this role's model (image for vision, tool call for the orchestrator). */
function RoleTest({ role, binding }: { role: AnyRole; binding: ModelBinding }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<RoleTestResult | null>(null);
  const speech = role === 'stt' || role === 'tts' || role === 'realtime';
  const voiceTest = getVoiceRoleTest(services);
  useEffect(() => setRes(null), [binding.providerId, binding.model]);
  // The realtime engine has no tiny check yet: only stt / tts run a real test here.
  if (role === 'realtime' || (speech && !voiceTest)) {
    return (
      <Row label={t('models.test.label')} hint={t('models.test.voiceHint')}>
        <span className="text-xs text-dim">{t('models.test.voiceDeferred')}</span>
      </Row>
    );
  }
  const run = async () => {
    if (!services) return;
    setBusy(true);
    setRes(null);
    try {
      const r = speech && voiceTest ? await voiceTest(role, binding) : await services.router.testRole(role, binding);
      setRes(r);
    } catch (e) {
      setRes({ ok: false, error: { code: 'unknown', message: e instanceof Error ? e.message : String(e) } });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row label={t('models.test.label')} hint={t(`models.test.hint.${role}`)} stacked>
      <div className="w-full space-y-1.5">
        <Button type="button" variant="outline" size="sm" disabled={!services || busy} onClick={() => void run()} aria-label={`${t(`models.roles.${role}.title`)} - ${t('models.test.run')}`}>
          {busy ? <Loader2 className="animate-spin" /> : <PlayCircle />} {t('models.test.run')}
        </Button>
        {res?.ok && (
          <Notice tone="good" role="status">
            {t('models.test.ok', { ms: res.latencyMs ?? 0 })}
            {res.reply ? ` ${t('models.test.reply', { reply: res.reply })}` : ''}
            {res.audioBytes ? ` ${t('models.test.audio', { kb: (res.audioBytes / 1024).toFixed(1), s: ((res.audioMs ?? 0) / 1000).toFixed(1) })}` : ''}
            {res.transcript ? ` ${t('models.test.transcript', { text: res.transcript })}` : ''}
            {res.usage?.costUsd !== undefined ? ` ${t('models.test.cost', { cost: res.usage.costUsd.toFixed(5) })}` : ''}
          </Notice>
        )}
        {res && !res.ok && res.error && (
          <Notice tone="danger" title={t('models.test.failed')}>
            {t(`models.test.err.${res.error.code}`, { defaultValue: res.error.message, message: res.error.message, model: binding.model })}
            {res.error.detail && <span className="mt-1 block font-mono text-2xs">{res.error.detail}</span>}
          </Notice>
        )}
      </div>
    </Row>
  );
}

/**
 * The spoken language has ONE setting, `voice.language` (Settings → Voice): this row only shows it
 * and links there. Older versions had a free-text "Language hint" here (`roles.stt.language`) that
 * could disagree with it; a value left there is moved to `voice.language` once (when the user never
 * chose a spoken language) and removed, so the two screens can never disagree.
 */
function SpokenLanguage() {
  const { t, i18n } = useTranslation('settingsPages');
  const voiceLanguage = useSettings((s) => s.settings.voice.language);
  const languageSet = useSettings((s) => s.settings.voice.languageSet);
  const uiLanguage = useSettings((s) => s.settings.general.language);
  const legacy = useSettings((s) => (s.settings.roles.stt as { language?: string } | null)?.language);
  const update = useSettings((s) => s.update);
  const stt = useSettings((s) => s.settings.roles.stt);

  useEffect(() => {
    if (legacy === undefined || !stt) return;
    const code = legacy.trim().toLowerCase();
    const { language: _dropped, ...rest } = stt as typeof stt & { language?: string };
    const moveIt = languageSet !== true && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(code) && code !== 'ui';
    update({ roles: { stt: rest } as Partial<RoleSettings>, ...(moveIt ? { voice: { language: code, languageSet: true } } : {}) });
  }, [legacy, languageSet, stt, update]);

  const name = (code: string | undefined) => {
    if (!code) return '?';
    try {
      return new Intl.DisplayNames([i18n.language], { type: 'language' }).of(code) ?? code;
    } catch {
      return code;
    }
  };
  const v = voiceLanguage?.trim().toLowerCase() || 'ui';
  const uiCode = (uiLanguage === 'system' ? (typeof navigator !== 'undefined' ? navigator.language : undefined) : uiLanguage)?.split(/[-_]/)[0];
  const label = v === 'ui' ? t('voice.langUi', { language: name(uiCode) }) : v === 'auto' ? t('voice.langAuto') : name(v);
  const openVoice = () => getBus().publish({ type: 'open-settings', page: 'voice' }, { self: true });
  return (
    <Row label={t('voice.language')} hint={t('models.sttLanguageFromVoice')}>
      <div className="flex items-center gap-2">
        <span className="text-sm" data-testid="stt-spoken-language">
          {label}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={openVoice}>
          {t('models.sttLanguageChange')}
        </Button>
      </div>
    </Row>
  );
}

function RoleCard({ role }: { role: AnyRole }) {
  const { t } = useTranslation('settingsPages');
  const { roles, update } = useRoles();
  const binding = roles[role] as (ModelBinding & { language?: string; voice?: string; speed?: number }) | null;
  const nullLabel =
    role === 'vision' || role === 'fast' ? t('models.sameAsOrchestrator') : role === 'realtime' ? t('models.noRealtime') : role === 'stt' || role === 'tts' ? t('models.onDeviceDefault') : undefined;
  const title = t(`models.roles.${role}.title`);

  const setPicked = (v: PickedModel | null) => {
    update({ roles: { [role]: v ? { ...(binding ?? {}), ...v } : null } as Partial<RoleSettings> });
  };
  const patch = (p: Record<string, unknown>) => binding && update({ roles: { [role]: stripUndefined({ ...binding, ...p }) } as Partial<RoleSettings> });

  return (
    <Section title={title} description={t(`models.roles.${role}.description`)}>
      <Row label={t('models.model')} stacked>
        <ModelPicker role={role} ariaPrefix={title} value={binding ? { providerId: binding.providerId, model: binding.model } : null} onChange={setPicked} nullLabel={nullLabel} />
      </Row>
      {binding && (role === 'orchestrator' || role === 'vision' || role === 'fast' || role === 'realtime') && <ChatParams role={role} binding={binding} />}
      {role === 'stt' && <SpokenLanguage />}
      {binding && role === 'tts' && (
        <>
          <Row label={t('models.ttsVoice')} hint={t('models.ttsVoiceHint')}>
            <Input className="w-40" value={binding.voice ?? ''} placeholder={t('models.providerDefault')} aria-label={t('models.ttsVoice')} onChange={(e) => patch({ voice: e.target.value.trim() || undefined })} />
          </Row>
          <OptionalNumber label={t('models.ttsSpeed')} value={binding.speed} min={0.25} max={4} step={0.05} placeholder="1.0" onCommit={(v) => patch({ speed: v })} />
        </>
      )}
      {binding && <RoleTest role={role} binding={binding} />}
      {(role === 'orchestrator' || role === 'vision' || role === 'fast') && binding && <FallbackList role={role} />}
    </Section>
  );
}

export function Warnings() {
  const { t } = useTranslation('settingsPages');
  const { roles } = useRoles();
  const providers = useSettings((s) => s.settings.providers);
  const update = useSettings((s) => s.update);
  const orch = useResolvedModel(roles.orchestrator);
  const vis = useResolvedModel(roles.vision);
  const issues = useMemo(() => checkRoleBindings({ providers, roles }), [providers, roles]);
  const fixable = issues.filter((i) => i.suggestion);
  // vision: when the (fixed) orchestrator reads images itself, "same as orchestrator" is the right fix.
  const visionToNull = orch.capabilities.vision === true || issues.some((i) => i.role === 'orchestrator' && i.suggestion);
  const fixed = (i: (typeof issues)[number]) => (i.role === 'vision' && visionToNull ? null : { ...((roles[i.role] as ModelBinding | null) ?? {}), ...i.suggestion });
  const orchUnusable = issues.some((i) => i.role === 'orchestrator');
  const fixAll = () => {
    const patch: Record<string, unknown> = {};
    for (const i of fixable) patch[i.role] = fixed(i);
    update({ roles: patch as Partial<RoleSettings> });
  };
  return (
    <div className="space-y-2">
      {issues.map((i) => (
        <Notice key={i.role} tone="danger" title={t('models.issue.title', { role: t(`models.roles.${i.role}.title`), model: i.binding.model })}>
          <span className="block">{t(`models.reason.${i.reason}`)}</span>
          {i.suggestion && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="mt-1.5"
              onClick={() => update({ roles: { [i.role]: fixed(i) } as Partial<RoleSettings> })}
            >
              {i.role === 'vision' && visionToNull ? t('models.issue.useOrchestrator') : t('models.useRecommended', { model: i.suggestion.model })}
            </Button>
          )}
        </Notice>
      ))}
      {fixable.length > 1 && (
        <Button type="button" size="sm" onClick={fixAll}>
          {t('models.issue.fixAll', { count: fixable.length })}
        </Button>
      )}
      {!roles.orchestrator && (
        <Notice tone="warn" title={t('models.warn.noOrchestratorTitle')}>
          {t('models.warn.noOrchestrator')}
        </Notice>
      )}
      {/* An orchestrator that cannot chat at all already has its red notice above: no extra tools/vision noise. */}
      {roles.orchestrator && !orchUnusable && orch.capabilities.tools === false && (
        <Notice tone="danger" title={t('models.warn.noToolsTitle')}>
          {t('models.warn.noTools', { model: roles.orchestrator.model })}
        </Notice>
      )}
      {roles.orchestrator && !orchUnusable && !roles.vision && orch.capabilities.vision === false && (
        <Notice tone="warn" title={t('models.warn.noVisionTitle')}>
          {t('models.warn.noVision', { model: roles.orchestrator.model })}
        </Notice>
      )}
      {roles.vision && vis.capabilities.vision === false && (
        <Notice tone="warn" title={t('models.warn.visionNotVisionTitle')}>
          {t('models.warn.visionNotVision', { model: roles.vision.model })}
        </Notice>
      )}
    </div>
  );
}

export function Presets({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const providers = useSettings((s) => s.settings.providers);
  const update = useSettings((s) => s.update);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<{ tone: 'good' | 'warn'; text: string } | null>(null);

  const apply = async (id: (typeof rolePresets)[number]['id']) => {
    if (!services) return;
    setBusy(id);
    setStatus(null);
    const preset = rolePresets.find((p) => p.id === id);
    if (!preset) return;
    let provs = providers;
    // The on-device engines (Whisper / Supertonic) need their provider entry to be bound by id.
    if (id === 'local' && !provs.some((p) => p.kind === 'local')) {
      const local = { id: 'local', kind: 'local' as const, label: 'On-device (offline)', enabled: true };
      provs = [...provs, local];
      update({ providers: provs });
    }
    const models = await discoverAllModels(services, provs);
    const res = preset.apply(provs, models);
    if (Object.keys(res.roles).length) update({ roles: res.roles });
    setBusy(null);
    setStatus(
      res.missing.length
        ? { tone: 'warn', text: t('models.presets.appliedMissing', { name: t(`models.presets.${id}.name`), missing: res.missing.map((m) => t(`models.roles.${m}.title`)).join(', ') }) }
        : { tone: 'good', text: t('models.presets.applied', { name: t(`models.presets.${id}.name`) }) },
    );
  };

  const body = (
    <>
      <div className="grid gap-2 p-4 sm:grid-cols-2">
        {rolePresets.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={!services || busy !== null || providers.filter((x) => x.enabled).length === 0}
            onClick={() => void apply(p.id)}
            className="flex flex-col items-start gap-1 rounded-lg border border-line p-3 text-left outline-none hover:bg-surface-2 focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="flex items-center gap-2 text-sm font-medium">
              {busy === p.id ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4 text-brand" />} {t(`models.presets.${p.id}.name`)}
            </span>
            <span className="text-xs text-dim">{t(`models.presets.${p.id}.description`)}</span>
          </button>
        ))}
      </div>
      {providers.filter((x) => x.enabled).length === 0 && <p className="px-4 pb-3 text-xs text-dim">{t('models.presets.needProviders')}</p>}
      {status && (
        <div className="px-4 pb-4">
          <Notice tone={status.tone} role="status">
            {status.text}
          </Notice>
        </div>
      )}
    </>
  );
  return compact ? (
    <div className="rounded-lg border border-line bg-surface">{body}</div>
  ) : (
    <Section title={t('models.presets.title')} description={t('models.presets.description')}>
      {body}
    </Section>
  );
}

export function ModelsPage() {
  const { t } = useTranslation('settingsPages');
  const speed = useSettings((s) => s.settings.speed);
  const update = useSettings((s) => s.update);
  return (
    <Page>
      <PageHeader title={t('models.title')} description={t('models.description')} />
      <Presets />
      <Warnings />
      {(['orchestrator', 'vision', 'fast'] as AnyRole[]).map((r) => (
        <RoleCard key={r} role={r} />
      ))}
      {/* The realtime (speech-to-speech) engine is not implemented: no model picker that would do
          nothing, the same explanation as the disabled "Temps réel" engine in Settings → Voice. */}
      <Section title={t('models.roles.realtime.title')}>
        <div className="px-4 py-3" data-testid="realtime-unavailable">
          <Notice tone="warn" title={t('models.realtimeUnavailable.title')}>
            {t('models.realtimeUnavailable.body')}
          </Notice>
        </div>
      </Section>
      {(['stt', 'tts'] as AnyRole[]).map((r) => (
        <RoleCard key={r} role={r} />
      ))}
      <Section title={t('models.speed.title')} description={t('models.speed.description')}>
        <SelectRow
          label={t('models.speed.model')}
          hint={t('models.speed.modelHint')}
          value={speed.model}
          options={[
            { value: 'default', label: t('models.speed.default') },
            { value: 'fast', label: t('models.speed.fast') },
          ]}
          onChange={(v) => update({ speed: { model: v } })}
        />
        <SelectRow
          label={t('models.speed.cursor')}
          hint={t('models.speed.cursorHint')}
          value={speed.cursor}
          options={(['deliberate', 'balanced', 'fast', 'instant'] as CursorSpeed[]).map((c) => ({ value: c, label: t(`models.speed.cursors.${c}`) }))}
          onChange={(v) => update({ speed: { cursor: v } })}
        />
      </Section>
    </Page>
  );
}

export default ModelsPage;
