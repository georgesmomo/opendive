import { useEffect, useRef, useState } from 'react';
import { useSettings } from '@/settings/store';
import { shortcutMap } from './accelerator';
import { errMessage, getShell } from './shell';
import { useServices } from './services';

export interface ShortcutRegistration {
  /** Ids the native side could not register (taken by another app, invalid on this OS...). */
  failed: string[];
  error: string | null;
  sessionType?: 'x11' | 'wayland';
  /** Tauri only: how global shortcuts work on this session. */
  status: { cliHint: string; grabsLimitedToXwayland: boolean; portalBound: string[]; portalAvailable: boolean } | null;
  bindPortal: () => Promise<void>;
  /**
   * GNOME/Wayland only (`null` elsewhere): the custom GNOME keybinding that runs `opendive --toggle`.
   * `install` / `remove` write the user's GNOME settings, so they only ever run from a button click.
   */
  gnome: {
    installed: boolean;
    binding: string | null;
    /** What an install would bind (the panel-toggle shortcut of the settings). */
    accelerator: string;
    busy: boolean;
    error: string | null;
    install: () => Promise<void>;
    remove: () => Promise<void>;
  } | null;
}

type GnomeStatus = { installed: boolean; binding?: string | null };

/**
 * While mounted, keeps the native global shortcuts in sync with the settings and reports what the
 * native side refused. Registration replaces the whole map, so it is safe next to the panel's own call.
 */
export function useShortcutRegistration(): ShortcutRegistration {
  const services = useServices();
  const shortcuts = useSettings((s) => s.settings.shortcuts);
  const hotkeys = useSettings((s) => s.settings.skills.hotkeys);
  const [failed, setFailed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sessionType, setSessionType] = useState<'x11' | 'wayland' | undefined>();
  const [status, setStatus] = useState<ShortcutRegistration['status']>(null);
  const last = useRef('');
  const [gnomeAvailable, setGnomeAvailable] = useState(false);
  const [gnomeStatus, setGnomeStatus] = useState<GnomeStatus>({ installed: false });
  const [gnomeBusy, setGnomeBusy] = useState(false);
  const [gnomeError, setGnomeError] = useState<string | null>(null);

  useEffect(() => {
    if (!services) return;
    const map = shortcutMap(shortcuts, hotkeys);
    const sig = JSON.stringify(map);
    if (sig === last.current) return;
    const timer = setTimeout(() => {
      last.current = sig;
      services.platform.system
        .setShortcuts(map)
        .then((r) => {
          setFailed(r.failed);
          setError(null);
        })
        .catch((e) => setError(errMessage(e)));
    }, 350);
    return () => clearTimeout(timer);
  }, [services, shortcuts, hotkeys]);

  useEffect(() => {
    if (!services) return;
    let alive = true;
    services.platform.system
      .os()
      .then((o) => alive && setSessionType(o.sessionType))
      .catch(() => undefined);
    void getShell().then(async (shell) => {
      if (!shell || !alive) return;
      try {
        const info = await shell.osInfo();
        if (info.nativeBackend === 'gnome-wayland') {
          // Read-only status query; nothing is written until the user clicks the button.
          const g = await shell.gnomeShortcut('status');
          if (alive) {
            setGnomeStatus(g);
            setGnomeAvailable(true);
          }
        }
      } catch {
        /* gsettings missing: no GNOME action offered */
      }
      try {
        const st = await shell.shortcuts.status();
        if (alive) setStatus({ cliHint: st.cliHint, grabsLimitedToXwayland: st.grabsLimitedToXwayland, portalBound: st.portal?.bound ?? [], portalAvailable: !!st.portal?.available });
      } catch {
        /* status is optional */
      }
    });
    return () => {
      alive = false;
    };
  }, [services]);

  const bindPortal = async () => {
    const shell = await getShell();
    if (!shell) return;
    try {
      const bound = await shell.shortcuts.bindPortal();
      setStatus((s) => (s ? { ...s, portalBound: bound } : s));
      setError(null);
    } catch (e) {
      setError(errMessage(e));
    }
  };

  const gnomeCall = async (action: 'install' | 'remove') => {
    const shell = await getShell();
    if (!shell) return;
    setGnomeBusy(true);
    setGnomeError(null);
    try {
      setGnomeStatus(await shell.gnomeShortcut(action, action === 'install' ? shortcuts.togglePanel || undefined : undefined));
    } catch (e) {
      setGnomeError(errMessage(e));
    } finally {
      setGnomeBusy(false);
    }
  };

  const gnome = gnomeAvailable
    ? {
        installed: gnomeStatus.installed,
        binding: gnomeStatus.binding ?? null,
        accelerator: shortcuts.togglePanel || 'Ctrl+Space',
        busy: gnomeBusy,
        error: gnomeError,
        install: () => gnomeCall('install'),
        remove: () => gnomeCall('remove'),
      }
    : null;

  return { failed, error, sessionType, status, bindPortal, gnome };
}
