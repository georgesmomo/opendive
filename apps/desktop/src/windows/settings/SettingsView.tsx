import { Suspense, useEffect, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import {
  History, Info, KeyRound, Languages, Layers, ListChecks, Mic, Rocket, ScanEye, ShieldCheck, SlidersHorizontal, Sparkles, Keyboard, type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { BrandMark, Wordmark } from '@/components/brand';
import { VersionTag } from '@/components/version';
import { useBuildInfo } from '@/lib/build-info';
import { getBus, isSettingsPageId, SETTINGS_PAGES, type Bus, type SettingsPageId } from '@/app/bus';
import { languageInfo } from '@opendive/core';
import { LANGUAGE_LABEL } from '@/components/LanguagePicker';
import { useSettings } from '@/settings/store';
import { settingsPageComponents } from './pages';

export const PAGE_ICON: Record<SettingsPageId, LucideIcon> = {
  general: SlidersHorizontal,
  'get-started': Rocket,
  providers: KeyRound,
  models: Layers,
  capture: ScanEye,
  voice: Mic,
  shortcuts: Keyboard,
  safety: ShieldCheck,
  skills: Sparkles,
  instructions: ListChecks,
  history: History,
  about: Info,
};

/** `?page=voice` -> `voice`; anything else -> `undefined`. */
export function pageFromSearch(search: string): SettingsPageId | undefined {
  const p = new URLSearchParams(search).get('page');
  return isSettingsPageId(p) ? p : undefined;
}

export interface SettingsViewProps {
  bus?: Bus;
  /** Native navigation requests (tray, CLI, panel). Returns the unsubscribe. */
  onNavigate?: (cb: (page?: string) => void) => () => void;
  pages?: Record<SettingsPageId, ComponentType>;
  initialSearch?: string;
}

export function SettingsView({ bus = getBus(), onNavigate, pages = settingsPageComponents, initialSearch = window.location.search }: SettingsViewProps) {
  const { t } = useTranslation('settings');
  const onboardingDone = useSettings((s) => s.settings.onboardingDone);
  const language = useSettings((s) => s.settings.general.language);
  const build = useBuildInfo();
  const [requested, setRequested] = useState<SettingsPageId | null>(pageFromSearch(initialSearch) ?? null);
  const page: SettingsPageId = requested ?? (onboardingDone ? 'providers' : 'get-started');

  useEffect(() => {
    const go = (p?: string) => {
      if (isSettingsPageId(p)) setRequested(p);
    };
    const u1 = bus.on('open-settings', (m) => go(m.page));
    const u2 = onNavigate?.(go);
    return () => {
      u1();
      u2?.();
    };
  }, [bus, onNavigate]);

  useEffect(() => {
    document.title = `${t('title')} · ${t(`pages.${page}`)}`;
    try {
      const u = new URL(window.location.href);
      u.searchParams.set('page', page);
      window.history.replaceState(null, '', u);
    } catch {
      /* about:blank in tests */
    }
  }, [page, t]);

  const Page = pages[page];

  return (
    <div className="flex h-screen w-screen bg-background text-foreground" data-testid="settings-shell">
      <aside className="flex w-[232px] shrink-0 flex-col border-e border-sidebar-border bg-sidebar">
        <div className="flex h-16 items-center gap-2.5 px-4">
          <BrandMark className="size-8" />
          <div className="min-w-0 leading-tight">
            <Wordmark className="block text-base" />
            <span className="block text-2xs text-faint">{t('sidebarSubtitle')}</span>
          </div>
        </div>
        <nav aria-label={t('nav')} className="od-scroll min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2.5 pb-2">
          {SETTINGS_PAGES.map((id) => {
            const Icon = PAGE_ICON[id];
            const active = id === page;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                data-page={id}
                onClick={() => setRequested(id)}
                className={cn(
                  'relative flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-start text-sm transition-colors',
                  active ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground' : 'text-dim hover:bg-surface-sunken hover:text-foreground',
                )}
              >
                {active && <span aria-hidden className="absolute inset-y-2 start-0 w-[3px] rounded-full bg-brand" />}
                <Icon aria-hidden className={cn('size-4 shrink-0', active && 'text-brand-text')} />
                <span className="truncate">{t(`pages.${id}`)}</span>
              </button>
            );
          })}
        </nav>
        <div className="space-y-2 border-t border-sidebar-border p-3">
          {/* Always readable whatever the current language: "Language · Langue", opens General. */}
          <button
            type="button"
            data-testid="sidebar-language"
            onClick={() => setRequested('general')}
            className="-mx-1 flex w-[calc(100%+0.5rem)] items-center gap-2 rounded-md px-1 py-1 text-start text-2xs text-faint transition-colors hover:bg-surface-sunken hover:text-foreground"
          >
            <Languages aria-hidden className="size-3.5 shrink-0" />
            {/* "Language · Langue:" is left-to-right text, the name in its own direction: both isolated,
                so that in a right-to-left interface the label stays first (at the right) with its colon. */}
            <span className="truncate">
              <bdi dir="ltr">{LANGUAGE_LABEL}:</bdi>{' '}
              <bdi className="text-foreground" lang={language === 'system' ? undefined : language}>
                {language === 'system' ? t('system') : (languageInfo(language)?.nativeName ?? language)}
              </bdi>
            </span>
          </button>
          <button
            type="button"
            data-testid="sidebar-version"
            aria-label={t('versionAria', { version: build.version })}
            onClick={() => setRequested('about')}
            className="-mx-1 flex w-[calc(100%+0.5rem)] items-center rounded-md px-1 py-1 text-start transition-colors hover:bg-surface-sunken"
          >
            <VersionTag />
          </button>
        </div>
      </aside>
      <main className="od-scroll min-w-0 flex-1 overflow-y-auto" aria-label={t(`pages.${page}`)}>
        <Suspense fallback={null}>{Page ? <Page key={page} /> : null}</Suspense>
      </main>
    </div>
  );
}
