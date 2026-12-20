import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FullLogo } from '@/components/brand';
import { ChannelBadge } from '@/components/version';
import { Button } from '@/components/ui/button';
import { formatCommit, formatReport, loadRuntimeInfo, shortDate, useBuildInfo, type BuildInfo, type RuntimeInfo } from '@/lib/build-info';
import { NOTE_KIND_ORDER, releaseNotesFor } from '@/lib/release-notes';
import { useSettings } from '@/settings/store';
import { Page, PageHeader, Row, Section } from './components/layout';
import { useServices } from './lib/services';
import { openExternal } from './lib/shell';
import { isTauri } from '@/app/window-kind';
import { fmtDateTime } from '@/i18n/format';

export const REPO_URL = 'https://github.com/georgesmomo/opendive';

function ExternalLinkButton({ href, children }: { href: string; children: string }) {
  return (
    <button type="button" onClick={() => void openExternal(href)} className="inline-flex items-center gap-1 text-sm text-brand-text hover:underline">
      {children} <ExternalLink className="size-3" />
    </button>
  );
}

/** What to show for a channel: `Stable`, `Development (debug build)`, or the raw name of a custom channel. */
function channelLabel(info: BuildInfo, t: (k: string) => string): string {
  if (info.channel === 'stable') return t('about.channelStable');
  if (info.channel === 'dev') return t('about.channelDev');
  return info.channel;
}

function Mono({ children, testId }: { children: string; testId?: string }) {
  return (
    <span className="select-text break-all font-mono text-sm" data-testid={testId}>
      {children}
    </span>
  );
}

/** The "Copy information" button: the report goes to the clipboard, the label says so for two seconds. */
function CopyInfoButton({ build, system, runtime, logPath, language }: { build: BuildInfo; system: string | null; runtime: RuntimeInfo | null; logPath: string | null; language: string }) {
  const { t } = useTranslation('settingsPages');
  const services = useServices();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const safety = useSettings((s) => s.settings.safety);
  const level = safety.autonomy ?? 'semi';
  const autonomy = level === 'full' ? `full (${safety.fullAutopilot?.scope ?? 'task'}${safety.fullAutopilot?.autoReturnMinutes ? `, ${safety.fullAutopilot.autoReturnMinutes} min` : ''}${safety.fullAutopilot?.keepBlockList === false ? ', block list lifted' : ''})` : level;

  useEffect(() => {
    if (state === 'idle') return;
    const id = setTimeout(() => setState('idle'), 2200);
    return () => clearTimeout(id);
  }, [state]);

  const copy = async () => {
    const text = formatReport(build, { system, runtime, language, logPath, autonomy });
    try {
      if (services) await services.platform.system.writeClipboard(text);
      else await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
  };

  return (
    <Button type="button" variant="outline" size="sm" data-testid="copy-info" onClick={() => void copy()} className="gap-1.5">
      {state === 'copied' ? <Check className="size-3.5 text-good" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      <span aria-live="polite">{state === 'copied' ? t('about.copied') : state === 'failed' ? t('about.copyFailed') : t('about.copy')}</span>
    </Button>
  );
}

function WhatsNew({ version }: { version: string }) {
  const { t, i18n } = useTranslation('settingsPages');
  const lng = i18n.resolvedLanguage ?? 'en';
  const notes = releaseNotesFor(version, lng);
  // the notes exist in English and French only: other languages read the English text, marked as
  // such (left to right inside a right-to-left page, English hyphenation and fonts)
  const notesLang = lng === 'fr' ? 'fr' : 'en';
  const date = notes?.date ? new Date(`${notes.date}T12:00:00`) : null;
  const shownDate = date && !Number.isNaN(date.getTime()) ? fmtDateTime(date, { dateStyle: 'long' }) : notes?.date;
  return (
    <Section title={t('about.whatsNewTitle', { version })} description={shownDate ? t('about.releasedOn', { date: shownDate }) : undefined} id="whats-new">
      {notes ? (
        <div className="space-y-4 px-4 py-3" data-testid="release-notes">
          {[...notes.groups]
            .sort((a, b) => NOTE_KIND_ORDER.indexOf(a.kind) - NOTE_KIND_ORDER.indexOf(b.kind))
            .map((g) => (
              <div key={g.kind}>
                <h3 className="mb-1.5 text-sm font-semibold text-brand-text">{t(`about.noteKinds.${g.kind}`)}</h3>
                <ul className="list-disc space-y-1.5 ps-5 text-sm marker:text-faint" lang={notesLang === lng ? undefined : notesLang} dir={notesLang === lng ? undefined : 'ltr'}>
                  {g.items.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            ))}
        </div>
      ) : (
        <p className="px-4 py-3 text-sm text-dim">{t('about.whatsNewNone')}</p>
      )}
    </Section>
  );
}

export function AboutPage() {
  const { t, i18n } = useTranslation('settingsPages');
  const services = useServices();
  const build = useBuildInfo();
  const lastSeen = useSettings((s) => s.settings.lastSeenVersion);
  const settingsLoaded = useSettings((s) => s.loaded);
  const update = useSettings((s) => s.update);
  const [os, setOs] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<RuntimeInfo | null>(null);
  const [skillsDir, setSkillsDir] = useState<string | null>(null);
  const [backend, setBackend] = useState<string | null>(null);
  const [logPath, setLogPath] = useState<string | null>(null);

  // Opening this page is reading the release notes: the "updated to X" strip of the panel has done its job.
  useEffect(() => {
    if (settingsLoaded && lastSeen !== build.version) update({ lastSeenVersion: build.version });
  }, [settingsLoaded, lastSeen, build.version, update]);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void import('@/platform/tauri/system').then((m) => m.appLogPath()).then((p) => alive && setLogPath(p)).catch(() => undefined);
    void loadRuntimeInfo().then((r) => alive && setRuntime(r));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!services) return;
    let alive = true;
    void services.platform.system.os().then((o) => alive && setOs(`${o.platform} ${o.version}`)).catch(() => undefined);
    void services.platform.skillsFs.userDir().then((d) => alive && setSkillsDir(d)).catch(() => undefined);
    void services.platform.secrets.backend().then((b) => alive && setBackend(b)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [services]);

  const native = build.source === 'native';
  const session = runtime ? [runtime.sessionType, runtime.desktop].filter(Boolean).join(' · ') : '';

  return (
    <Page>
      <PageHeader title={t('about.title')} description={t('about.description')} />
      <div className="flex items-center gap-6 rounded-2xl border border-line bg-surface-2 p-5" data-testid="about-hero">
        <FullLogo className="h-32 w-auto shrink-0 p-3" />
        <div className="min-w-0 space-y-2">
          <p className="text-lg font-semibold leading-snug text-foreground">{t('about.tagline')}</p>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full bg-brand-soft px-2.5 py-1 font-mono font-medium text-brand-text" data-testid="about-version-chip">v{build.version}</span>
            <ChannelBadge channel={build.channel} className="h-5 px-2 text-2xs" />
            <span className="rounded-full bg-surface-sunken px-2.5 py-1 font-medium text-dim">{t('about.licenseValue')}</span>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-1 pt-1">
            <ExternalLinkButton href={REPO_URL}>{t('about.repo')}</ExternalLinkButton>
            <ExternalLinkButton href={`${REPO_URL}/issues`}>{t('about.issues')}</ExternalLinkButton>
            <ExternalLinkButton href={`${REPO_URL}/blob/main/LICENSE`}>{t('about.licenseLink')}</ExternalLinkButton>
          </div>
        </div>
      </div>

      <Section title={t('about.versionTitle')} actions={<CopyInfoButton build={build} system={os} runtime={runtime} logPath={logPath} language={i18n.resolvedLanguage ?? 'en'} />}>
        <Row label={t('about.version')}>
          <Mono testId="app-version">{build.version}</Mono>
        </Row>
        <Row label={t('about.channel')}>
          <span className="flex items-center gap-2 text-sm" data-testid="about-channel">
            {channelLabel(build, (k) => t(k))}
          </span>
        </Row>
        {native && (
          <>
            <Row label={t('about.buildDate')}>
              <Mono testId="about-build-date">{shortDate(build.buildDate)}</Mono>
            </Row>
            <Row label={t('about.commit')} hint={build.commit ? (build.dirty ? t('about.commitDirty') : undefined) : t('about.commitNone')}>
              <Mono testId="about-commit">{build.commit ? formatCommit(build) : '–'}</Mono>
            </Row>
            <Row label={t('about.platform')}>
              <Mono>{`${build.os} ${build.arch}`}</Mono>
            </Row>
          </>
        )}
        <Row label={t('about.license')}>
          <span className="text-sm">{t('about.licenseValue')}</span>
        </Row>
        <Row label={t('about.build')} stacked>
          {/* A read-only field, not plain text: one click selects the whole line to copy, and it is a named control for screen readers. */}
          <input
            readOnly
            value={build.line}
            aria-label={t('about.build')}
            data-testid="build-line"
            onFocus={(e) => e.currentTarget.select()}
            className="w-full min-w-0 select-text rounded-md border border-line bg-surface-sunken px-2.5 py-1.5 font-mono text-xs text-foreground outline-none focus-visible:border-brand focus-visible:ring-2 focus-visible:ring-brand/30"
          />
        </Row>
      </Section>

      <Section title={t('about.systemTitle')} description={t('about.systemDescription')}>
        <Row label={t('about.system')}>
          <span className="text-sm" data-testid="about-system">{os ?? '…'}</span>
        </Row>
        {runtime && (
          <>
            <Row label={t('about.session')} hint={runtime.displayBackend ? t('about.displayBackend', { backend: runtime.displayBackend }) : undefined}>
              <span className="text-sm">{session || t('about.unknown')}</span>
            </Row>
            <Row label={t('about.webview')}>
              <Mono>{runtime.webviewVersion ?? t('about.unknown')}</Mono>
            </Row>
            <Row label={t('about.tauri')}>
              <Mono>{runtime.tauriVersion}</Mono>
            </Row>
          </>
        )}
      </Section>

      <WhatsNew version={build.version} />

      <Section title={t('about.privacyTitle')}>
        <div className="space-y-2 px-4 py-3 text-sm">
          <p className="font-medium">{t('about.noTelemetry')}</p>
          <p className="text-dim">{t('about.privacyBody')}</p>
        </div>
      </Section>
      <Section title={t('about.dataTitle')} description={t('about.dataDescription')}>
        <Row label={t('about.dataSettings')} hint={t('about.dataSettingsHint')}>
          <span />
        </Row>
        <Row label={t('about.dataKeys')} hint={backend === 'keychain' ? t('about.keysKeychain') : backend === 'file' ? t('about.keysFile') : undefined}>
          <span />
        </Row>
        <Row label={t('about.dataSkills')} hint={skillsDir ?? undefined}>
          <span />
        </Row>
        <Row label={t('about.dataHistory')} hint={t('about.dataHistoryHint')}>
          <span />
        </Row>
        <Row label={t('about.dataLog')} hint={logPath ? t('about.dataLogHint', { path: logPath }) : t('about.dataLogNone')}>
          <span data-testid="log-path" className="sr-only">{logPath ?? ''}</span>
        </Row>
      </Section>
      <p className="text-xs text-dim">{t('about.disclaimer')}</p>
    </Page>
  );
}

export default AboutPage;
