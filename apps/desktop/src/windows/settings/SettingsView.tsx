import { Suspense, useEffect, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import {
  History, Info, KeyRound, Layers, ListChecks, Mic, Rocket, ScanEye, ShieldCheck, Sparkles, Keyboard, type LucideIcon,
} from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { BrandMark, Wordmark } from '@/components/brand';
import { VersionTag } from '@/components/version';
import { useBuildInfo } from '@/lib/build-info';
import { getBus, isSettingsPageId, SETTINGS_PAGES, type Bus, type SettingsPageId } from '@/app/bus';
import { availableLanguages } from '@/i18n';
import { useSettings } from '@/settings/store';
import { settingsPageComponents } from './pages';

export const PAGE_ICON: Record<SettingsPageId, LucideIcon> = {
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
  const theme = useSettings((s) => s.settings.general.theme);
  const update = useSettings((s) => s.update);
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
  const languages = availableLanguages();

  return (
    <div className="flex h-screen w-screen bg-background text-foreground" data-testid="settings-shell">
      <aside className="flex w-[232px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar">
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
                  'relative flex h-9 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm transition-colors',
                  active ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground' : 'text-dim hover:bg-surface-sunken hover:text-foreground',
                )}
              >
                {active && <span aria-hidden className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-brand" />}
                <Icon aria-hidden className={cn('size-4 shrink-0', active && 'text-brand-text')} />
                <span className="truncate">{t(`pages.${id}`)}</span>
              </button>
            );
          })}
        </nav>
        <div className="space-y-2 border-t border-sidebar-border p-3">
          <label className="block space-y-1 text-2xs text-faint">
            <span>{t('language')}</span>
            <Select value={language} onValueChange={(v) => update({ general: { language: v as 'system' | 'en' | 'fr' } })}>
              <SelectTrigger size="sm" className="w-full" aria-label={t('language')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="system">{t('system')}</SelectItem>
                {languages.map((l) => (
                  <SelectItem key={l.code} value={l.code}>
                    {l.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </label>
          <label className="block space-y-1 text-2xs text-faint">
            <span>{t('theme')}</span>
            <Select value={theme} onValueChange={(v) => update({ general: { theme: v as 'system' | 'light' | 'dark' } })}>
              <SelectTrigger size="sm" className="w-full" aria-label={t('theme')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="system">{t('system')}</SelectItem>
                <SelectItem value="light">{t('light')}</SelectItem>
                <SelectItem value="dark">{t('dark')}</SelectItem>
              </SelectContent>
            </Select>
          </label>
          <button
            type="button"
            data-testid="sidebar-version"
            aria-label={t('versionAria', { version: build.version })}
            onClick={() => setRequested('about')}
            className="-mx-1 flex w-[calc(100%+0.5rem)] items-center rounded-md px-1 py-1 text-left transition-colors hover:bg-surface-sunken"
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
