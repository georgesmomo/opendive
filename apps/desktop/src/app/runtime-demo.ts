/**
 * Demo runtime: a scripted `AgentSession` replaying realistic `AgentEvent`s, so the whole UI can be
 * developed, tested and screenshotted without any LLM or native layer.
 *
 *  - `story` (default): interactive. `send()` plays a full task: skill activation, frames, streamed
 *    text, tool calls with ghost-cursor moves, a question with choices, a sensitive-action
 *    confirmation (waits for `confirm()`), usage and `done`. Guide mode annotates instead of acting,
 *    Ask mode only answers.
 *  - any other scenario: jumps straight to a static state (see DEMO_SCENARIOS).
 */
import type {
  AgentEvent, AgentMode, AgentSession, AgentStatus, Annotation, LlmRouter, Platform, SendOptions, ToolTargetLabels, Unsubscribe, VoiceController, VoiceEvent, VoiceState,
} from '@opendive/core';
import { createSkillRegistry } from '@opendive/core/skills';
import { PRESETS } from '@opendive/core/llm/presets';
import type { AppRuntime, DemoControl, DemoScenario } from './runtime';
import type { SettingsStore } from '@/settings/store';

export interface DemoOptions {
  platform: Platform;
  settings: SettingsStore;
  scenario: DemoScenario;
  /** Time multiplier for scripted delays (0 = no waiting; tests). Default: `?demoSpeed=` or 1. */
  speed?: number;
}

const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class DemoAbort extends Error {}

export class DemoSession implements AgentSession {
  readonly id = 'demo-session';
  mode: AgentMode = 'act';
  private _status: AgentStatus = 'idle';
  private log: AgentEvent[] = [];
  private listeners = new Set<(e: AgentEvent) => void>();
  private run = 0;
  private waiters = new Map<string, (v: string | boolean) => void>();
  private n = 0;

  constructor(private platform: Platform, private speed: number) {}

  get status(): AgentStatus {
    return this._status;
  }

  private wait = (ms: number) => (this.speed === 0 ? Promise.resolve() : sleepMs(ms * this.speed));
  private id_ = (p: string) => `${p}-${++this.n}`;

  emit(e: AgentEvent): void {
    if (e.type === 'status') this._status = e.status;
    this.log.push(e);
    for (const l of [...this.listeners]) l(e);
  }

  on(cb: (e: AgentEvent) => void): Unsubscribe {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  history(): AgentEvent[] {
    return [...this.log];
  }
  /** "New conversation" in the demo: stop what plays and forget the story so far. */
  async newConversation(): Promise<void> {
    await this.stop();
    this.log = [];
  }
  /** Drop everything (scenario switch). */
  reset(): void {
    this.run++;
    this.waiters.forEach((w) => w(false));
    this.waiters.clear();
    this.log = [];
    this._status = 'idle';
    for (const l of [...this.listeners]) l({ type: 'status', status: 'idle' });
  }
  /** Load a static scenario: events are appended without timers. */
  load(events: AgentEvent[]): void {
    this.reset();
    this.log = [];
    for (const e of events) this.emit(e);
  }

  async send(text: string, opts: SendOptions = {}): Promise<void> {
    if (this._status !== 'idle' && this._status !== 'error') {
      // Steering: injected at the next step.
      this.emit({ type: 'user-message', id: this.id_('u'), text, via: opts.via ?? 'text' });
      return;
    }
    const run = ++this.run;
    void this.play(text, opts, run).catch((e) => {
      if (!(e instanceof DemoAbort)) console.error('[demo]', e);
    });
  }

  async stop(): Promise<void> {
    this.run++;
    this.waiters.forEach((w) => w(false));
    this.waiters.clear();
    await this.platform.overlay.setCursor(null).catch(() => undefined);
    await this.platform.overlay.clear().catch(() => undefined);
    this.emit({ type: 'status', status: 'idle', detail: 'stopped' });
  }
  pause(): void {
    if (this._status !== 'idle') this.emit({ type: 'status', status: 'paused' });
  }
  resume(): void {
    if (this._status === 'paused') this.emit({ type: 'status', status: 'thinking' });
  }
  confirm(id: string, approved: boolean): void {
    this.waiters.get(id)?.(approved);
  }
  answer(id: string, text: string): void {
    this.emit({ type: 'user-message', id: this.id_('u'), text, via: 'text' });
    this.waiters.get(id)?.(text);
  }
  async dispose(): Promise<void> {
    this.run++;
    this.listeners.clear();
  }

  // ───────────── the script ─────────────

  private guard(run: number) {
    if (run !== this.run) throw new DemoAbort();
  }
  private async step(run: number, ms: number) {
    await this.wait(ms);
    this.guard(run);
  }
  private ask<T extends string | boolean>(id: string, run: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.waiters.set(id, (v) => {
        this.waiters.delete(id);
        if (run !== this.run) reject(new DemoAbort());
        else resolve(v as T);
      });
    });
  }
  private async stream(run: number, text: string) {
    const id = this.id_('a');
    const words = text.split(/(?<=\s)/);
    for (const w of words) {
      this.emit({ type: 'assistant-delta', id, delta: w });
      await this.step(run, 35);
    }
    this.emit({ type: 'assistant-message', id, text });
  }
  private usage(role: 'orchestrator' | 'vision', i: number, o: number, cost: number, images?: number) {
    this.emit({ type: 'usage', usage: { role, providerId: 'demo', model: role === 'vision' ? 'demo-vision' : 'demo-orchestrator', inputTokens: i, outputTokens: o, images, costUsd: cost } });
  }

  private async play(text: string, opts: SendOptions, run: number): Promise<void> {
    const started = Date.now();
    const o = this.platform.overlay;
    const move = async (x: number, y: number, label: string, clicking = false) => {
      await o.setCursor({ x, y }, { durationMs: 450 });
      await this.step(run, 500);
      if (clicking) {
        await o.setCursor({ x, y }, { clicking: true, durationMs: 0 });
        await this.step(run, 250);
      }
      void label;
    };
    try {
      this.emit({ type: 'user-message', id: this.id_('u'), text, via: opts.via ?? 'text' });
      // no status detail: the real core sends none (only "stopped"), and an English one would show in every language
      this.emit({ type: 'status', status: 'thinking' });
      await this.step(run, 500);
      this.emit({ type: 'skill-activated', skillId: 'draft-email', name: 'Draft an email reply' });
      this.emit({ type: 'frame', frameId: this.id_('f'), reason: 'initial', width: 1280, height: 720, bytes: 86_016 });
      this.usage('vision', 1850, 240, 0.0042, 1);
      await this.step(run, 500);

      if (this.mode === 'ask') {
        await this.stream(run, 'Sarah is asking whether the Q3 planning review can move to Thursday. You have a free slot Thursday at 10:00 and 15:00 according to the calendar on screen.');
        this.usage('orchestrator', 2300, 96, 0.0061);
        this.emit({ type: 'done', summary: 'Answered from the screen', steps: 1, durationMs: Date.now() - started });
        this.emit({ type: 'status', status: 'idle' });
        return;
      }

      if (this.mode === 'guide') {
        await this.stream(run, 'I will show you where to click. Start with the message from Sarah, then press Reply.');
        const items: Annotation[] = [
          { id: 'g1', kind: 'box', rect: { x: 220, y: 262, width: 520, height: 64 }, label: '1. Open Sarah’s message' },
          { id: 'g2', kind: 'arrow', from: { x: 1180, y: 190 }, to: { x: 1368, y: 232 }, label: '2. Click Reply' },
          { id: 'g3', kind: 'text', at: { x: 760, y: 620 }, text: 'Then type your answer here' },
        ];
        await o.annotate(items);
        this.emit({ type: 'tool-call', call: { id: 'ann', name: 'annotate', input: { items }, summary: 'Highlight 3 areas on screen' } });
        this.emit({ type: 'tool-result', id: 'ann', ok: true, summary: 'Shown' });
        await this.step(run, 800);
        this.usage('orchestrator', 2600, 180, 0.0088);
        this.emit({ type: 'done', summary: 'Guided you through the reply', steps: 2, durationMs: Date.now() - started });
        this.emit({ type: 'status', status: 'idle' });
        return;
      }

      await this.stream(run, 'I can see your inbox in Thunderbird. I will open Sarah’s message first, then write the reply.');
      this.emit({ type: 'status', status: 'acting' });
      const c1 = { id: this.id_('t'), name: 'click', input: { element: 4 }, summary: 'Click “Sarah Mitchell – Q3 planning”', targetLabels: { target: 'Sarah Mitchell – Q3 planning' } };
      this.emit({ type: 'tool-call', call: c1 });
      await move(480, 294, c1.summary, true);
      this.emit({ type: 'tool-result', id: c1.id, ok: true, summary: 'Message opened' });
      this.emit({ type: 'frame', frameId: this.id_('f'), reason: 'after-action', width: 1280, height: 720, bytes: 91_648 });
      await this.step(run, 300);

      this.emit({ type: 'status', status: 'thinking' });
      this.usage('orchestrator', 3100, 210, 0.0094);
      const qid = this.id_('q');
      this.emit({ type: 'question', id: qid, text: 'Which slot should I propose on Thursday?', choices: ['10:00', '15:00', 'Either, let them pick'] });
      this.emit({ type: 'status', status: 'awaiting-user' });
      const slot = await this.ask<string>(qid, run);
      this.guard(run);

      this.emit({ type: 'status', status: 'acting' });
      const c2 = { id: this.id_('t'), name: 'click', input: { element: 7 }, summary: 'Click “Reply”', targetLabels: { target: 'Reply' } };
      this.emit({ type: 'tool-call', call: c2 });
      await move(1368, 232, c2.summary, true);
      this.emit({ type: 'tool-result', id: c2.id, ok: true, summary: 'Compose window opened' });
      const c3 = { id: this.id_('t'), name: 'type_text', input: { text: `Hi Sarah, Thursday works. ${slot} suits me.` }, summary: `Type “Hi Sarah, Thursday works. ${slot} suits me.”` };
      this.emit({ type: 'tool-call', call: c3 });
      await move(760, 600, c3.summary);
      this.emit({ type: 'tool-result', id: c3.id, ok: true, summary: 'Typed 44 characters' });
      this.emit({ type: 'frame', frameId: this.id_('f'), reason: 'after-action', width: 1280, height: 720, bytes: 79_872 });
      this.usage('orchestrator', 3600, 150, 0.0102);

      this.emit({ type: 'status', status: 'thinking' });
      await this.step(run, 400);
      const send = {
        id: this.id_('t'),
        name: 'click',
        input: { element: 12 },
        summary: 'Click “Send”',
        targetLabels: { target: 'Send' },
        sensitive: { kind: 'send-message', reason: 'This sends an email to Sarah Mitchell that cannot be recalled.' },
      };
      this.emit({ type: 'tool-call', call: send });
      const cid = this.id_('c');
      this.emit({ type: 'confirmation-request', id: cid, call: send, expiresAt: Date.now() + 30_000 });
      this.emit({ type: 'status', status: 'awaiting-confirmation' });
      await o.setCursor({ x: 640, y: 690 }, { durationMs: 400 });
      const ok = await this.ask<boolean>(cid, run);
      this.guard(run);
      this.emit({ type: 'confirmation-resolved', id: cid, approved: ok });
      if (ok) {
        this.emit({ type: 'status', status: 'acting' });
        await move(640, 690, send.summary, true);
        this.emit({ type: 'tool-result', id: send.id, ok: true, summary: 'Email sent' });
        this.emit({ type: 'status', status: 'speaking' });
        await this.stream(run, 'Done. I replied to Sarah and proposed Thursday.');
      } else {
        this.emit({ type: 'tool-result', id: send.id, ok: false, summary: 'Denied by you' });
        await this.stream(run, 'Understood. I left the reply as a draft and did not send it.');
      }
      this.usage('orchestrator', 3900, 60, 0.0103);
      await o.setCursor(null);
      this.emit({ type: 'done', summary: ok ? 'Replied to Sarah' : 'Left the reply as a draft', steps: 4, durationMs: Date.now() - started });
      this.emit({ type: 'status', status: 'idle' });
    } catch (e) {
      if (e instanceof DemoAbort) return;
      throw e;
    }
  }
}

// ───────────────────────────── static scenarios ─────────────────────────────

const call = (id: string, name: string, summary: string, input: unknown = {}, sensitive?: { kind: string; reason: string }, targetLabels: ToolTargetLabels = {}) => ({
  id, name, input, summary, sensitive, targetLabels,
});

function base(): AgentEvent[] {
  return [
    { type: 'user-message', id: 'u1', text: 'Reply to Sarah and propose Thursday', via: 'text' },
    { type: 'skill-activated', skillId: 'draft-email', name: 'Draft an email reply' },
    { type: 'frame', frameId: 'f1', reason: 'initial', width: 1280, height: 720, bytes: 86_016 },
    { type: 'assistant-message', id: 'a1', text: 'I can see your inbox in Thunderbird. I will open Sarah’s message first.' },
    { type: 'tool-call', call: call('t1', 'click', 'Click “Sarah Mitchell – Q3 planning”', { element: 4 }, undefined, { target: 'Sarah Mitchell – Q3 planning' }) },
    { type: 'tool-result', id: 't1', ok: true, summary: 'Message opened' },
  ];
}

export function scenarioEvents(s: DemoScenario, now = Date.now()): AgentEvent[] {
  switch (s) {
    case 'idle':
    case 'empty':
    case 'story':
      return [];
    case 'listening':
      return [{ type: 'user-partial', text: 'reply to Sarah and propose' }, { type: 'status', status: 'listening' }];
    case 'transcribing':
      return [{ type: 'user-partial', text: 'reply to Sarah and propose Thursday' }, { type: 'status', status: 'transcribing' }];
    case 'thinking':
      return [...base().slice(0, 3), { type: 'status', status: 'thinking' }];
    case 'acting':
      return [
        ...base(),
        { type: 'tool-call', call: call('t2', 'type_text', 'Type “Hi Sarah, Thursday works for me.”', { text: 'Hi Sarah, Thursday works for me.' }) },
        { type: 'status', status: 'acting' },
      ];
    case 'speaking':
      return [...base(), { type: 'assistant-message', id: 'a2', text: 'Done. I replied to Sarah and proposed Thursday at 10:00.' }, { type: 'status', status: 'speaking' }];
    case 'confirm': {
      const send = call('t3', 'click', 'Click “Send”', { element: 12 }, { kind: 'send-message', reason: 'This sends an email to Sarah Mitchell that cannot be recalled.' }, { target: 'Send' });
      return [
        ...base(),
        { type: 'tool-call', call: send },
        { type: 'confirmation-request', id: 'c1', call: send, expiresAt: now + 30_000 },
        { type: 'status', status: 'awaiting-confirmation' },
      ];
    }
    case 'question':
      return [...base(), { type: 'question', id: 'q1', text: 'What should the subject of the reply be?' }, { type: 'status', status: 'awaiting-user' }];
    case 'choices':
      return [
        ...base(),
        { type: 'question', id: 'q1', text: 'Which slot should I propose on Thursday?', choices: ['10:00', '15:00', 'Either, let them pick'] },
        { type: 'status', status: 'awaiting-user' },
      ];
    case 'takeover':
      return [
        ...base(),
        { type: 'takeover', by: 'mouse' },
        { type: 'takeover-countdown', resumeAt: now + 60_000 },
        { type: 'status', status: 'paused' },
      ];
    case 'blocked':
      return [
        ...base(),
        { type: 'blocked', reason: 'Bitwarden is on your blocked apps list, so I will not touch it. Remove it in Settings > Safety & apps if you want me to.' },
        { type: 'status', status: 'idle' },
      ];
    case 'error':
      return [
        ...base(),
        { type: 'error', message: 'The model did not answer in time (provider “openai”: 504 gateway timeout).', recoverable: true },
        { type: 'status', status: 'error' },
      ];
    case 'done':
      return [
        ...base(),
        { type: 'usage', usage: { role: 'vision', providerId: 'demo', model: 'demo-vision', inputTokens: 1850, outputTokens: 240, images: 1, costUsd: 0.0042 } },
        { type: 'usage', usage: { role: 'orchestrator', providerId: 'demo', model: 'demo-orchestrator', inputTokens: 9400, outputTokens: 620, costUsd: 0.0281 } },
        { type: 'assistant-message', id: 'a2', text: 'Done. I replied to Sarah and proposed Thursday at 10:00.' },
        { type: 'done', summary: 'Replied to Sarah', steps: 4, durationMs: 18_400 },
        { type: 'status', status: 'idle' },
      ];
    case 'video':
      return [...base().slice(0, 3), { type: 'status', status: 'thinking' }];
    case 'long':
      return [
        ...scenarioEvents('done'),
        { type: 'user-message', id: 'u2', text: '/draft-email intent="decline the invitation politely"', via: 'text' },
        { type: 'skill-activated', skillId: 'draft-email', name: 'Draft an email reply' },
        { type: 'user-message', id: 'u3', text: 'and then archive it', via: 'voice' },
        { type: 'tool-call', call: call('t9', 'press_key', 'Press ctrl+shift+a', { combo: 'ctrl+shift+a' }) },
        { type: 'tool-result', id: 't9', ok: false, summary: 'Shortcut not handled by the focused window' },
        ...scenarioEvents('confirm', now).slice(6),
        { type: 'status', status: 'awaiting-confirmation' },
      ];
  }
}

// ───────────────────────────── demo voice ─────────────────────────────

class DemoVoice implements VoiceController {
  private _state: VoiceState = 'idle';
  private ls = new Set<(e: VoiceEvent) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private typed = 0;
  constructor(private session: AgentSession, private speed: number) {}
  get state() {
    return this._state;
  }
  private emit(e: VoiceEvent) {
    if (e.type === 'state') this._state = e.state;
    for (const l of [...this.ls]) l(e);
  }
  async start() {
    this.pttDown();
  }
  async stop() {
    this.pttUp();
  }
  private static readonly PHRASE = 'reply to Sarah and propose Thursday';
  pttDown() {
    if (this._state === 'listening') return;
    this.emit({ type: 'state', state: 'listening' });
    this.typed = 0;
    const words = DemoVoice.PHRASE.split(' ');
    let tick = 0;
    this.timer = setInterval(() => {
      tick++;
      this.emit({ type: 'level', level: Math.min(1, 0.25 + Math.abs(Math.sin(tick / 2)) * 0.6 + Math.random() * 0.15) });
      if (tick % 4 === 0 && this.typed < words.length) {
        this.typed++;
        this.emit({ type: 'partial', text: words.slice(0, this.typed).join(' ') });
      }
    }, 90);
  }
  pttUp() {
    if (this._state !== 'listening') return;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.emit({ type: 'level', level: 0 });
    this.emit({ type: 'state', state: 'transcribing' });
    setTimeout(() => {
      this.emit({ type: 'final', text: DemoVoice.PHRASE });
      this.emit({ type: 'state', state: 'waiting-agent' });
      void this.session.send(DemoVoice.PHRASE, { via: 'voice' });
      setTimeout(() => this.emit({ type: 'state', state: 'idle' }), 400 * this.speed);
    }, 600 * this.speed);
  }
  // Conversation mode, for screenshots of the voice strip: `?demoVoice=listening|speaking|muted`
  // chooses the state the strip stays in after "Switch to voice" (default: listening).
  private conv = false;
  private mutedNow = false;
  get conversation() {
    return this.conv;
  }
  get muted() {
    return this.mutedNow;
  }
  async startConversation() {
    const want = new URLSearchParams(window.location.search).get('demoVoice') ?? 'listening';
    this.conv = true;
    this.mutedNow = want === 'muted';
    this.emit({ type: 'conversation', active: true, muted: this.mutedNow });
    this.emit({ type: 'state', state: want === 'speaking' ? 'speaking' : 'listening' });
    if (want === 'listening') this.emit({ type: 'level', level: 0.55 });
  }
  async stopConversation() {
    this.conv = false;
    this.mutedNow = false;
    this.emit({ type: 'conversation', active: false, muted: false, reason: 'user' });
    this.emit({ type: 'state', state: 'idle' });
  }
  async setMuted(m: boolean) {
    this.mutedNow = m;
    this.emit({ type: 'conversation', active: this.conv, muted: m });
  }
  async say() {}
  async interrupt() {}
  on(cb: (e: VoiceEvent) => void) {
    this.ls.add(cb);
    return () => this.ls.delete(cb);
  }
}

// ───────────────────────────── runtime ─────────────────────────────

function demoRouter(): LlmRouter {
  return {
    presets: () => PRESETS,
    async listModels() {
      return [];
    },
    async testConnection() {
      return { ok: false, error: 'Demo mode: no provider is called.' };
    },
    async languageModel() {
      throw new Error('Demo mode: no model');
    },
    async capabilities() {
      return {};
    },
    estimateCost: () => undefined,
  };
}

export async function createDemoRuntime({ platform, settings, scenario, speed }: DemoOptions): Promise<AppRuntime> {
  const q = new URLSearchParams(window.location.search).get('demoSpeed');
  const sp = speed ?? (q !== null && Number.isFinite(Number(q)) ? Number(q) : 1);
  const getSettings = () => settings.getState().settings;
  const skills = createSkillRegistry({ fs: platform.skillsFs, getSettings });
  await skills.reload().catch(() => undefined);

  const session = new DemoSession(platform, sp);
  session.mode = getSettings().general.defaultMode;
  const voice = new DemoVoice(session, sp);

  let current = scenario;
  const apply = (s: DemoScenario) => {
    current = s;
    session.load(scenarioEvents(s));
    // Static scenarios that depend on settings.
    if (s === 'video') settings.getState().update({ capture: { mode: 'video', video: { costWarningAcknowledged: true } } });
    if (s === 'empty') settings.getState().update({ providers: [], roles: { orchestrator: null } });
    else if (!settings.getState().settings.roles.orchestrator) {
      settings.getState().update({
        providers: [{ id: 'demo', kind: 'openai-compatible', label: 'Demo', enabled: true }],
        roles: { orchestrator: { providerId: 'demo', model: 'demo-orchestrator' } },
      });
    }
    if (s !== 'video' && getSettings().capture.mode === 'video') settings.getState().update({ capture: { mode: 'capture' } });
  };
  apply(scenario);

  const demo: DemoControl = {
    get scenario() {
      return current;
    },
    async play(s) {
      apply(s);
    },
  };

  return {
    platform,
    router: demoRouter(),
    skills,
    session,
    voice,
    demo,
    async beforeTask() {},
    async dispose() {
      await session.dispose();
    },
  };
}
