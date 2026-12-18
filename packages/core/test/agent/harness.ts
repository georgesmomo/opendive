import { createAgentSession, type OpenDiveAgentSession } from '../../src/agent/session';
import type { LoopGuardOptions } from '../../src/agent/loop-guard';
import type { AgentEvent } from '../../src/contracts/agent';
import type { ModelCapabilities } from '../../src/contracts/llm';
import type { Settings } from '../../src/contracts/settings';
import type { SkillRegistry } from '../../src/contracts/skills';
import { createFakePlatform, type FakePlatform, type FakeWindow } from '../../src/testing/fake-platform';
import { createFakeRouter, scriptedModel, type FakeRouter, type ScriptedModel, type ScriptStep } from '../../src/testing/mock-llm';
import { makeTestSettings, type DeepPartial } from '../../src/testing/settings-fixture';

/** Window at (200,100), 1280×800; captured at maxWidth 640 → image scale 2. */
export const WIN = { x: 200, y: 100, width: 1280, height: 800 };

export interface Harness {
  platform: FakePlatform;
  win: FakeWindow;
  settings: Settings;
  model: ScriptedModel;
  router: FakeRouter;
  session: OpenDiveAgentSession;
  events: AgentEvent[];
  of<T extends AgentEvent['type']>(type: T): Array<Extract<AgentEvent, { type: T }>>;
  waitFor<T extends AgentEvent['type']>(type: T, pred?: (e: Extract<AgentEvent, { type: T }>) => boolean): Promise<Extract<AgentEvent, { type: T }>>;
}

export interface HarnessOptions {
  steps: ScriptStep[];
  fallback?: ScriptStep;
  settings?: DeepPartial<Settings>;
  models?: Record<string, unknown>;
  capabilities?: Record<string, Partial<ModelCapabilities>>;
  pricing?: Record<string, { input: number; output: number }>;
  app?: string;
  title?: string;
  skills?: (p: FakePlatform, getSettings: () => Settings) => SkillRegistry;
  maxImagesInContext?: number;
  loopGuard?: LoopGuardOptions;
  /** Takeover timing; the harness defaults the interaction grace to 0 (actions happen within ms). */
  takeover?: { interactionGraceMs?: number; actionTailMs?: number; autoResumeIdleMs?: number };
}

export function setup(o: HarnessOptions): Harness {
  const platform = createFakePlatform();
  const win = platform.desktop.addWindow({
    app: o.app ?? 'thunderbird', title: o.title ?? 'Write: (no subject)', bounds: WIN, focused: true,
    nodes: [
      { id: 'to', role: 'textbox', name: 'To', bounds: { x: 300, y: 200, width: 400, height: 30 } },
      { id: 'body', role: 'textbox', name: 'Message body', bounds: { x: 300, y: 260, width: 800, height: 400 } },
      { id: 'send', role: 'button', name: 'Send', bounds: { x: 1000, y: 820, width: 80, height: 30 } },
    ],
  });
  const settings = makeTestSettings({ capture: { maxWidth: 640 }, ...o.settings } as DeepPartial<Settings>);
  const model = scriptedModel(o.steps, o.fallback ? { fallback: o.fallback } : {});
  const router = createFakeRouter({ models: { orchestrator: model, ...o.models }, capabilities: o.capabilities ?? {}, pricing: o.pricing ?? {} });
  const getSettings = () => settings;
  const skills = o.skills?.(platform, getSettings);
  const session = createAgentSession({
    platform, router, getSettings,
    ...(skills ? { skills } : {}),
    options: { maxRetries: 0, settle: { intervalMs: 1, timeoutMs: 10 }, waitPollMs: 1, takeover: { interactionGraceMs: 0, ...o.takeover }, maxImagesInContext: o.maxImagesInContext ?? 2, ...(o.loopGuard ? { loopGuard: o.loopGuard } : {}) },
  });
  const events: AgentEvent[] = [];
  const waiters: Array<(e: AgentEvent) => void> = [];
  session.on((e) => { events.push(e); for (const w of [...waiters]) w(e); });
  const of = <T extends AgentEvent['type']>(type: T) => events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type);
  const waitFor = <T extends AgentEvent['type']>(type: T, pred?: (e: Extract<AgentEvent, { type: T }>) => boolean) =>
    new Promise<Extract<AgentEvent, { type: T }>>((resolve) => {
      const existing = of(type).find((e) => !pred || pred(e));
      if (existing) return resolve(existing);
      const w = (e: AgentEvent) => {
        if (e.type === type && (!pred || pred(e as Extract<AgentEvent, { type: T }>))) {
          waiters.splice(waiters.indexOf(w), 1);
          resolve(e as Extract<AgentEvent, { type: T }>);
        }
      };
      waiters.push(w);
    });
  return { platform, win, settings, model, router, session, events, of, waitFor };
}

export const act = { intent: 'test', sensitive: 'none' };
