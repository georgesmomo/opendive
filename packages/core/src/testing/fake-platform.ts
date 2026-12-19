/**
 * In-memory `Platform` with a scriptable virtual desktop. Used by unit tests, other modules' tests
 * and headless end-to-end tests. No Node built-ins: also runs in a browser.
 *
 * Quick tour:
 * ```ts
 * const p = createFakePlatform();
 * const mail = p.desktop.addWindow({ app: 'thunderbird', title: 'Inbox', bounds: { x: 0, y: 0, width: 1280, height: 800 }, focused: true,
 *   nodes: [{ id: 'send', role: 'button', name: 'Send', bounds: { x: 600, y: 700, width: 80, height: 30 } }] });
 * p.desktop.onAction(({ action, node, desktop }) => { if (node?.id === 'send') desktop.updateNode('send', { name: 'Sent!' }); });
 * await p.input.perform({ type: 'click', at: { x: 640, y: 715 } });
 * p.desktop.actions;        // recorded input
 * p.desktop.overlayCalls;   // ghost cursor / annotations
 * p.desktop.simulateUserActivity('mouse');
 * ```
 *
 * The screen: every capture returns a *tiny* valid PNG whose bytes depend only on the desktop's
 * content `version` (identical screen → identical bytes), while `frame.width/height/screenRect`
 * report realistic geometry (target rect downscaled to `maxWidth`). Any input action, focus change,
 * launch or node update bumps `version` (disable with `actionsChangeScreen = false`), and
 * `changeRatio` is `changeRatioOnChange` when the version moved since the last capture of that
 * target, else 0 (1 for the first capture). `forcedChangeRatio` overrides both.
 */
import type {
  A11yApi, A11yNode, A11yOptions, A11ySnapshot, Annotation, AppsApi, AudioApi, AudioDevice, AuditEntry, CaptureOptions,
  CaptureTarget, CursorSpeed, DisplayInfo, FetchLike, Frame, HistoryApi, InputAction, InputApi, InstalledApp,
  LocalModelStatus, OverlayApi, PcmChunk, PermissionKind, PermissionStatus, Platform, Point, Rect, ScreenApi,
  SecretsApi, SessionRecord, SkillFileEntry, SkillsFsApi, SpeechSegment, SystemApi, Unsubscribe, UserActivity, WindowInfo,
} from '../contracts/platform';
import { tinyPngBase64 } from './png';

// ───────────────────────────── helpers ─────────────────────────────

class Emitter<T extends unknown[]> {
  private ls = new Set<(...a: T) => void>();
  on(cb: (...a: T) => void): Unsubscribe {
    this.ls.add(cb);
    return () => { this.ls.delete(cb); };
  }
  emit(...a: T): void {
    for (const l of [...this.ls]) l(...a);
  }
  get size(): number { return this.ls.size; }
}

function contains(r: Rect, p: Point): boolean {
  return p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

// ───────────────────────────── desktop model ─────────────────────────────

export interface FakeNodeSpec {
  id?: string;
  parentId?: string;
  role: string;
  name: string;
  value?: string;
  description?: string;
  bounds: Rect;
  states?: string[];
}

export interface FakeWindowSpec {
  id?: string;
  title: string;
  app: string;
  bounds: Rect;
  focused?: boolean;
  pid?: number;
  nodes?: FakeNodeSpec[];
}

export interface FakeWindow {
  id: string;
  title: string;
  app: string;
  bounds: Rect;
  pid?: number;
  nodes: A11yNode[];
}

export interface RecordedAction {
  action: InputAction;
  speed?: CursorSpeed;
  at: number;
  /** Window under the action point (or focused window for keyboard actions). */
  windowId?: string;
  /** A11y node under the action point. */
  nodeId?: string;
}

export type OverlayCall =
  | { method: 'setCursor'; point: Point | null; opts?: { clicking?: boolean; durationMs?: number } }
  | { method: 'annotate'; items: Annotation[] }
  | { method: 'clear'; ids?: string[] };

export interface ActionContext {
  action: InputAction;
  desktop: FakeDesktop;
  /** Action point in screen px (click/scroll/move/drag end). */
  point?: Point;
  window?: FakeWindow;
  node?: A11yNode;
}

export type ActionHook = (ctx: ActionContext) => void | Promise<void>;

export interface FakeDesktopOptions {
  /** Virtual desktop / primary display bounds. Default 1920×1080 at 0,0. */
  bounds?: Rect;
  displays?: DisplayInfo[];
  now?: () => number;
  installedApps?: InstalledApp[];
}

/** The scriptable virtual desktop behind the fake platform. All fields are public for assertions. */
export class FakeDesktop {
  bounds: Rect;
  displays: DisplayInfo[];
  /** Front to back. */
  windows: FakeWindow[] = [];
  focusedId: string | null = null;
  clipboard = '';
  a11yAvailable = true;
  /** Screen content version: bumps on every change. */
  version = 0;
  actionsChangeScreen = true;
  changeRatioOnChange = 0.25;
  /** When set, capture/probe report this ratio instead of the automatic one. */
  forcedChangeRatio: number | null = null;
  pointer: Point = { x: 0, y: 0 };
  ghostCursor: Point | null = null;
  installedApps: InstalledApp[];
  now: () => number;

  readonly actions: RecordedAction[] = [];
  readonly overlayCalls: OverlayCall[] = [];
  readonly annotations = new Map<string, Annotation>();
  readonly captures: Array<CaptureOptions & { frameId: string }> = [];
  readonly probes: CaptureTarget[] = [];
  /** Every `a11y.snapshot` options object, in order. */
  readonly snapshotRequests: A11yOptions[] = [];
  readonly launched: Array<{ nameOrPath: string; args?: string[] }> = [];
  readonly focusCalls: string[] = [];
  readonly notifications: Array<{ title: string; body: string }> = [];
  /** Errors to throw from the next capture() calls (FIFO). */
  readonly captureErrors: Error[] = [];

  private seq = 0;
  private hooks = new Set<ActionHook>();
  private lastCaptureVersion = new Map<string, number>();
  private hold: Promise<void> | null = null;
  private actionStarted = new Emitter<[RecordedAction]>();
  readonly userActivity = new Emitter<[UserActivity]>();

  constructor(o: FakeDesktopOptions = {}) {
    this.bounds = o.bounds ?? { x: 0, y: 0, width: 1920, height: 1080 };
    this.displays = o.displays ?? [{ index: 0, name: 'FAKE-1', bounds: this.bounds, scaleFactor: 1, primary: true }];
    this.now = o.now ?? (() => Date.now());
    this.installedApps = o.installedApps ?? [];
  }

  nextId(prefix: string): string {
    return `${prefix}${++this.seq}`;
  }

  // ── windows ──
  addWindow(spec: FakeWindowSpec): FakeWindow {
    const w: FakeWindow = { id: spec.id ?? this.nextId('w'), title: spec.title, app: spec.app, bounds: { ...spec.bounds }, nodes: [] };
    if (spec.pid !== undefined) w.pid = spec.pid;
    this.windows.unshift(w);
    if (spec.nodes) this.setNodes(w.id, spec.nodes);
    if (spec.focused || this.focusedId === null) this.focusedId = w.id;
    else this.windows.push(this.windows.shift()!); // unfocused new windows go to the back
    this.markChanged();
    return w;
  }

  removeWindow(id: string): void {
    this.windows = this.windows.filter((w) => w.id !== id);
    if (this.focusedId === id) this.focusedId = this.windows[0]?.id ?? null;
    this.markChanged();
  }

  window(id: string): FakeWindow | undefined {
    return this.windows.find((w) => w.id === id);
  }

  focusWindow(id: string): void {
    const w = this.window(id);
    if (!w) throw new Error(`No window ${id}`);
    this.windows = [w, ...this.windows.filter((x) => x !== w)];
    this.focusedId = id;
    this.markChanged();
  }

  activeWindow(): FakeWindow | undefined {
    return this.focusedId ? this.window(this.focusedId) : undefined;
  }

  windowAt(p: Point): FakeWindow | undefined {
    return this.windows.find((w) => contains(w.bounds, p));
  }

  windowInfo(w: FakeWindow): WindowInfo {
    const info: WindowInfo = { id: w.id, title: w.title, app: w.app, bounds: { ...w.bounds }, focused: w.id === this.focusedId };
    if (w.pid !== undefined) info.pid = w.pid;
    return info;
  }

  // ── accessibility nodes ──
  setNodes(windowId: string, nodes: FakeNodeSpec[]): void {
    const w = this.window(windowId);
    if (!w) throw new Error(`No window ${windowId}`);
    w.nodes = nodes.map((n) => this.toNode(n));
    this.markChanged();
  }

  addNode(windowId: string, n: FakeNodeSpec): A11yNode {
    const w = this.window(windowId);
    if (!w) throw new Error(`No window ${windowId}`);
    const node = this.toNode(n);
    w.nodes.push(node);
    this.markChanged();
    return node;
  }

  updateNode(nodeId: string, patch: Partial<Omit<A11yNode, 'id'>>): void {
    const n = this.node(nodeId);
    if (!n) throw new Error(`No node ${nodeId}`);
    Object.assign(n, patch);
    this.markChanged();
  }

  removeNode(nodeId: string): void {
    for (const w of this.windows) w.nodes = w.nodes.filter((n) => n.id !== nodeId);
    this.markChanged();
  }

  node(id: string): A11yNode | undefined {
    for (const w of this.windows) {
      const n = w.nodes.find((x) => x.id === id);
      if (n) return n;
    }
    return undefined;
  }

  /** Smallest node of the top-most window under the point. */
  nodeAt(p: Point): A11yNode | undefined {
    const w = this.windowAt(p);
    if (!w) return undefined;
    const hits = w.nodes.filter((n) => contains(n.bounds, p));
    hits.sort((a, b) => a.bounds.width * a.bounds.height - b.bounds.width * b.bounds.height);
    return hits[0];
  }

  focusedNode(): A11yNode | undefined {
    return this.activeWindow()?.nodes.find((n) => n.states.includes('focused'));
  }

  private toNode(n: FakeNodeSpec): A11yNode {
    const node: A11yNode = { id: n.id ?? this.nextId('n'), role: n.role, name: n.name, bounds: { ...n.bounds }, states: [...(n.states ?? ['enabled'])] };
    if (n.parentId !== undefined) node.parentId = n.parentId;
    if (n.value !== undefined) node.value = n.value;
    if (n.description !== undefined) node.description = n.description;
    return node;
  }

  // ── screen ──
  markChanged(): void {
    this.version++;
  }

  /** React to input actions (after the built-in behaviour ran). */
  onAction(hook: ActionHook): Unsubscribe {
    this.hooks.add(hook);
    return () => { this.hooks.delete(hook); };
  }

  /** Simulate the human touching the mouse / keyboard (fires InputApi.onUserActivity). */
  simulateUserActivity(kind: 'mouse' | 'keyboard' = 'mouse'): void {
    this.userActivity.emit({ kind, at: this.now() });
  }

  /** Block every subsequent `input.perform` until the returned release function is called. */
  holdInput(): () => void {
    let release!: () => void;
    this.hold = new Promise<void>((r) => { release = r; });
    return () => { this.hold = null; release(); };
  }

  /** Resolves when the next `input.perform` starts. */
  nextAction(): Promise<RecordedAction> {
    return new Promise((resolve) => {
      const off = this.actionStarted.on((a) => { off(); resolve(a); });
    });
  }

  targetRect(target: CaptureTarget): Rect {
    if (target === 'active-window') return { ...(this.activeWindow()?.bounds ?? this.bounds) };
    if (target === 'primary-screen') return { ...(this.displays.find((d) => d.primary) ?? this.displays[0])!.bounds };
    if (target === 'all-screens') {
      const xs = this.displays.map((d) => d.bounds);
      const x1 = Math.min(...xs.map((r) => r.x)), y1 = Math.min(...xs.map((r) => r.y));
      const x2 = Math.max(...xs.map((r) => r.x + r.width)), y2 = Math.max(...xs.map((r) => r.y + r.height));
      return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    }
    const d = this.displays.find((x) => x.index === target.display);
    if (!d) throw new Error(`No display ${target.display}`);
    return { ...d.bounds };
  }

  private targetKey(t: CaptureTarget): string {
    return typeof t === 'string' ? t : `display:${t.display}`;
  }

  changeRatioFor(target: CaptureTarget): number {
    if (this.forcedChangeRatio !== null) return this.forcedChangeRatio;
    const last = this.lastCaptureVersion.get(this.targetKey(target));
    if (last === undefined) return 1;
    return last === this.version ? 0 : this.changeRatioOnChange;
  }

  capture(opts: CaptureOptions): Frame {
    const err = this.captureErrors.shift();
    if (err) throw err;
    // `hideSelf` with OpenDive's own window active: the window under it, as the X11 backend does.
    const self = opts.hideSelf && this.activeWindow()?.app === 'opendive';
    const under = self ? this.windows.find((w) => w.app !== 'opendive') : undefined;
    const rect = under && opts.target === 'active-window' ? { ...under.bounds } : this.targetRect(opts.target);
    const width = Math.max(1, Math.min(rect.width, opts.maxWidth));
    const height = Math.max(1, Math.round((rect.height * width) / rect.width));
    const changeRatio = this.changeRatioFor(opts.target);
    this.lastCaptureVersion.set(this.targetKey(opts.target), this.version);
    const id = this.nextId('f');
    this.captures.push({ ...opts, frameId: id });
    const active = self ? under : this.activeWindow();
    const frame: Frame = {
      id,
      takenAt: this.now(),
      mime: 'image/png',
      dataBase64: tinyPngBase64(this.version),
      width,
      height,
      screenRect: rect,
      changeRatio,
    };
    if (active) frame.activeWindow = this.windowInfo(active);
    return frame;
  }

  /** The window a snapshot reads, as the native backends choose it: the active one, unless it is
   *  unknown or OpenDive's own (app "opendive"); then `o.target` if it still exists (not focused). */
  a11yWindow(target?: A11yOptions['target']): { win: FakeWindow; focused: boolean } | undefined {
    const active = this.activeWindow();
    if (active && active.app !== 'opendive') return { win: active, focused: true };
    const others = this.windows.filter((w) => w.app !== 'opendive');
    const found = target && (
      (target.id !== undefined ? others.find((w) => w.id === target.id) : undefined)
      ?? (target.pid !== undefined ? others.find((w) => w.pid === target.pid && w.title === target.title) ?? others.find((w) => w.pid === target.pid) : undefined)
      ?? (target.pid === undefined ? others.find((w) => w.title === target.title) : undefined)
    );
    if (found) return { win: found, focused: false };
    return active ? { win: active, focused: true } : undefined;
  }

  snapshot(o: A11yOptions): A11ySnapshot {
    this.snapshotRequests.push(clone(o));
    const chosen = this.a11yWindow(o.target);
    const wins = o.scope === 'active-window' ? (chosen ? [chosen.win] : []) : this.windows;
    let nodes = wins.flatMap((w) => w.nodes.map((n) => clone(n)));
    if (o.interactiveOnly) nodes = nodes.filter((n) => !n.states.includes('offscreen'));
    const truncated = nodes.length > o.maxNodes;
    const snap: A11ySnapshot = { takenAt: this.now(), nodes: nodes.slice(0, o.maxNodes), truncated };
    if (o.scope === 'active-window' && chosen) snap.window = { ...this.windowInfo(chosen.win), focused: chosen.focused };
    return snap;
  }

  // ── input ──
  async perform(action: InputAction, speed?: CursorSpeed): Promise<void> {
    const point = actionPoint(action);
    const win = point ? this.windowAt(point) : this.activeWindow();
    const node = point ? this.nodeAt(point) : this.focusedNode();
    const rec: RecordedAction = { action: clone(action), at: this.now() };
    if (speed) rec.speed = speed;
    if (win) rec.windowId = win.id;
    if (node) rec.nodeId = node.id;
    this.actionStarted.emit(rec);
    if (this.hold) await this.hold;
    this.actions.push(rec);
    if (point) this.pointer = { ...point };
    // built-in behaviour: clicks focus windows and editable nodes, typing edits the focused node
    if (action.type === 'click' && win) {
      if (this.focusedId !== win.id) this.focusWindow(win.id);
      if (node) {
        for (const n of win.nodes) n.states = n.states.filter((s) => s !== 'focused');
        node.states.push('focused');
      }
    } else if (action.type === 'type') {
      const f = this.focusedNode();
      if (f) f.value = (f.value ?? '') + action.text;
    }
    if (this.actionsChangeScreen && action.type !== 'move') this.markChanged();
    const ctx: ActionContext = { action, desktop: this };
    if (point) ctx.point = point;
    if (win) ctx.window = win;
    if (node) ctx.node = node;
    for (const h of [...this.hooks]) await h(ctx);
  }

  async launch(nameOrPath: string, args?: string[]): Promise<void> {
    const rec: { nameOrPath: string; args?: string[] } = { nameOrPath };
    if (args) rec.args = args;
    this.launched.push(rec);
    const app = nameOrPath.toLowerCase().replace(/\s+/g, '-');
    const existing = this.windows.find((w) => w.app === app);
    if (existing) this.focusWindow(existing.id);
    else this.addWindow({ app, title: nameOrPath, bounds: { x: 0, y: 0, width: Math.min(1280, this.bounds.width), height: Math.min(800, this.bounds.height) }, focused: true });
  }
}

function actionPoint(a: InputAction): Point | undefined {
  switch (a.type) {
    case 'move': return a.to;
    case 'click': return a.at;
    case 'scroll': return a.at;
    case 'drag': return a.to;
    default: return undefined;
  }
}

// ───────────────────────────── platform pieces ─────────────────────────────

/** In-memory history (audit log + sessions). */
export class FakeHistory implements HistoryApi {
  readonly entries: AuditEntry[] = [];
  readonly sessionsById = new Map<string, SessionRecord>();
  private seq = 0;
  async appendAudit(e: AuditEntry): Promise<void> {
    this.entries.push({ ...clone(e), id: ++this.seq });
  }
  async audit(q: { sessionId?: string; limit?: number; before?: number }): Promise<AuditEntry[]> {
    let r = this.entries.filter((e) => (!q.sessionId || e.sessionId === q.sessionId) && (q.before === undefined || (e.id ?? 0) < q.before));
    r = r.slice().reverse();
    return q.limit ? r.slice(0, q.limit) : r;
  }
  async upsertSession(s: SessionRecord): Promise<void> {
    this.sessionsById.set(s.id, clone(s));
  }
  async sessions(q: { limit?: number }): Promise<SessionRecord[]> {
    const r = [...this.sessionsById.values()].sort((a, b) => b.startedAt - a.startedAt);
    return q.limit ? r.slice(0, q.limit) : r;
  }
  async clear(): Promise<void> {
    this.entries.length = 0;
    this.sessionsById.clear();
  }
}

/** In-memory skills folder. `resources[id][relPath]` holds resource contents. */
export class FakeSkillsFs implements SkillsFsApi {
  readonly entries = new Map<string, SkillFileEntry>();
  readonly resources = new Map<string, Map<string, string>>();
  readonly imports: string[] = [];
  constructor(private dir = '/fake/skills') {}
  add(id: string, skillMd: string, resources: Record<string, string> = {}, source: 'user' | 'builtin' = 'user'): SkillFileEntry {
    const e: SkillFileEntry = { id, path: `${this.dir}/${id}`, skillMd, resources: Object.keys(resources), source };
    this.entries.set(id, e);
    this.resources.set(id, new Map(Object.entries(resources)));
    return e;
  }
  async list(): Promise<SkillFileEntry[]> { return [...this.entries.values()].map((e) => clone(e)); }
  async write(id: string, skillMd: string): Promise<SkillFileEntry> {
    const prev = this.entries.get(id);
    const e: SkillFileEntry = { id, path: `${this.dir}/${id}`, skillMd, resources: prev?.resources ?? [], source: 'user' };
    this.entries.set(id, e);
    return clone(e);
  }
  async delete(id: string): Promise<void> { this.entries.delete(id); this.resources.delete(id); }
  async readResource(id: string, relPath: string): Promise<string> {
    const r = this.resources.get(id)?.get(relPath);
    if (r === undefined) throw new Error(`Resource not found: ${id}/${relPath}`);
    return r;
  }
  async import(source: string): Promise<string[]> { this.imports.push(source); return []; }
  async userDir(): Promise<string> { return this.dir; }
}

/**
 * Minimal audio stub: records playback, lets tests emit VAD events. Designed to be subclassed
 * or field-patched by voice tests (`transcribeImpl`, `synthesizeImpl`).
 */
export class FakeAudio implements AudioApi {
  readonly played: PcmChunk[] = [];
  capturing = false;
  captureOpts: { deviceId?: string; vad: boolean; raw?: boolean; sampleRate?: number } | null = null;
  inputs: AudioDevice[] = [{ id: 'mic', name: 'Fake microphone', default: true }];
  outputs: AudioDevice[] = [{ id: 'spk', name: 'Fake speakers', default: true }];
  models: LocalModelStatus[] = [];
  transcribeImpl: (audio: PcmChunk, opts?: { language?: string; model?: string }) => Promise<{ text: string; language?: string }> =
    async () => { throw new Error('No local STT model installed (fake)'); };
  synthesizeImpl: (text: string, opts?: { voice?: string; speed?: number; model?: string }) => Promise<PcmChunk> =
    async () => ({ sampleRate: 16000, dataBase64: '' });

  protected speechStart = new Emitter<[]>();
  protected speechEnd = new Emitter<[SpeechSegment]>();
  protected raw = new Emitter<[PcmChunk]>();
  protected level = new Emitter<[number]>();
  protected playbackIdle = new Emitter<[]>();
  protected modelProgress = new Emitter<[LocalModelStatus]>();

  async inputDevices() { return this.inputs; }
  async outputDevices() { return this.outputs; }
  async startCapture(opts: { deviceId?: string; vad: boolean; raw?: boolean; sampleRate?: number }) { this.capturing = true; this.captureOpts = opts; }
  async stopCapture() { this.capturing = false; }
  onSpeechStart(cb: () => void) { return this.speechStart.on(cb); }
  onSpeechEnd(cb: (seg: SpeechSegment) => void) { return this.speechEnd.on(cb); }
  onRawAudio(cb: (chunk: PcmChunk) => void) { return this.raw.on(cb); }
  onLevel(cb: (level: number) => void) { return this.level.on(cb); }
  async play(chunk: PcmChunk) { this.played.push(chunk); }
  async stopPlayback() { this.playbackIdle.emit(); }
  onPlaybackIdle(cb: () => void) { return this.playbackIdle.on(cb); }
  localTranscribe(audio: PcmChunk, opts?: { language?: string; model?: string }) { return this.transcribeImpl(audio, opts); }
  localSynthesize(text: string, opts?: { voice?: string; speed?: number; model?: string }) { return this.synthesizeImpl(text, opts); }
  async localModels() { return this.models; }
  async downloadLocalModel(id: string) {
    const m = this.models.find((x) => x.id === id);
    if (m) { m.installed = true; this.modelProgress.emit({ ...m, progress: 1 }); }
  }
  onLocalModelProgress(cb: (s: LocalModelStatus) => void) { return this.modelProgress.on(cb); }

  // ── test drivers ──
  emitSpeechStart(): void { this.speechStart.emit(); }
  emitSpeechEnd(seg: SpeechSegment): void { this.speechEnd.emit(seg); }
  emitRawAudio(chunk: PcmChunk): void { this.raw.emit(chunk); }
  emitLevel(level: number): void { this.level.emit(level); }
  emitPlaybackIdle(): void { this.playbackIdle.emit(); }
}

export interface FakePlatformOptions extends FakeDesktopOptions {
  fetch?: FetchLike;
  os?: { platform: 'linux' | 'macos' | 'windows'; version: string; sessionType?: 'x11' | 'wayland' };
}

export interface FakePlatform extends Platform {
  desktop: FakeDesktop;
  audio: FakeAudio;
  history: FakeHistory;
  skillsFs: FakeSkillsFs;
  /** Secrets store contents. */
  secretValues: Map<string, string>;
  /** Shortcut map last registered + a driver to fire one. */
  shortcuts: Record<string, string>;
  fireShortcut(id: string, phase?: 'pressed' | 'released'): void;
}

export function createFakePlatform(o: FakePlatformOptions = {}): FakePlatform {
  const desktop = new FakeDesktop(o);
  const history = new FakeHistory();
  const skillsFs = new FakeSkillsFs();
  const audio = new FakeAudio();
  const secretValues = new Map<string, string>();
  const shortcutEmitter = new Emitter<[string, 'pressed' | 'released']>();

  const screen: ScreenApi = {
    async capture(opts) { return desktop.capture(opts); },
    async probeChange(target) { desktop.probes.push(target); return desktop.changeRatioFor(target); },
    async displays() { return clone(desktop.displays); },
  };
  const input: InputApi = {
    perform: (action, opts) => desktop.perform(action, opts?.speed),
    async cursorPosition() { return { ...desktop.pointer }; },
    onUserActivity: (cb) => desktop.userActivity.on(cb),
  };
  const apps: AppsApi = {
    async windows() { return desktop.windows.map((w) => desktop.windowInfo(w)); },
    async activeWindow() { const w = desktop.activeWindow(); return w ? desktop.windowInfo(w) : null; },
    async focus(id) { desktop.focusCalls.push(id); desktop.focusWindow(id); },
    launch: (name, args) => desktop.launch(name, args),
    async installed() { return clone(desktop.installedApps); },
  };
  const a11y: A11yApi = {
    async available() { return desktop.a11yAvailable; },
    async snapshot(opts) { return desktop.snapshot(opts); },
  };
  const overlay: OverlayApi = {
    async setCursor(point, opts) {
      const call: OverlayCall = { method: 'setCursor', point: point ? { ...point } : null };
      if (opts) call.opts = { ...opts };
      desktop.overlayCalls.push(call);
      desktop.ghostCursor = point;
    },
    async annotate(items) {
      desktop.overlayCalls.push({ method: 'annotate', items: clone(items) });
      for (const it of items) desktop.annotations.set(it.id, clone(it));
    },
    async clear(ids) {
      const call: OverlayCall = { method: 'clear' };
      if (ids) call.ids = [...ids];
      desktop.overlayCalls.push(call);
      if (!ids) desktop.annotations.clear();
      else for (const id of ids) desktop.annotations.delete(id);
    },
  };
  const secrets: SecretsApi = {
    async get(n) { return secretValues.get(n) ?? null; },
    async set(n, v) { secretValues.set(n, v); },
    async delete(n) { secretValues.delete(n); },
    async backend() { return 'keychain'; },
  };
  const platform: FakePlatform = {
    desktop,
    screen,
    input,
    apps,
    a11y,
    overlay,
    audio,
    secrets,
    skillsFs,
    history,
    secretValues,
    shortcuts: {},
    fireShortcut(id, phase = 'pressed') { shortcutEmitter.emit(id, phase); },
    system: undefined as unknown as SystemApi,
    fetch: o.fetch ?? ((async () => { throw new Error('fetch is not available in the fake platform'); }) as unknown as FetchLike),
  };
  platform.system = {
    async os() { return o.os ?? { platform: 'linux', version: 'fake', sessionType: 'x11' }; },
    async permissions(): Promise<PermissionStatus[]> {
      return (['screen-capture', 'input-control', 'accessibility', 'microphone'] as PermissionKind[]).map((kind) => ({ kind, state: 'granted' }));
    },
    async requestPermission(kind) { return { kind, state: 'granted' }; },
    async openPermissionSettings() {},
    async readClipboard() { return desktop.clipboard; },
    async writeClipboard(t) { desktop.clipboard = t; },
    async setShortcuts(map) { platform.shortcuts = { ...map }; return { failed: [] }; },
    onShortcut: (cb) => shortcutEmitter.on(cb),
    async notify(title, body) { desktop.notifications.push({ title, body }); },
  };
  return platform;
}
