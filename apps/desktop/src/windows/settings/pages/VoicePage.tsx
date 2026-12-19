import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Loader2, Mic, MicOff, Volume2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  createTtsEngine, DEFAULT_ISOLATION, isRealtimeSupported, ISOLATION_LEVELS, LANGUAGES, resolveIsolation, resolveVoiceLanguage,
  type AudioDevice, type InputProbe, type LocalModelStatus, type VoiceIsolation, type VoiceTrigger,
} from '@opendive/core';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useSettings } from '@/settings/store';
import { NumberRow, SelectRow, SwitchRow, TextRow } from './components/fields';
import { Notice, Page, PageHeader, Row, Section } from './components/layout';
import { fmtInt, fmtPercent, unitLabel } from '@/i18n/format';
import { errMessage } from './lib/shell';
import { useServices } from './lib/services';
import { voiceLanguageLabel } from './lib/voiceLanguage';

/** Spoken languages offered: the interface languages of the registry (their speech code), then a few more the recognisers know. */
const REGISTRY_SPEECH = [...new Set(LANGUAGES.filter((l) => !l.pseudo).map((l) => l.speech))];
const LANGS = [...REGISTRY_SPEECH, ...['nl', 'pl', 'sv', 'uk', 'tr'].filter((c) => !REGISTRY_SPEECH.includes(c))];
const speechName = (code: string) => LANGUAGES.find((l) => !l.pseudo && l.speech === code && l.code.split('-')[0] === code)?.nativeName;
const DEFAULT_DEVICE = '__default__';

const PSEUDO = /^(null|lavrate|samplerate|speexrate|speex|upmix|vdownmix|usbstream|oss|jack|dmix|dsnoop|front|surround\d*|iec958|hdmi|sysdefault|plughw|hw|default:|cards|pipewire$|discard)/i;

/** Default first; ALSA pseudo entries hidden unless currently selected. */
export function visibleDevices(devices: AudioDevice[], selectedId?: string): AudioDevice[] {
  const real = devices.filter((d) => d.default || d.id === selectedId || !(PSEUDO.test(d.id) || PSEUDO.test(d.name)));
  return [...real].sort((a, b) => Number(b.default) - Number(a.default));
}

function useDevices() {
  const services = useServices();
  const [state, setState] = useState<{ inputs: AudioDevice[]; outputs: AudioDevice[]; error: string | null }>({ inputs: [], outputs: [], error: null });
  useEffect(() => {
    if (!services) return;
    let alive = true;
    Promise.all([services.platform.audio.inputDevices(), services.platform.audio.outputDevices()])
      .then(([inputs, outputs]) => alive && setState({ inputs, outputs, error: null }))
      .catch((e) => alive && setState({ inputs: [], outputs: [], error: errMessage(e) }));
    return () => {
      alive = false;
    };
  }, [services]);
  return state;
}

function DeviceRow({ kind, devices }: { kind: 'input' | 'output'; devices: AudioDevice[] }) {
  const { t } = useTranslation('settingsPages');
  const selected = useSettings((s) => (kind === 'input' ? s.settings.voice.inputDeviceId : s.settings.voice.outputDeviceId));
  const update = useSettings((s) => s.update);
  const list = visibleDevices(devices, selected);
  const missing = selected && !devices.some((d) => d.id === selected);
  return (
    <SelectRow
      label={t(`voice.${kind}Device`)}
      hint={missing ? t('voice.deviceMissing') : undefined}
      value={selected ?? DEFAULT_DEVICE}
      options={[
        { value: DEFAULT_DEVICE, label: t('voice.systemDefault') },
        ...list.map((d) => ({ value: d.id, label: d.default ? `${d.name} (${t('voice.default')})` : d.name })),
        ...(missing && selected ? [{ value: selected, label: selected }] : []),
      ]}
      onChange={(v) => update({ voice: kind === 'input' ? { inputDeviceId: v === DEFAULT_DEVICE ? undefined : v } : { outputDeviceId: v === DEFAULT_DEVICE ? undefined : v } })}
    />
  );
}

function MicTest({ deviceId }: { deviceId?: string }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [on, setOn] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const stopRef = useRef<(() => void) | null>(null);

  const stop = useCallback(async () => {
    stopRef.current?.();
    stopRef.current = null;
    setOn(false);
    setLevel(0);
    try {
      await services?.platform.audio.stopCapture();
    } catch {
      /* already stopped */
    }
  }, [services]);

  useEffect(() => () => void stop(), [stop]);

  const [result, setResult] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Native probe: its own stream (a hands-free session keeps listening), statistics at the end. */
  const probe = async () => {
    const audio = services?.platform.audio;
    if (!audio?.probeInput) return;
    setError(null);
    setResult(null);
    setProbing(true);
    try {
      const p = await audio.probeInput({ ...(deviceId ? { deviceId } : {}), ms: MIC_TEST_MS }, (l) => alive.current && setLevel(Math.max(0, Math.min(1, l))));
      if (!alive.current) return;
      const verdict = micTestVerdict(p);
      if (verdict.ok) setResult(t(`voice.micTest.${verdict.key}`, verdict.values));
      else setError(t(`voice.micTest.${verdict.key}`, verdict.values));
    } catch (e) {
      if (alive.current) setError(t('voice.micTest.failed', { detail: errMessage(e) }));
    } finally {
      if (alive.current) {
        setProbing(false);
        setLevel(0);
      }
    }
  };

  const start = async () => {
    if (!services) return;
    if (services.platform.audio.probeInput) return probe();
    setError(null);
    try {
      const off = services.platform.audio.onLevel((l) => setLevel(Math.max(0, Math.min(1, l))));
      const timer = setTimeout(() => void stop(), 10_000);
      stopRef.current = () => {
        off();
        clearTimeout(timer);
      };
      await services.platform.audio.startCapture({ deviceId, vad: false });
      setOn(true);
    } catch (e) {
      stopRef.current?.();
      stopRef.current = null;
      setError(errMessage(e));
    }
  };

  return (
    <Row label={t('voice.testMic')} hint={result ?? t('voice.testMicHint')} error={error}>
      <div className="h-2 w-32 overflow-hidden rounded-full bg-surface-sunken" role="meter" aria-label={t('voice.level')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)} data-testid="mic-test-level">
        <div className="h-full bg-good transition-[width] duration-100" style={{ width: `${Math.round(level * 100)}%` }} />
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => void (on ? stop() : start())} disabled={!services || probing} data-testid="mic-test-button">
        {probing ? <Loader2 className="animate-spin" /> : on ? <MicOff /> : <Mic />} {probing ? t('voice.micTest.listening') : on ? t('voice.stop') : t('voice.start')}
      </Button>
    </Row>
  );
}

const MIC_TEST_MS = 6000;

/** What the microphone test tells the user. Exported for tests. */
export function micTestVerdict(p: InputProbe): { ok: boolean; key: string; values: Record<string, string | number> } {
  const device = p.device;
  if (!p.samples) return { ok: false, key: 'noAudio', values: { device } };
  if (p.maxGapMs > 1000) return { ok: false, key: 'choppy', values: { device, gap: fmtInt(p.maxGapMs) } };
  if (p.levelMax < 0.15) return { ok: false, key: 'quiet', values: { device, db: fmtInt(p.peakDbfs) } };
  return { ok: true, key: 'ok', values: { device, db: fmtInt(p.rmsDbfs), peak: fmtInt(p.peakDbfs) } };
}

/** The voice was made but the speakers could not play it (its message is the whole sentence shown). */
class PlaybackError extends Error {}

function VoiceTest() {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const lang = useSettings((s) => resolveVoiceLanguage(s.settings));
  const tts = useSettings((s) => s.settings.roles.tts);
  const providers = useSettings((s) => s.settings.providers);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const run = async () => {
    if (!services) return;
    setBusy(true);
    setError(null);
    setResult(null);
    const { platform } = services;
    try {
      // The engine the conversation uses (cloud or local), not always the local one.
      const engine = createTtsEngine(tts, { getProviders: () => providers, secrets: platform.secrets, fetch: platform.fetch, audio: platform.audio });
      let chunks = 0;
      for await (const chunk of engine.synthesize(t('voice.testPhrase'), { ...(tts?.voice ? { voice: tts.voice } : {}), ...(tts?.speed ? { speed: tts.speed } : {}), ...(lang ? { language: lang } : {}) })) {
        try {
          await platform.audio.play(chunk);
        } catch (e) {
          // a whole sentence of its own (not a fragment slipped into "Test failed: …")
          throw new PlaybackError(t('voice.voiceTest.playbackError', { detail: errMessage(e) }), { cause: e });
        }
        chunks++;
      }
      if (!chunks) throw new Error(t('voice.voiceTest.empty'));
      setResult(t('voice.voiceTest.ok', { engine: engine.id }));
    } catch (e) {
      setError(e instanceof PlaybackError ? e.message : t('voice.voiceTest.failed', { detail: errMessage(e) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Row label={t('voice.testVoice')} hint={result ?? t('voice.testVoiceHint')} error={error}>
      <Button type="button" variant="outline" size="sm" disabled={busy || !services} onClick={() => void run()} data-testid="voice-test-button">
        {busy ? <Loader2 className="animate-spin" /> : <Volume2 />} {t('voice.play')}
      </Button>
    </Row>
  );
}

function LocalModels() {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [models, setModels] = useState<LocalModelStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!services) return;
    let alive = true;
    services.platform.audio
      .localModels()
      .then((m) => alive && setModels(m))
      .catch((e) => alive && (setModels([]), setError(errMessage(e))));
    const off = services.platform.audio.onLocalModelProgress((s) => setModels((cur) => (cur ? cur.map((m) => (m.id === s.id ? { ...m, ...s } : m)) : cur)));
    return () => {
      alive = false;
      off();
    };
  }, [services]);

  const download = async (id: string) => {
    if (!services) return;
    setErrors((e) => ({ ...e, [id]: '' }));
    setModels((cur) => cur?.map((m) => (m.id === id ? { ...m, progress: 0 } : m)) ?? cur);
    try {
      await services.platform.audio.downloadLocalModel(id);
      const fresh = await services.platform.audio.localModels();
      setModels(fresh);
    } catch (e) {
      setErrors((x) => ({ ...x, [id]: errMessage(e) }));
      setModels((cur) => cur?.map((m) => (m.id === id ? { ...m, progress: undefined } : m)) ?? cur);
    }
  };

  return (
    <Section title={t('voice.localTitle')} description={t('voice.localDescription')}>
      {models === null && <p className="px-4 py-3 text-sm text-dim">{t('common.loading')}</p>}
      {error && (
        <div className="px-4 py-3">
          <Notice tone="danger">{error}</Notice>
        </div>
      )}
      {models?.length === 0 && !error && <p className="px-4 py-3 text-sm text-dim">{t('voice.noLocalModels')}</p>}
      {models?.map((m) => {
        const downloading = m.progress !== undefined && !m.installed;
        return (
          <div key={m.id} className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-medium">
                {m.label}
                <Badge variant="outline" className="text-2xs">
                  {t(`voice.kinds.${m.kind}`)}
                </Badge>
              </div>
              <div className="text-xs text-dim">
                {t('voice.size', { mb: fmtInt(m.sizeMb) })} · {m.installed ? t('voice.installed') : t('voice.notInstalled')}
              </div>
              {errors[m.id] && (
                <p role="alert" className="mt-1 text-xs text-danger">
                  {errors[m.id]}
                </p>
              )}
            </div>
            {m.installed ? (
              <Badge className="bg-good-soft text-good">{t('voice.installed')}</Badge>
            ) : downloading ? (
              <div className="flex w-40 items-center gap-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((m.progress ?? 0) * 100)} aria-label={t('voice.downloading', { name: m.label })}>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-sunken">
                  <div className="h-full bg-brand" style={{ width: `${Math.round((m.progress ?? 0) * 100)}%` }} />
                </div>
                <span className="w-10 text-end text-xs tabular-nums text-dim">{fmtPercent(m.progress ?? 0)}</span>
              </div>
            ) : (
              <Button type="button" variant="outline" size="sm" onClick={() => void download(m.id)}>
                <Download /> {t('voice.download')}
              </Button>
            )}
          </div>
        );
      })}
    </Section>
  );
}

const ISO_TEST_MS = 15_000;
const ISO_BARS = 48;

/**
 * "Isolation de la voix": one slider from permissive to strict (applied live, also to a running
 * conversation), a live meter that shows what the app takes for the voice (colour) and for noise
 * (grey) while the user talks, and what speech may do while a task runs.
 */
function IsolationSection() {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const voice = useSettings((s) => s.settings.voice);
  const update = useSettings((s) => s.update);
  const level = resolveIsolation(voice);
  const index = ISOLATION_LEVELS.indexOf(level);
  const [bars, setBars] = useState<Array<{ level: number; voice: boolean }>>([]);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState({ voice: 0, total: 0 });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const choose = (l: VoiceIsolation) => {
    update({ voice: { isolation: l } });
    // live: the running conversation and the test below use it at once
    void services?.platform.audio.setIsolation?.(l).catch(() => undefined);
  };

  const test = async () => {
    const audio = services?.platform.audio;
    if (!audio?.probeInput || testing) return;
    setError(null);
    setBars([]);
    setCounts({ voice: 0, total: 0 });
    setTesting(true);
    try {
      await audio.setIsolation?.(level).catch(() => undefined);
      await audio.probeInput(
        { ...(voice.inputDeviceId ? { deviceId: voice.inputDeviceId } : {}), ms: ISO_TEST_MS },
        undefined,
        (a) => {
          if (!alive.current) return;
          setBars((b) => [...b.slice(1 - ISO_BARS), { level: a.level, voice: a.speech }]);
          setCounts((c) => ({ voice: c.voice + (a.speech ? 1 : 0), total: c.total + 1 }));
        },
      );
    } catch (e) {
      if (alive.current) setError(t('voice.isolation.testFailed', { detail: errMessage(e) }));
    } finally {
      if (alive.current) setTesting(false);
    }
  };

  const last = bars[bars.length - 1];
  return (
    <Section title={t('voice.isolation.title')} description={t('voice.isolation.description')}>
      <Row label={t('voice.isolation.level')} hint={t(`voice.isolation.levels.${level}Hint`)}>
        <div className="flex w-72 max-w-full flex-col gap-1">
          <input
            type="range"
            min={0}
            max={ISOLATION_LEVELS.length - 1}
            step={1}
            value={index}
            aria-label={t('voice.isolation.level')}
            aria-valuetext={t(`voice.isolation.levels.${level}`)}
            data-testid="isolation-slider"
            className="w-full accent-[var(--brand)]"
            onChange={(e) => choose(ISOLATION_LEVELS[Number(e.target.value)] ?? DEFAULT_ISOLATION)}
          />
          <div className="flex justify-between gap-x-1 text-[10px] leading-4 text-faint">
            {ISOLATION_LEVELS.map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => choose(l)}
                className={cn('whitespace-nowrap rounded', l === level ? 'font-semibold text-brand-text' : 'hover:text-foreground')}
                aria-pressed={l === level}
              >
                {t(`voice.isolation.levels.${l}`)}
              </button>
            ))}
          </div>
        </div>
      </Row>
      <Row
        label={t('voice.isolation.meter')}
        hint={testing ? t('voice.isolation.meterTalk', { pct: fmtInt(counts.total ? (100 * counts.voice) / counts.total : 0) }) : t('voice.isolation.meterHint')}
        error={error}
      >
        <div className="flex items-center gap-3">
          <span
            className="flex h-8 w-48 items-end gap-[2px] overflow-hidden rounded-md bg-surface-sunken px-1 py-1"
            role="img"
            aria-label={t('voice.isolation.meter')}
            data-testid="isolation-meter"
            data-heard={last ? (last.voice ? 'voice' : 'noise') : undefined}
          >
            {bars.map((b, i) => (
              <span key={i} className={cn('w-[2px] shrink-0 rounded-full', b.voice ? 'bg-brand' : 'bg-faint opacity-60')} style={{ height: `${Math.round(8 + b.level * 92)}%` }} />
            ))}
          </span>
          {testing && last && (
            <Badge className={last.voice ? 'bg-brand-soft text-brand-text' : 'bg-surface-sunken text-dim'}>{t(last.voice ? 'voice.isolation.voice' : 'voice.isolation.noise')}</Badge>
          )}
          <Button type="button" variant="outline" size="sm" onClick={() => void test()} disabled={!services?.platform.audio.probeInput || testing} data-testid="isolation-test-button">
            {testing ? <Loader2 className="animate-spin" /> : <Mic />} {testing ? t('voice.isolation.testing') : t('voice.isolation.test')}
          </Button>
        </div>
      </Row>
      <SelectRow
        label={t('voice.isolation.duringTask')}
        hint={t(`voice.isolation.duringTaskHints.${voice.duringTask ?? 'steer'}`)}
        value={voice.duringTask ?? 'steer'}
        options={(['steer', 'commands'] as const).map((x) => ({ value: x, label: t(`voice.isolation.duringTaskOptions.${x}`) }))}
        onChange={(duringTask) => update({ voice: { duringTask, duringTaskSet: true } })}
      />
      <SwitchRow
        label={t('voice.isolation.replyAloud')}
        hint={t('voice.isolation.replyAloudHint')}
        checked={voice.replyAloud !== false}
        onChange={(replyAloud) => update({ voice: { replyAloud } })}
      />
      <SwitchRow
        label={t('voice.isolation.muteWhileWorking')}
        hint={t('voice.isolation.muteWhileWorkingHint')}
        checked={voice.muteWhileWorking === true}
        onChange={(muteWhileWorking) => update({ voice: { muteWhileWorking } })}
      />
    </Section>
  );
}

export function VoicePage() {
  const { t, i18n } = useTranslation('settingsPages');
  const voice = useSettings((s) => s.settings.voice);
  const uiLanguage = useSettings((s) => s.settings.general.language);
  const realtime = useSettings((s) => s.settings.roles.realtime);
  const update = useSettings((s) => s.update);
  const { inputs, outputs, error: deviceError } = useDevices();
  const realtimeOk = isRealtimeSupported();

  const langOptions = useMemo(() => {
    let names: Intl.DisplayNames | null = null;
    try {
      names = new Intl.DisplayNames([i18n.language], { type: 'language' });
    } catch {
      names = null;
    }
    const pseudo = ['system', 'ui', 'auto'];
    const codes = LANGS.includes(voice.language) || pseudo.includes(voice.language) ? LANGS : [...LANGS, voice.language];
    // "System language" and "Same as the interface" name the language they resolve to right now.
    return [
      ...pseudo.map((value) => ({ value, label: voiceLanguageLabel(t, value, uiLanguage, i18n.language) })),
      // the language in its own name (registry), then in the reader's language: "Deutsch — allemand (de)"
      ...codes.map((c) => {
        const own = speechName(c);
        const local = names?.of(c) ?? c;
        return { value: c, label: own && own !== local ? `${own} — ${local} (${c})` : `${local} (${c})` };
      }),
    ];
  }, [i18n.language, t, voice.language, uiLanguage]);

  return (
    <Page>
      <PageHeader title={t('voice.title')} description={t('voice.description')} />
      <Section>
        <SwitchRow label={t('voice.enabled')} hint={t('voice.enabledHint')} checked={voice.enabled} onChange={(v) => update({ voice: { enabled: v } })} />
        {/* Second row on purpose: a wrong language is the first thing to check when transcripts are wrong. */}
        <SelectRow
          label={t('voice.language')}
          hint={t(voice.language === 'auto' ? 'voice.languageHintAuto' : 'voice.languageHint')}
          value={voice.language}
          options={langOptions}
          onChange={(language) => update({ voice: { language, languageSet: true } })}
        />
        <SelectRow
          label={t('voice.engine')}
          hint={realtimeOk ? (realtime ? t('voice.engineHint') : t('voice.engineNoRealtime')) : t('voice.engineSoon')}
          value={voice.engine}
          options={[
            { value: 'pipeline', label: t('voice.engines.pipeline') },
            { value: 'realtime', label: realtimeOk ? t('voice.engines.realtime') : t('voice.engines.realtimeSoon'), disabled: !realtimeOk || !realtime },
          ]}
          onChange={(engine) => update({ voice: { engine } })}
        />
        <SelectRow
          label={t('voice.trigger')}
          hint={t(`voice.triggers.${voice.trigger}Hint`)}
          value={voice.trigger}
          options={(['push-to-talk', 'hands-free', 'wake-word'] as VoiceTrigger[]).map((x) => ({ value: x, label: t(`voice.triggers.${x}`) }))}
          onChange={(trigger) => update({ voice: { trigger } })}
        />
        <TextRow
          label={t('voice.wakePhrase')}
          hint={voice.trigger === 'wake-word' ? t('voice.wakePhraseHint') : t('voice.wakePhraseInactive')}
          value={voice.wakePhrase}
          placeholder="hey dive"
          validate={(v) => (v.trim().length < 2 ? t('voice.wakePhraseShort') : null)}
          onCommit={(v) => update({ voice: { wakePhrase: v.trim() } })}
        />
      </Section>

      <IsolationSection />

      <Section title={t('voice.speakTitle')}>
        <SwitchRow label={t('voice.speak')} hint={t('voice.speakHint')} checked={voice.speakResponses} onChange={(v) => update({ voice: { speakResponses: v } })} />
        <SwitchRow label={t('voice.alwaysSpeak')} hint={t('voice.alwaysSpeakHint')} checked={voice.alwaysSpeak ?? false} disabled={!voice.speakResponses} onChange={(v) => update({ voice: { alwaysSpeak: v } })} />
        <SwitchRow label={t('voice.bargeIn')} hint={t('voice.bargeInHint')} checked={voice.bargeIn} onChange={(v) => update({ voice: { bargeIn: v, bargeInSet: true } })} />
        <NumberRow label={t('voice.endOfSpeech')} hint={t('voice.endOfSpeechHint')} unit={unitLabel('millisecond')} value={voice.endOfSpeechMs} min={200} max={5000} step={50} integer onCommit={(v) => update({ voice: { endOfSpeechMs: v } })} />
      </Section>

      <Section title={t('voice.devicesTitle')}>
        {deviceError && (
          <div className="px-4 py-3">
            <Notice tone="warn" title={t('voice.devicesError')}>
              {deviceError}
            </Notice>
          </div>
        )}
        <DeviceRow kind="input" devices={inputs} />
        <DeviceRow kind="output" devices={outputs} />
        <MicTest deviceId={voice.inputDeviceId} />
        <VoiceTest />
      </Section>

      <LocalModels />
      <p className="text-xs text-dim">{t('voice.modelsFooter')}</p>
    </Page>
  );
}

export default VoicePage;
