/** Native extras that are not part of `Platform` (Tauri only). `null` in a plain browser. */
import { isTauri } from '@/app/window-kind';
import type * as TauriModule from '@/platform/tauri';

type Shell = typeof TauriModule;

export async function getShell(): Promise<Shell | null> {
  if (!isTauri()) return null;
  try {
    return await import('@/platform/tauri');
  } catch {
    return null;
  }
}

/** Open an https link in the system browser. */
export async function openExternal(url: string): Promise<void> {
  if (isTauri()) {
    try {
      const m = await import('@tauri-apps/plugin-opener');
      await m.openUrl(url);
      return;
    } catch {
      /* fall through to window.open */
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Reveal a folder in the file manager (Tauri) - best effort. */
export async function openPath(path: string): Promise<boolean> {
  if (!isTauri()) return false;
  try {
    const m = await import('@tauri-apps/plugin-opener');
    await m.openPath(path);
    return true;
  } catch {
    return false;
  }
}

export const errMessage = (e: unknown): string => (e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e));
