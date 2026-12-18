import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';

/** The three native windows declared in src-tauri/tauri.conf.json. */
export type WindowKind = 'panel' | 'overlay' | 'settings';
const KINDS: readonly WindowKind[] = ['panel', 'overlay', 'settings'];

export const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/**
 * Which page to render. Order: `?window=` query param (set by the window
 * `url` in tauri.conf.json, and usable in a plain browser via
 * `npm run dev` -> http://localhost:1420/?window=settings), then the
 * Tauri window label, then `panel`.
 */
export function currentWindowKind(search: string = window.location.search): WindowKind {
  const q = new URLSearchParams(search).get('window');
  if (q && (KINDS as readonly string[]).includes(q)) return q as WindowKind;
  if (isTauri()) {
    const label = getCurrentWebviewWindow().label;
    if ((KINDS as readonly string[]).includes(label)) return label as WindowKind;
  }
  return 'panel';
}
