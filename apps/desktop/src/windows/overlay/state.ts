/** Pure state of the overlay window; the bus commands are folded into it. */
import type { Annotation, Point } from '@opendive/core';
import type { OverlayCommand } from '@/app/bus';

export interface OverlayItem {
  annotation: Annotation;
  /** Playing its exit transition; removed by `{ type: 'purge' }`. */
  leaving: boolean;
}

export interface OverlayState {
  /** Physical px; `null` = hidden. */
  cursor: Point | null;
  /** Bumps on every click so the ripple restarts. */
  clickSeq: number;
  /** Duration of the move that led to `cursor`. 0 = jump (first appearance). */
  moveMs: number;
  items: OverlayItem[];
  acting: boolean;
  /** Full autopilot: the acting edge turns amber and a badge says so. */
  autopilot: boolean;
  autopilotLabel?: string;
}

export const initialOverlayState: OverlayState = { cursor: null, clickSeq: 0, moveMs: 0, items: [], acting: false, autopilot: false };

export type OverlayAction = { type: 'command'; command: OverlayCommand } | { type: 'purge' };

export const DEFAULT_MOVE_MS = 260;

export function overlayReducer(s: OverlayState, a: OverlayAction): OverlayState {
  if (a.type === 'purge') {
    return s.items.some((i) => i.leaving) ? { ...s, items: s.items.filter((i) => !i.leaving) } : s;
  }
  const c = a.command;
  switch (c.cmd) {
    case 'setCursor': {
      if (c.point === null) return { ...s, cursor: null, moveMs: 0 };
      const appearing = s.cursor === null;
      return {
        ...s,
        cursor: c.point,
        moveMs: appearing ? 0 : (c.durationMs ?? DEFAULT_MOVE_MS),
        clickSeq: c.clicking ? s.clickSeq + 1 : s.clickSeq,
      };
    }
    case 'annotate': {
      const byId = new Map(s.items.map((i) => [i.annotation.id, i]));
      for (const annotation of c.items) byId.set(annotation.id, { annotation, leaving: false });
      return { ...s, items: [...byId.values()] };
    }
    case 'clear': {
      const ids = c.ids ? new Set(c.ids) : null;
      return { ...s, items: s.items.map((i) => (!ids || ids.has(i.annotation.id) ? { ...i, leaving: true } : i)) };
    }
    case 'activity':
      return { ...s, acting: c.active, autopilot: c.active && !!c.autopilot, autopilotLabel: c.label ?? 'Full autopilot' };
  }
}
