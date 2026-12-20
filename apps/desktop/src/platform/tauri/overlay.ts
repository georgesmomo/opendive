/**
 * `OverlayApi`: events to the `overlay` window (`od://overlay/cursor|annotate|clear|acting`).
 * Rust only manages the overlay's geometry and click-through; this module makes sure the overlay
 * is shown while something is drawn (cursor, annotations, acting edge) and hidden shortly after
 * everything is cleared.
 */
import type { Annotation, OverlayApi, Point } from '@opendive/core';
import { EV, emitToWindow, invoke } from './ipc';
import type { OverlayGeometry } from './shell';

const OVERLAY = 'overlay';
const HIDE_DELAY_MS = 1500;

export interface OverlayController extends OverlayApi {
  /** Screen-edge "agent is acting" indication. */
  setActing(active: boolean, opts?: { autopilot?: boolean; label?: string }): Promise<void>;
}

export function createOverlayApi(): OverlayController {
  let cursor = false;
  let acting = false;
  const annotations = new Set<string>();
  let shown: boolean | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const busy = () => cursor || acting || annotations.size > 0;

  async function ensureShown() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = undefined;
    if (shown === true) return;
    shown = true;
    await invoke<OverlayGeometry>('overlay_show').catch((e) => {
      shown = null;
      throw e;
    });
  }

  function scheduleHide() {
    if (busy()) return;
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = undefined;
      if (busy() || shown === false) return;
      shown = false;
      void invoke('overlay_hide').catch(() => (shown = null));
    }, HIDE_DELAY_MS);
  }

  return {
    async setCursor(point: Point | null, opts) {
      cursor = point !== null;
      if (cursor) await ensureShown();
      await emitToWindow(OVERLAY, EV.overlayCursor, { point, clicking: opts?.clicking, durationMs: opts?.durationMs });
      if (!cursor) scheduleHide();
    },
    async annotate(items: Annotation[]) {
      for (const a of items) annotations.add(a.id);
      if (items.length) await ensureShown();
      await emitToWindow(OVERLAY, EV.overlayAnnotate, { items });
    },
    async clear(ids?: string[]) {
      if (ids) for (const id of ids) annotations.delete(id);
      else annotations.clear();
      await emitToWindow(OVERLAY, EV.overlayClear, ids ? { ids } : {});
      scheduleHide();
    },
    async setActing(active: boolean, opts?: { autopilot?: boolean; label?: string }) {
      acting = active;
      if (active) await ensureShown();
      await emitToWindow(OVERLAY, EV.overlayActing, { active, autopilot: !!opts?.autopilot, ...(opts?.label ? { label: opts.label } : {}) });
      if (!active) scheduleHide();
    },
  };
}
