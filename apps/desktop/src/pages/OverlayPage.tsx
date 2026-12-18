import { getBus } from '@/app/bus';
import { isTauri } from '@/app/window-kind';
import { OverlayView } from '@/windows/overlay/OverlayView';
import type { OverlayGeometry } from '@/windows/overlay/geometry';

/** Tauri: geometry of the native overlay window (and its updates); `undefined` in a browser tab. */
const nativeGeometry = isTauri()
  ? (cb: (g: OverlayGeometry) => void) => {
      let unsub: (() => void) | undefined;
      let cancelled = false;
      void import('@/platform/tauri').then(async ({ overlayWindow }) => {
        if (cancelled) return;
        unsub = overlayWindow.onGeometry(cb);
        try {
          cb(await overlayWindow.geometry());
        } catch (e) {
          console.warn('[overlay] geometry', e);
        }
      });
      return () => {
        cancelled = true;
        unsub?.();
      };
    }
  : undefined;

/**
 * The overlay window: click-through, transparent. In the app it receives `od://overlay/*` events
 * (via the bus's Tauri transport); in a browser, the same messages arrive over BroadcastChannel.
 */
export default function OverlayPage() {
  return <OverlayView bus={getBus()} geometrySource={nativeGeometry} />;
}
