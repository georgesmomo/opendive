import { isTauri } from '@/app/window-kind';
import { useAppearance } from '@/hooks/useAppearance';
import { useSettings } from '@/settings/store';
import { SettingsView } from '@/windows/settings/SettingsView';

type Navigate = (cb: (page?: string) => void) => () => void;

/** Native navigation requests (`od://nav/settings`): only inside the app. */
const nativeNavigate: Navigate | undefined = isTauri()
  ? (cb) => {
      let un: (() => void) | undefined;
      let cancelled = false;
      void import('@/platform/tauri').then(({ settingsWindow }) => {
        if (!cancelled) un = settingsWindow.onNavigate(cb);
      });
      return () => {
        cancelled = true;
        un?.();
      };
    }
  : undefined;

export default function SettingsPage() {
  useAppearance();
  const loaded = useSettings((s) => s.loaded);
  // Wait for the stored settings so the first paint already has the right language / theme / page.
  if (!loaded) return null;
  return <SettingsView onNavigate={nativeNavigate} />;
}
