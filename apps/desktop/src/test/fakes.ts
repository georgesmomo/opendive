/** Test doubles for the panel: a scriptable session, a recording shell, a runtime around them. */
import { vi } from 'vitest';
import type { AgentEvent, AgentMode, AgentSession, AgentStatus, SendOptions, Skill, Unsubscribe, VoiceController, VoiceEvent, VoiceState } from '@opendive/core';
import { createFakePlatform } from '@opendive/core/testing/fake-platform';
import { defaultSettings, type DeepPartial } from '@opendive/core/settings';
import type { Settings } from '@opendive/core';
import type { AppRuntime } from '@/app/runtime';
import type { AppShell, TrayAction } from '@/app/shell';
import { createSettingsStore } from '@/settings/store';
import { createMemoryPersistence } from '@/settings/persistence';

export class FakeSession implements AgentSession {
  readonly id = 'fake';
  mode: AgentMode = 'act';
  status: AgentStatus = 'idle';
  log: AgentEvent[] = [];
  sent: Array<{ text: string; opts?: SendOptions }> = [];
  confirmations: Array<[string, boolean]> = [];
  answers: Array<[string, string]> = [];
  stopped = 0;
  paused = 0;
  resumed = 0;
  private ls = new Set<(e: AgentEvent) => void>();

  emit(...events: AgentEvent[]) {
    for (const e of events) {
      if (e.type === 'status') this.status = e.status;
      this.log.push(e);
      for (const l of [...this.ls]) l(e);
    }
  }
  async send(text: string, opts?: SendOptions) {
    this.sent.push({ text, opts });
  }
  async stop() {
    this.stopped++;
    this.emit({ type: 'status', status: 'idle' });
  }
  pause() {
    this.paused++;
  }
  resume() {
    this.resumed++;
  }
  /** Scopes of the confirmations other than "once" (same order, `once` included). */
  confirmScopes: string[] = [];
  confirm(id: string, approved: boolean, scope = 'once') {
    this.confirmations.push([id, approved]);
    this.confirmScopes.push(scope);
  }
  answer(id: string, text: string) {
    this.answers.push([id, text]);
  }
  on(cb: (e: AgentEvent) => void): Unsubscribe {
    this.ls.add(cb);
    return () => this.ls.delete(cb);
  }
  history() {
    return [...this.log];
  }
  /** `newConversation()` calls, and what the status was when each one came. */
  newConversations: AgentStatus[] = [];
  async newConversation() {
    this.newConversations.push(this.status);
    this.status = 'idle';
    this.log = [];
  }
  async dispose() {}
}

export class FakeVoice implements VoiceController {
  state: VoiceState = 'off';
  calls: string[] = [];
  conversation = false;
  muted = false;
  private ls = new Set<(e: VoiceEvent) => void>();
  async startConversation() {
    this.calls.push('startConversation');
    if (this.state === 'off') this.state = 'idle';
    this.conversation = true;
    this.emit({ type: 'conversation', active: true, muted: false });
    this.emit({ type: 'state', state: 'armed' });
  }
  async stopConversation() {
    this.calls.push('stopConversation');
    if (!this.conversation) return;
    this.conversation = false;
    this.emit({ type: 'conversation', active: false, muted: false, reason: 'user' });
    this.emit({ type: 'state', state: 'idle' });
  }
  toggleListen?: () => void;
  async start() {
    this.calls.push('start');
    this.state = 'idle';
  }
  async stop() {
    this.calls.push('stop');
    this.state = 'off';
  }
  pttDown() {
    this.calls.push('pttDown');
  }
  pttUp() {
    this.calls.push('pttUp');
  }
  said: string[] = [];
  async say(text: string) {
    this.said.push(text);
  }
  async setMuted(m: boolean) {
    this.calls.push(m ? 'mute' : 'unmute');
    this.muted = m;
  }
  async interrupt() {
    this.calls.push('interrupt');
  }
  on(cb: (e: VoiceEvent) => void): Unsubscribe {
    this.ls.add(cb);
    return () => this.ls.delete(cb);
  }
  emit(e: VoiceEvent) {
    if (e.type === 'state') this.state = e.state;
    for (const l of [...this.ls]) l(e);
  }
}

export interface FakeShell extends AppShell {
  calls: string[];
  resizes: Array<[number, number]>;
  trayStates: Array<Record<string, unknown>>;
  fireTray(a: TrayAction): void;
  /** The panel was shown (true) / hidden (false). */
  fireVisibility(v: boolean): void;
}

export function createFakeShell(): FakeShell {
  const calls: string[] = [];
  const resizes: Array<[number, number]> = [];
  const trayStates: Array<Record<string, unknown>> = [];
  let trayCb: ((a: TrayAction) => void) | null = null;
  const visCbs = new Set<(v: boolean) => void>();
  const rec = (name: string) => async () => {
    calls.push(name);
  };
  return {
    native: true,
    calls,
    resizes,
    trayStates,
    fireTray: (a) => trayCb?.(a),
    fireVisibility: (v) => {
      for (const cb of [...visCbs]) cb(v);
    },
    panel: {
      toggle: rec('panel.toggle'),
      show: rec('panel.show'),
      hide: rec('panel.hide'),
      resize: async (w, h) => {
        resizes.push([w, h]);
      },
      onVisibility: (cb) => {
        visCbs.add(cb);
        return () => visCbs.delete(cb);
      },
    },
    openSettings: async (page) => {
      calls.push(`settings:${page ?? ''}`);
    },
    tray: {
      setState: async (s) => {
        trayStates.push(s);
      },
      onAction: (cb) => {
        trayCb = cb;
        return () => (trayCb = null);
      },
    },
    takeover: { start: rec('takeover.start'), stop: rec('takeover.stop'), cancelAction: rec('takeover.cancel') },
    restoreFocus: rec('restoreFocus'),
  };
}

export function createTestSettings(patch: DeepPartial<Settings> = {}) {
  const store = createSettingsStore({ persistence: createMemoryPersistence(), debounceMs: 0 });
  // A configured orchestrator, so the panel is not in first-run state.
  store.getState().update({
    providers: [{ id: 'p', kind: 'openai-compatible', label: 'P', enabled: true }],
    roles: { orchestrator: { providerId: 'p', model: 'm' } },
    ...patch,
  });
  return store;
}

export const makeSkill = (over: Partial<Skill> & Pick<Skill, 'id'>): Skill => ({
  name: over.id,
  description: `Does ${over.id}`,
  triggers: [],
  params: [],
  body: '',
  resources: [],
  source: 'user',
  enabled: true,
  warnings: [],
  ...over,
});

export function createFakeRuntime(opts: { skills?: Skill[]; voice?: boolean } = {}) {
  const session = new FakeSession();
  const voice = opts.voice ? new FakeVoice() : undefined;
  const platform = createFakePlatform();
  const skills = opts.skills ?? [];
  const beforeTask = vi.fn(async () => {});
  const runtime = {
    platform,
    router: {} as AppRuntime['router'],
    skills: {
      all: () => skills,
      get: (id: string) => skills.find((s) => s.id === id),
      reload: vi.fn(async () => {}),
    } as unknown as AppRuntime['skills'],
    session,
    voice,
    beforeTask,
    dispose: async () => {},
  } satisfies AppRuntime;
  return { runtime: runtime as AppRuntime, session, voice, platform, beforeTask };
}

export { defaultSettings };
