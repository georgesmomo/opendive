/**
 * Does this window have the keyboard (the system focus)? `document.hasFocus()` followed through the
 * window's focus / blur events, and polled because the web view does not always fire them when the
 * window manager moves the focus (seen under XWayland). Used to draw the composer as focused only
 * when the keys would really reach it.
 */
import { useSyncExternalStore } from 'react';

const POLL_MS = 400;
const listeners = new Set<() => void>();
let current = typeof document !== 'undefined' ? document.hasFocus() : true;
let timer: ReturnType<typeof setInterval> | undefined;

function check(): void {
  const now = document.hasFocus();
  if (now === current) return;
  current = now;
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (listeners.size === 1) {
    window.addEventListener('focus', check);
    window.addEventListener('blur', check);
    timer = setInterval(check, POLL_MS);
    check();
  }
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      window.removeEventListener('focus', check);
      window.removeEventListener('blur', check);
      if (timer) clearInterval(timer);
      timer = undefined;
    }
  };
}

export function windowHasFocus(): boolean {
  return typeof document !== 'undefined' ? document.hasFocus() : true;
}

export function useWindowFocused(): boolean {
  return useSyncExternalStore(subscribe, () => current, () => true);
}
