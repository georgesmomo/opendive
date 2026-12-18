import { useEffect } from 'react';
import { setLanguage } from '@/i18n';
import { getSettingsStore, useSettings } from '@/settings/store';

/** Apply `general.theme` / `general.language` of the settings store to this window. */
export function applyTheme(theme: 'system' | 'light' | 'dark', prefersDark: boolean): 'light' | 'dark' {
  const resolved = theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.dataset.theme = resolved;
  return resolved;
}

export function useAppearance(): void {
  const theme = useSettings((s) => s.settings.general.theme);
  const language = useSettings((s) => s.settings.general.language);

  useEffect(() => {
    void getSettingsStore().getState().reload();
  }, []);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const apply = () => applyTheme(theme, !!mq?.matches);
    apply();
    if (theme !== 'system' || !mq) return;
    mq.addEventListener?.('change', apply);
    return () => mq.removeEventListener?.('change', apply);
  }, [theme]);

  useEffect(() => {
    void setLanguage(language);
  }, [language]);
}
