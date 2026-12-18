import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getBus } from '@/app/bus';
import { createRuntime } from '@/app/runtime';
import { getAppShell, type AppShell } from '@/app/shell';
import { useAppearance } from '@/hooks/useAppearance';
import { getPlatform } from '@/platform';
import { getSettingsStore, useSettings } from '@/settings/store';
import { Button } from '@/components/ui/button';
import { PanelContext } from '@/windows/panel/context';
import { createPanelController, type PanelController } from '@/windows/panel/controller';
import { PanelView } from '@/windows/panel/PanelView';

type Boot = { phase: 'loading' } | { phase: 'ready'; controller: PanelController; shell: AppShell } | { phase: 'failed'; message: string };

function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The panel webview hosts the agent brain: it creates the runtime (real or demo), the controller and
 * keeps living while the window is hidden.
 */
export default function PanelPage() {
  useAppearance();
  const { t } = useTranslation('panel');
  const loaded = useSettings((s) => s.loaded);
  const [boot, setBoot] = useState<Boot>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);

  // Create the platform right away: in the app this also runs the native self-test when requested.
  useEffect(() => {
    void getPlatform().catch((e) => console.error('[panel] platform', e));
  }, []);

  useEffect(() => {
    if (!loaded) return;
    let cancelled = false;
    let controller: PanelController | null = null;
    (async () => {
      try {
        const settings = getSettingsStore();
        const runtime = await createRuntime({ settings });
        const shell = await getAppShell();
        controller = createPanelController({ runtime, settings, shell, bus: getBus(), storage: safeStorage() });
        if (cancelled) {
          await runtime.dispose();
          return;
        }
        await controller.start();
        (window as unknown as { __opendive?: Record<string, unknown> }).__opendive = {
          ...((window as unknown as { __opendive?: Record<string, unknown> }).__opendive ?? {}),
          panel: controller,
          runtime,
          // Debug / screenshot handle (the demo keeps its settings in memory only).
          settings,
        };
        if (!cancelled) setBoot({ phase: 'ready', controller, shell });
      } catch (e) {
        console.error('[panel] boot failed', e);
        if (!cancelled) setBoot({ phase: 'failed', message: e instanceof Error ? e.message : String(e) });
      }
    })();
    return () => {
      cancelled = true;
      const c = controller;
      if (c) void c.dispose().then(() => c.runtime.dispose());
    };
  }, [loaded, attempt]);

  if (boot.phase === 'ready') {
    return (
      <PanelContext.Provider value={boot.controller}>
        <PanelView shell={boot.shell} />
      </PanelContext.Provider>
    );
  }
  if (boot.phase === 'failed') {
    return (
      <div className="box-border flex h-screen w-screen p-1.5">
        <div role="alert" className="w-full rounded-xl border border-danger/40 bg-[var(--panel-bg)] p-3 text-xs shadow-panel-window">
          <p className="font-medium text-danger">{t('boot.failed')}</p>
          <p className="mt-1 break-words text-dim">{boot.message}</p>
          <Button className="mt-2" size="sm" variant="outline" onClick={() => { setBoot({ phase: 'loading' }); setAttempt((a) => a + 1); }}>
            {t('boot.retry')}
          </Button>
        </div>
      </div>
    );
  }
  return null;
}
