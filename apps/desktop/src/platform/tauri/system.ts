/** System services + global shortcuts (`od://system/shortcut`). */
import type { PermissionKind, PermissionStatus, SystemApi } from '@opendive/core';
import type { BuildInfo, RuntimeInfo } from '@/lib/build-info';
import { EV, invoke, on } from './ipc';

let readySent = false;

export function createSystemApi(): SystemApi {
  return {
    os: () => invoke('system_os'),
    permissions: () => invoke<PermissionStatus[]>('system_permissions'),
    requestPermission: (kind: PermissionKind) => invoke<PermissionStatus>('system_request_permission', { kind }),
    openPermissionSettings: (kind) => invoke('system_open_permission_settings', { kind }),
    readClipboard: () => invoke<string>('system_read_clipboard'),
    writeClipboard: (text) => invoke('system_write_clipboard', { text }),
    setShortcuts: (map) => invoke<{ failed: string[] }>('system_set_shortcuts', { map }),
    onShortcut: (cb) =>
      on<{ id: string; phase: 'pressed' | 'released' }>(
        EV.shortcut,
        (p) => cb(p.id, p.phase),
        () => {
          // First listener ready: replay events queued before (CLI flags on first launch).
          if (!readySent) {
            readySent = true;
            void invoke('system_shortcuts_ready').catch(() => undefined);
          }
        },
      ),
    notify: (title, body) => invoke('system_notify', { title, body }),
    // Fire and forget: the log file must never slow down or break the agent.
    log: (level, scope, message) => { void invoke('app_log', { level, scope, message }).catch(() => undefined); },
  };
}

/** Path of the app's log file (Settings → About), null when it could not be opened. */
export function appLogPath(): Promise<string | null> {
  return invoke<string | null>('app_log_path');
}

/** Version and build of the running binary (src-tauri/src/buildinfo.rs). Use `loadBuildInfo` from `@/lib/build-info`. */
export function appBuildInfo(): Promise<Omit<BuildInfo, 'source'>> {
  return invoke<Omit<BuildInfo, 'source'>>('app_build_info');
}

/** WebKit / Tauri versions and desktop session, for Settings → About and bug reports. */
export function appRuntimeInfo(): Promise<RuntimeInfo> {
  return invoke<RuntimeInfo>('app_runtime_info');
}
