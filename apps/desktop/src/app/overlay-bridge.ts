import type { OverlayApi } from '@opendive/core';
import type { Bus } from './bus';

/**
 * `OverlayApi` implemented by publishing commands on the UI bus: the overlay window (another
 * webview, or another browser tab in the mock) receives them and draws. Used by the browser mock
 * and by `platform/tauri.ts` (`overlay: createBusOverlayApi(getBus())`).
 */
export function createBusOverlayApi(bus: Bus): OverlayApi {
  return {
    async setCursor(point, opts) {
      bus.publish({ type: 'overlay', command: { cmd: 'setCursor', point, clicking: opts?.clicking, durationMs: opts?.durationMs } });
    },
    async annotate(items) {
      bus.publish({ type: 'overlay', command: { cmd: 'annotate', items } });
    },
    async clear(ids) {
      bus.publish({ type: 'overlay', command: { cmd: 'clear', ids } });
    },
  };
}
