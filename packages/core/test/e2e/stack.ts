/// <reference types="node" />
/**
 * Shared harness of the cross-module integration tests.
 *
 *   real router (`createLlmRouter`) → real AI SDK → HTTP → mock OpenAI-compatible server
 *   real agent session on the fake platform, real settings defaults, real skill registry
 *   fed from the actual `skills/` folder of the repository.
 *
 * Time is virtual: the session gets a `now`/`sleep` pair that advances a counter instead of
 * waiting, so min-interval spacing, settle detection and `wait` never cost real time.
 * The only real waiting is the HTTP round trip itself (and `chunkDelayMs` when a scenario asks).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { AgentEvent } from '../../src/contracts/agent';
import type { Settings } from '../../src/contracts/settings';
import type { SkillRegistry } from '../../src/contracts/skills';
import { createAgentSession, type AgentSessionOptions, type OpenDiveAgentSession } from '../../src/agent/session';
import { AbortedError } from '../../src/agent/errors';
import { createLlmRouter, type LlmRouterApi } from '../../src/llm/router';
import { defaultSettings } from '../../src/settings/defaults';
import { createSkillRegistry } from '../../src/skills/registry';
import { createFakePlatform, type FakeNodeSpec, type FakePlatform, type FakeWindow } from '../../src/testing/fake-platform';
import type { DeepPartial } from '../../src/testing/settings-fixture';
import { startMockLlm, type MockChatRequest, type MockLlm, type MockLlmOptions, type MockToolCall, type MockTurn } from '../support/mock-llm-server';

export const API_KEY = 'sk-e2e-secret';
export const SECRET_NAME = 'mock-api-key';
export const ORCHESTRATOR_MODEL = 'agent-model';

/** Repo-root `skills/` folder: the real built-in example skills. */
export const BUILTIN_SKILLS_DIR = resolve(__dirname, '../../../../skills');

/** Window at (200,100) 1280×800, captured at the default maxWidth (1280) → image px == window px. */
export const WIN = { x: 200, y: 100, width: 1280, height: 800 };

/** The default desktop: a notes app. Mark numbers follow the top-to-bottom order: 1 New note, 2 Note, 3 Send. */
export const NOTE_NODES: FakeNodeSpec[] = [
  { id: 'new-note', role: 'button', name: 'New note', bounds: { x: 300, y: 150, width: 120, height: 40 } },
  { id: 'note', role: 'textbox', name: 'Note', bounds: { x: 300, y: 250, width: 800, height: 300 } },
  { id: 'send', role: 'button', name: 'Send', bounds: { x: 1000, y: 800, width: 80, height: 30 } },
];

export function center(r: { x: number; y: number; width: number; height: number }): { x: number; y: number } {
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
}

function merge(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      merge(target[k] as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      target[k] = v;
    }
  }
}

/** `defaultSettings()` + one openai-compatible provider pointing at the mock + the orchestrator bound to it. */
export function e2eSettings(baseUrl: string, patch: DeepPartial<Settings> = {}): Settings {
  const s = defaultSettings();
  s.general.language = 'en';
  s.onboardingDone = true;
  s.providers = [{ id: 'mock', kind: 'openai-compatible', label: 'Mock server', enabled: true, baseUrl, apiKeyRef: SECRET_NAME }];
  s.roles.orchestrator = { providerId: 'mock', model: ORCHESTRATOR_MODEL };
  merge(s as unknown as Record<string, unknown>, patch as Record<string, unknown>);
  return s;
}

/** The real files of the repo-root `skills/` folder, loaded into an in-memory skills folder. */
export function seedBuiltinSkills(platform: FakePlatform): string[] {
  const ids: string[] = [];
  for (const id of readdirSync(BUILTIN_SKILLS_DIR)) {
    const dir = join(BUILTIN_SKILLS_DIR, id);
    if (!statSync(dir).isDirectory()) continue;
    const resources: Record<string, string> = {};
    for (const f of readdirSync(dir)) {
      if (f !== 'SKILL.md') resources[f] = readFileSync(join(dir, f), 'utf8');
    }
    platform.skillsFs.add(id, readFileSync(join(dir, 'SKILL.md'), 'utf8'), resources, 'builtin');
    ids.push(id);
  }
  return ids;
}

export interface StackOptions {
  /** Options of the (first) mock server. Default: enforces `API_KEY`. */
  mock?: MockLlmOptions;
  /** Patch applied on top of `e2eSettings`. */
  settings?: DeepPartial<Settings>;
  app?: string;
  title?: string;
  nodes?: FakeNodeSpec[];
  /** Load the built-in skills (default true). */
  skills?: boolean;
  session?: AgentSessionOptions;
  /** Static pricing given to the router (USD per 1M tokens, by model id prefix). */
  pricing?: Record<string, { input?: number; output?: number }>;
  /** Value of the API key stored in the platform secrets (default: the one the server expects). */
  storedKey?: string | null;
  /** Start without the mock handler binding the session (some tests only need the server). */
  handler?: MockLlmOptions['handler'];
}

export interface Stack {
  mock: MockLlm;
  platform: FakePlatform;
  desktop: FakePlatform['desktop'];
  win: FakeWindow;
  settings: Settings;
  router: LlmRouterApi;
  skills: SkillRegistry | undefined;
  session: OpenDiveAgentSession;
  clock: { t: number };
  events: AgentEvent[];
  /** Events of one type, in order. */
  of<T extends AgentEvent['type']>(type: T): Array<Extract<AgentEvent, { type: T }>>;
  /** Resolves with the first (past or future) event of that type that satisfies the predicate. */
  waitFor<T extends AgentEvent['type']>(type: T, pred?: (e: Extract<AgentEvent, { type: T }>) => boolean): Promise<Extract<AgentEvent, { type: T }>>;
  /** Event types in order, convenient for ordering assertions. */
  types(): string[];
  /** Start another mock server (second provider) that is stopped with the stack. */
  extraServer(o?: MockLlmOptions): Promise<MockLlm>;
}

const cleanups: Array<() => Promise<void>> = [];

/** Call from `afterEach`: stops every server and session created by `createStack`. */
export async function closeAll(): Promise<void> {
  const list = cleanups.splice(0);
  for (const c of list.reverse()) await c().catch(() => undefined);
}

export async function createStack(o: StackOptions = {}): Promise<Stack> {
  const mock = await startMockLlm({ apiKey: API_KEY, ...(o.handler ? { handler: o.handler } : {}), ...(o.mock ?? {}) });
  cleanups.push(() => mock.stop());

  const clock = { t: 1_800_000_000_000 };
  const now = () => clock.t;
  const sleep = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((res, rej) => {
      if (signal?.aborted) return rej(new AbortedError());
      clock.t += Math.max(0, ms);
      const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); res(); }, 0);
      const onAbort = () => { clearTimeout(t); rej(new AbortedError()); };
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  // The platform's own fetch is what the router must use in the app: a plain Node fetch here.
  const platform = createFakePlatform({ now, fetch: (input, init) => fetch(input, init) });
  const win = platform.desktop.addWindow({
    app: o.app ?? 'gnote',
    title: o.title ?? 'Notes',
    bounds: WIN,
    focused: true,
    nodes: o.nodes ?? NOTE_NODES,
  });
  // Clicking "New note" focuses the text box, like a real notes app would.
  platform.desktop.onAction(({ action, node, desktop }) => {
    if (action.type === 'click' && node?.id === 'new-note') {
      for (const n of desktop.activeWindow()?.nodes ?? []) n.states = n.states.filter((st) => st !== 'focused');
      desktop.node('note')?.states.push('focused');
    }
  });
  if (o.storedKey !== null) platform.secretValues.set(SECRET_NAME, o.storedKey ?? API_KEY);

  const settings = e2eSettings(mock.baseUrl, o.settings);
  const getSettings = () => settings;
  const router = createLlmRouter({
    getProviders: () => settings.providers,
    secrets: platform.secrets,
    fetch: platform.fetch,
    ...(o.pricing ? { pricing: o.pricing } : {}),
  });

  let skills: SkillRegistry | undefined;
  if (o.skills !== false) {
    seedBuiltinSkills(platform);
    skills = createSkillRegistry({ fs: platform.skillsFs, getSettings });
    await skills.reload();
  }

  const session = createAgentSession({
    platform,
    router,
    getSettings,
    ...(skills ? { skills } : {}),
    now,
    sleep,
    options: { maxRetries: 0, settle: { intervalMs: 1, timeoutMs: 20 }, waitPollMs: 5, takeover: { interactionGraceMs: 0 }, ...(o.session ?? {}) },
  });
  cleanups.push(() => session.dispose());

  const events: AgentEvent[] = [];
  const waiters: Array<(e: AgentEvent) => void> = [];
  session.on((e) => {
    events.push(e);
    for (const w of [...waiters]) w(e);
  });
  const of = <T extends AgentEvent['type']>(type: T) => events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type);
  const waitFor = <T extends AgentEvent['type']>(type: T, pred?: (e: Extract<AgentEvent, { type: T }>) => boolean) =>
    new Promise<Extract<AgentEvent, { type: T }>>((resolveEvent) => {
      const past = of(type).find((e) => !pred || pred(e));
      if (past) return resolveEvent(past);
      const w = (e: AgentEvent) => {
        if (e.type === type && (!pred || pred(e as Extract<AgentEvent, { type: T }>))) {
          waiters.splice(waiters.indexOf(w), 1);
          resolveEvent(e as Extract<AgentEvent, { type: T }>);
        }
      };
      waiters.push(w);
    });

  return {
    mock,
    platform,
    desktop: platform.desktop,
    win,
    settings,
    router,
    skills,
    session,
    clock,
    events,
    of,
    waitFor,
    types: () => events.map((e) => e.type),
    async extraServer(opts = {}) {
      const s = await startMockLlm(opts);
      cleanups.push(() => s.stop());
      return s;
    },
  };
}

// ───────────────────────────── scripting the model ─────────────────────────────

/** Tool call with the `intent`/`sensitive` fields every acting tool requires. */
export function act(name: string, input: Record<string, unknown> = {}, sensitive = 'none'): MockToolCall {
  const needsMeta = ['click', 'type_text', 'press_key', 'scroll', 'drag', 'move_mouse', 'open_app', 'focus_window', 'write_clipboard'].includes(name);
  return { name, arguments: needsMeta ? { intent: 'e2e', sensitive, ...input } : input };
}

/** Text of every part of every message, system included, as the server received it. */
export function messageTexts(req: MockChatRequest): Array<{ role: string; text: string }> {
  return req.messages.map((m) => {
    const c = m.content;
    let text = '';
    if (typeof c === 'string') text = c;
    else if (Array.isArray(c)) text = c.map((p) => (p && typeof p === 'object' && (p as { type?: string }).type === 'text' ? String((p as { text?: unknown }).text ?? '') : '')).join('\n');
    return { role: String(m.role), text };
  });
}

/** The latest observation the model got (the last user message that contains the element list or a screenshot note). */
export function lastObservation(req: MockChatRequest): string {
  const users = messageTexts(req).filter((m) => m.role === 'user');
  for (let i = users.length - 1; i >= 0; i--) if (users[i]!.text.startsWith('Observation')) return users[i]!.text;
  return '';
}

/** Mark number of the element called `name` in the latest observation (what a real model would read). */
export function markOf(req: MockChatRequest, name: string): number {
  const re = new RegExp(`\\[(\\d+)\\] [\\w ]+ "${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`);
  const m = re.exec(lastObservation(req));
  if (!m) throw new Error(`No element "${name}" in the observation:\n${lastObservation(req)}`);
  return Number(m[1]);
}

/**
 * Handler that plays `steps[i]` for the i-th chat request it sees from `model` (or any model when
 * omitted). A step is a turn or a function of the request; past the last step the last turn repeats
 * unless it is `undefined`.
 */
export function sequence(steps: Array<MockTurn | ((req: MockChatRequest) => MockTurn)>, model?: string): NonNullable<MockLlmOptions['handler']> {
  let n = 0;
  return (req) => {
    if (model && req.model !== model) return undefined;
    const step = steps[Math.min(n++, steps.length - 1)];
    return typeof step === 'function' ? step(req) : step;
  };
}

export const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
