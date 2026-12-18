/**
 * Typed `invoke` + event helpers shared by the bridge modules.
 * Rust commands reject with `{ message, code }` (src-tauri/src/error.rs); we turn that into a real
 * `Error` (readable `message`, machine `code`) so callers and the agent see a useful text.
 */
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { emitTo, listen } from '@tauri-apps/api/event';
import type { Unsubscribe } from '@opendive/core';

export class NativeError extends Error {
  readonly code: string;
  readonly command: string;
  constructor(command: string, message: string, code: string) {
    super(message);
    this.name = 'NativeError';
    this.code = code;
    this.command = command;
  }
}

export function toNativeError(command: string, e: unknown): NativeError {
  if (e instanceof NativeError) return e;
  if (e && typeof e === 'object' && 'message' in e) {
    const o = e as { message?: unknown; code?: unknown };
    return new NativeError(command, String(o.message), typeof o.code === 'string' ? o.code : 'internal');
  }
  // Plugin / crate errors may serialise as a plain string.
  return new NativeError(command, typeof e === 'string' ? e : `${command} failed: ${String(e)}`, 'internal');
}

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await tauriInvoke<T>(command, args);
  } catch (e) {
    throw toNativeError(command, e);
  }
}

/** Subscribe to a Tauri event; returns a synchronous unsubscribe (safe to call before `listen` resolves). */
export function on<T>(event: string, cb: (payload: T) => void, onReady?: () => void): Unsubscribe {
  let un: (() => void) | undefined;
  let cancelled = false;
  void listen<T>(event, (e) => cb(e.payload))
    .then((u) => {
      if (cancelled) u();
      else {
        un = u;
        onReady?.();
      }
    })
    .catch((err) => console.error(`[platform] listen ${event} failed`, err));
  return () => {
    cancelled = true;
    un?.();
  };
}

export function emitToWindow(label: string, event: string, payload: unknown): Promise<void> {
  return emitTo(label, event, payload);
}

/** Event names (keep in sync with src-tauri). */
export const EV = {
  shortcut: 'od://system/shortcut',
  userActivity: 'od://input/user-activity',
  speechStart: 'od://audio/speech-start',
  speechEnd: 'od://audio/speech-end',
  rawAudio: 'od://audio/raw',
  level: 'od://audio/level',
  playbackIdle: 'od://audio/playback-idle',
  modelProgress: 'od://audio/model-progress',
  audioError: 'od://audio/error',
  testLevel: 'od://audio/test-level',
  activity: 'od://audio/activity',
  testActivity: 'od://audio/test-activity',
  overlayCursor: 'od://overlay/cursor',
  overlayAnnotate: 'od://overlay/annotate',
  overlayClear: 'od://overlay/clear',
  overlayActing: 'od://overlay/acting',
  overlayGeometry: 'od://overlay/geometry',
  navSettings: 'od://nav/settings',
  panelVisibility: 'od://panel/visibility',
  trayAction: 'od://tray/action',
  settingsChanged: 'od://settings/changed',
} as const;
