/**
 * Browser mock of `Platform`: core's in-memory fake platform plus the few things a plain browser
 * can really do (overlay over BroadcastChannel, secrets in localStorage, real `fetch`, a debug
 * handle to fire global shortcuts). Lets the whole UI run with `npm run dev`.
 */
import type { Platform } from '@opendive/core';
import { createFakePlatform, type FakePlatform } from '@opendive/core/testing/fake-platform';
import { getBus } from '@/app/bus';
import { createBusOverlayApi } from '@/app/overlay-bridge';

const skillFiles = import.meta.glob('../../../../skills/*/SKILL.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

const SECRET_PREFIX = 'opendive.mock.secret.';

function localStorageSecrets(): Platform['secrets'] {
  const ls = () => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  };
  return {
    async get(name) {
      return ls()?.getItem(SECRET_PREFIX + name) ?? null;
    },
    async set(name, value) {
      ls()?.setItem(SECRET_PREFIX + name, value);
    },
    async delete(name) {
      ls()?.removeItem(SECRET_PREFIX + name);
    },
    async backend() {
      return 'file';
    },
  };
}

export type MockPlatform = FakePlatform;

export function createMockPlatform(): MockPlatform {
  const p = createFakePlatform({
    os: { platform: 'linux', version: 'browser mock', sessionType: 'x11' },
    fetch: ((input: RequestInfo | URL, init?: RequestInit) => window.fetch(input, init)) as typeof fetch,
  });

  // Built-in example skills shipped in the repo (skills/*/SKILL.md).
  for (const [path, md] of Object.entries(skillFiles)) {
    const id = /\/skills\/([^/]+)\/SKILL\.md$/.exec(path)?.[1];
    if (id) p.skillsFs.add(id, md, {}, 'builtin');
  }

  const fakeOverlay = p.overlay;
  const busOverlay = createBusOverlayApi(getBus());
  const bus = getBus();
  const overlay: typeof p.overlay & { setActing(active: boolean, opts?: { autopilot?: boolean; label?: string }): Promise<void> } = {
    /** Same extra as the Tauri platform's `OverlayController`: screen-edge "agent is acting". */
    async setActing(active: boolean, opts?: { autopilot?: boolean; label?: string }) {
      bus.publish({ type: 'overlay', command: { cmd: 'activity', active, ...(opts?.autopilot ? { autopilot: true } : {}), ...(opts?.label ? { label: opts.label } : {}) } });
    },
    async setCursor(point, opts) {
      await fakeOverlay.setCursor(point, opts);
      await busOverlay.setCursor(point, opts);
    },
    async annotate(items) {
      await fakeOverlay.annotate(items);
      await busOverlay.annotate(items);
    },
    async clear(ids) {
      await fakeOverlay.clear(ids);
      await busOverlay.clear(ids);
    },
  };
  p.overlay = overlay;
  p.secrets = localStorageSecrets();

  // Debug handle: `__opendive.fireShortcut('togglePanel')` in the console.
  (window as unknown as { __opendive?: unknown }).__opendive = {
    ...((window as unknown as { __opendive?: object }).__opendive ?? {}),
    platform: p,
    fireShortcut: (id: string, phase: 'pressed' | 'released' = 'pressed') => p.fireShortcut(id, phase),
  };
  return p;
}
