/**
 * Typed message bus between the three webviews (each window is a separate JS context).
 *
 *  - Tauri:   global events `od://overlay/*`, `od://nav/settings`, `od://settings/changed` (see BUS_EVENTS)
 *  - Browser: `BroadcastChannel('opendive-bus')`, so a panel tab can drive an overlay tab
 *  - Tests:   `createMemoryHub()` connects several in-process buses
 *
 * A bus never delivers a message back to its own publisher unless `{ self: true }` is passed.
 */
import type { Annotation, Point, Unsubscribe } from '@opendive/core';
import { isTauri } from './window-kind';

/** Ids of the settings pages, in sidebar order. */
export const SETTINGS_PAGES = [
  'general',
  'get-started',
  'providers',
  'models',
  'capture',
  'voice',
  'shortcuts',
  'safety',
  'skills',
  'instructions',
  'history',
  'about',
] as const;
export type SettingsPageId = (typeof SETTINGS_PAGES)[number];
export const isSettingsPageId = (v: unknown): v is SettingsPageId => (SETTINGS_PAGES as readonly unknown[]).includes(v);

/**
 * Receiving side of `OverlayApi`. Coordinates are PHYSICAL pixels of the virtual desktop; the
 * overlay window converts them (see windows/overlay/geometry.ts).
 */
export type OverlayCommand =
  | { cmd: 'setCursor'; point: Point | null; clicking?: boolean; durationMs?: number }
  | { cmd: 'annotate'; items: Annotation[] }
  | { cmd: 'clear'; ids?: string[] }
  /** The agent is acting: draw the subtle screen-edge indication. */
  /** `autopilot`: full autopilot is on; `label`: its badge text, translated by the panel (the overlay has no settings). */
  | { cmd: 'activity'; active: boolean; autopilot?: boolean; label?: string };

export type BusMessage =
  | { type: 'overlay'; command: OverlayCommand }
  /** Open (and focus) the settings window, optionally on a page. Handled by the settings window. */
  | { type: 'open-settings'; page?: SettingsPageId }
  /** Settings were saved by `origin`; other windows reload them. */
  | { type: 'settings-changed' }
  /** Control the panel from another window (tray, settings). Handled by the panel window. */
  | { type: 'panel'; action: 'show' | 'hide' | 'toggle' | 'focus-input' };

/**
 * Wire format: one named event per message kind. The names are fixed by the integration contract
 * (the Rust side and the Tauri platform emit / listen to the same names):
 *
 *   od://overlay/cursor    { point, clicking?, durationMs? }
 *   od://overlay/annotate  { items }
 *   od://overlay/clear     { ids? }
 *   od://overlay/acting    { active, autopilot? }
 *   od://nav/settings      { page? }         (to the settings window)
 *   od://settings/changed  {}
 *   od://panel/action      { action }        (panel control, UI-internal)
 *
 * `origin` is added by this bus so a window can ignore its own echo; events emitted by Rust have no
 * origin and are always delivered.
 */
export interface Envelope {
  origin?: string;
  event: string;
  payload: Record<string, unknown>;
}

export const BUS_EVENTS = {
  cursor: 'od://overlay/cursor',
  annotate: 'od://overlay/annotate',
  clear: 'od://overlay/clear',
  acting: 'od://overlay/acting',
  navSettings: 'od://nav/settings',
  settingsChanged: 'od://settings/changed',
  panel: 'od://panel/action',
} as const;

export function encodeMessage(msg: BusMessage): { event: string; payload: Record<string, unknown> } {
  switch (msg.type) {
    case 'overlay': {
      const c = msg.command;
      switch (c.cmd) {
        case 'setCursor':
          return { event: BUS_EVENTS.cursor, payload: { point: c.point, clicking: c.clicking, durationMs: c.durationMs } };
        case 'annotate':
          return { event: BUS_EVENTS.annotate, payload: { items: c.items } };
        case 'clear':
          return { event: BUS_EVENTS.clear, payload: { ids: c.ids } };
        case 'activity':
          return { event: BUS_EVENTS.acting, payload: { active: c.active, autopilot: !!c.autopilot, ...(c.label ? { label: c.label } : {}) } };
      }
      break;
    }
    case 'open-settings':
      return { event: BUS_EVENTS.navSettings, payload: { page: msg.page } };
    case 'settings-changed':
      return { event: BUS_EVENTS.settingsChanged, payload: {} };
    case 'panel':
      return { event: BUS_EVENTS.panel, payload: { action: msg.action } };
  }
  throw new Error('unknown bus message');
}

export function decodeEvent(event: string, payload: Record<string, unknown> | null | undefined): BusMessage | null {
  const p = (payload ?? {}) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  switch (event) {
    case BUS_EVENTS.cursor:
      return { type: 'overlay', command: { cmd: 'setCursor', point: p.point ?? null, clicking: p.clicking ?? undefined, durationMs: p.durationMs ?? undefined } };
    case BUS_EVENTS.annotate:
      return { type: 'overlay', command: { cmd: 'annotate', items: Array.isArray(p.items) ? p.items : [] } };
    case BUS_EVENTS.clear:
      return { type: 'overlay', command: { cmd: 'clear', ids: Array.isArray(p.ids) ? p.ids : undefined } };
    case BUS_EVENTS.acting:
      return { type: 'overlay', command: { cmd: 'activity', active: !!p.active, ...(p.autopilot ? { autopilot: true } : {}), ...(typeof p.label === 'string' ? { label: p.label } : {}) } };
    case BUS_EVENTS.navSettings:
      return { type: 'open-settings', page: isSettingsPageId(p.page) ? p.page : undefined };
    case BUS_EVENTS.settingsChanged:
      return { type: 'settings-changed' };
    case BUS_EVENTS.panel:
      return ['show', 'hide', 'toggle', 'focus-input'].includes(p.action) ? { type: 'panel', action: p.action } : null;
    default:
      return null;
  }
}

export interface BusTransport {
  post(env: Envelope): void;
  subscribe(cb: (env: Envelope) => void): Unsubscribe;
}

export interface Bus {
  readonly origin: string;
  publish(msg: BusMessage, opts?: { self?: boolean }): void;
  subscribe(cb: (msg: BusMessage) => void): Unsubscribe;
  /** Convenience: only messages of one type. */
  on<T extends BusMessage['type']>(type: T, cb: (msg: Extract<BusMessage, { type: T }>) => void): Unsubscribe;
}

let counter = 0;
const newOrigin = () => `w${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function createBus(transport: BusTransport, origin: string = newOrigin()): Bus {
  const local = new Set<(msg: BusMessage) => void>();
  const deliver = (msg: BusMessage) => {
    for (const cb of [...local]) {
      try {
        cb(msg);
      } catch (e) {
        console.error('[bus] subscriber failed', e);
      }
    }
  };
  let unsub: Unsubscribe | null = null;
  const ensure = () => {
    unsub ??= transport.subscribe((env) => {
      if (env.origin === origin) return;
      const msg = decodeEvent(env.event, env.payload);
      if (msg) deliver(msg);
    });
  };
  const bus: Bus = {
    origin,
    publish(msg, opts) {
      transport.post({ origin, ...encodeMessage(msg) });
      if (opts?.self) deliver(msg);
    },
    subscribe(cb) {
      ensure();
      local.add(cb);
      return () => {
        local.delete(cb);
        if (local.size === 0 && unsub) {
          unsub();
          unsub = null;
        }
      };
    },
    on(type, cb) {
      return bus.subscribe((m) => {
        if (m.type === type) cb(m as never);
      });
    },
  };
  return bus;
}

// ───────────────────────────── transports ─────────────────────────────

export const BROADCAST_CHANNEL_NAME = 'opendive-bus';

export function createBroadcastChannelTransport(name = BROADCAST_CHANNEL_NAME): BusTransport {
  const ch = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(name);
  return {
    post: (env) => ch?.postMessage(env),
    subscribe(cb) {
      if (!ch) return () => {};
      const h = (e: MessageEvent<Envelope>) => cb(e.data);
      ch.addEventListener('message', h);
      return () => ch.removeEventListener('message', h);
    },
  };
}

export function createTauriTransport(): BusTransport {
  // Imported lazily so plain-browser bundles and tests never touch the Tauri IPC.
  const api = import('@tauri-apps/api/event');
  return {
    post(env) {
      void api.then((m) => m.emit(env.event, { ...env.payload, origin: env.origin })).catch((e) => console.error('[bus] emit failed', e));
    },
    subscribe(cb) {
      const unlisten: Array<() => void> = [];
      let cancelled = false;
      for (const event of Object.values(BUS_EVENTS)) {
        void api
          .then((m) =>
            m.listen<Record<string, unknown> | null>(event, (e) => {
              const { origin, ...payload } = (e.payload ?? {}) as Record<string, unknown>;
              cb({ origin: typeof origin === 'string' ? origin : undefined, event, payload });
            }),
          )
          .then((u) => {
            if (cancelled) u();
            else unlisten.push(u);
          })
          .catch((e) => console.error('[bus] listen failed', e));
      }
      return () => {
        cancelled = true;
        unlisten.forEach((u) => u());
      };
    },
  };
}

/** In-process hub: every transport created by `connect()` hears the others (not itself). */
export function createMemoryHub() {
  const members = new Set<(env: Envelope) => void>();
  return {
    connect(): BusTransport {
      let mine: ((env: Envelope) => void) | null = null;
      return {
        post(env) {
          for (const m of [...members]) if (m !== mine) m(env);
        },
        subscribe(cb) {
          mine = cb;
          members.add(cb);
          return () => members.delete(cb);
        },
      };
    },
  };
}

let shared: Bus | null = null;
/** The bus of this window: Tauri events inside the app, BroadcastChannel in a browser. */
export function getBus(): Bus {
  shared ??= createBus(isTauri() ? createTauriTransport() : createBroadcastChannelTransport());
  return shared;
}
/** Test helper. */
export function setBusForTests(b: Bus | null): void {
  shared = b;
}
