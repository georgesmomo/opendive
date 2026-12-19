/**
 * Native bridge contract. The agent core only talks to the OS through `Platform`.
 * - In the desktop app it is implemented with Tauri `invoke` (apps/desktop/src/platform).
 * - In tests it is implemented by an in-memory fake (packages/core/src/testing).
 *
 * COORDINATES: every Point/Rect here is in *physical pixels of the virtual desktop*
 * (origin = top-left of the primary display; other displays may have negative coords).
 * The model works in *image* pixels of the frame it was shown; the core converts with
 * `frame.screenRect` (see agent/coords).
 */

export type Unsubscribe = () => void;

export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; width: number; height: number }

// ───────────────────────────── Screen ─────────────────────────────

export type CaptureTarget = 'active-window' | 'primary-screen' | 'all-screens' | { display: number };
export type ImageFormat = 'jpeg' | 'webp' | 'png';

export interface CaptureOptions {
  target: CaptureTarget;
  /** Downscale so the encoded image is at most this wide (never upscale). */
  maxWidth: number;
  format: ImageFormat;
  /** 1..100, ignored for png. */
  quality: number;
  /** Keep OpenDive's own windows (panel, overlay) out of the picture when the OS allows it. */
  hideSelf?: boolean;
}

export interface WindowInfo {
  id: string;
  title: string;
  /** Executable / app name, lower-case, without extension (e.g. "firefox", "excel"). */
  app: string;
  pid?: number;
  bounds: Rect;
  focused: boolean;
}

export interface DisplayInfo {
  index: number;
  name: string;
  bounds: Rect;
  scaleFactor: number;
  primary: boolean;
}

export interface Frame {
  id: string;
  takenAt: number;
  mime: string;
  dataBase64: string;
  /** Encoded image size in px. */
  width: number;
  height: number;
  /** Region of the virtual desktop covered by the image. */
  screenRect: Rect;
  /** 0..1 share of pixels that differ from the previous frame captured for the same target (1 for the first). */
  changeRatio: number;
  activeWindow?: WindowInfo;
  /**
   * Additive, optional (lot "agent loop"): coarse luma grid of the captured region,
   * `"<cols>x<rows>:<hex digit per cell>"`. Compared by the agent to tell "same screen as before"
   * from "something changed" (see agent/progress.ts). Absent on old backends.
   */
  signature?: string;
}

export interface ScreenApi {
  capture(opts: CaptureOptions): Promise<Frame>;
  /** Cheap probe: grab + diff against the last *captured* frame of that target, no encoding. Returns 0..1. */
  probeChange(target: CaptureTarget): Promise<number>;
  displays(): Promise<DisplayInfo[]>;
}

// ───────────────────────────── Input ─────────────────────────────

export type MouseButton = 'left' | 'right' | 'middle';
export type Modifier = 'ctrl' | 'shift' | 'alt' | 'meta';
/** How the agent cursor travels: instant = teleport, others animate (slow → fast). */
export type CursorSpeed = 'deliberate' | 'balanced' | 'fast' | 'instant';

export type InputAction =
  | { type: 'move'; to: Point }
  | { type: 'click'; at?: Point; button?: MouseButton; count?: 1 | 2 | 3; modifiers?: Modifier[] }
  | { type: 'drag'; from: Point; to: Point; button?: MouseButton }
  /** dx/dy in wheel notches; positive dy scrolls down, positive dx scrolls right. */
  | { type: 'scroll'; at?: Point; dx: number; dy: number }
  | { type: 'type'; text: string }
  /** Key combo such as "Enter", "ctrl+c", "ctrl+shift+t", "alt+Tab", "meta". "cmdOrCtrl" maps per OS. */
  | { type: 'key'; combo: string };

export interface UserActivity {
  kind: 'mouse' | 'keyboard';
  at: number;
}

export interface InputApi {
  perform(action: InputAction, opts?: { speed?: CursorSpeed }): Promise<void>;
  cursorPosition(): Promise<Point>;
  /**
   * Human input detected while the agent is (or was just) acting: the physical mouse moved away
   * from where the agent left it, or a key was pressed that the agent did not send.
   */
  onUserActivity(cb: (e: UserActivity) => void): Unsubscribe;
}

// ───────────────────────────── Apps & windows ─────────────────────────────

export interface InstalledApp { name: string; id: string; exec?: string }

export interface AppsApi {
  windows(): Promise<WindowInfo[]>;
  activeWindow(): Promise<WindowInfo | null>;
  focus(windowId: string): Promise<void>;
  /** Launch by human name ("Firefox", "Text Editor"), desktop id or path. Resolves once spawned. */
  launch(nameOrPath: string, args?: string[]): Promise<void>;
  installed(): Promise<InstalledApp[]>;
}

// ───────────────────────────── Accessibility ─────────────────────────────

export interface A11yNode {
  /** Stable within one snapshot only. */
  id: string;
  parentId?: string;
  /** Normalised lower-case role: button, link, textbox, checkbox, menuitem, tab, combobox, listitem, … */
  role: string;
  name: string;
  value?: string;
  description?: string;
  bounds: Rect;
  /** e.g. focused, enabled, disabled, checked, selected, expanded, editable, offscreen */
  states: string[];
}

export interface A11ySnapshot {
  takenAt: number;
  window?: WindowInfo;
  nodes: A11yNode[];
  /** True when the tree was cut at maxNodes. */
  truncated: boolean;
  /**
   * Coordinate space of every `bounds` (absent = 'screen'). 'window' = relative to the
   * top-left of the node's top-level window (native Wayland clients cannot know their
   * screen position); add the window's screen origin to get screen pixels.
   */
  coords?: 'screen' | 'window';
}

export interface A11yOptions {
  scope: 'active-window' | 'screen';
  maxNodes: number;
  /** Keep only actionable / text-bearing nodes that are on screen. */
  interactiveOnly: boolean;
  /**
   * Additive, optional: the window the agent is working in. When the active window is unknown or
   * is one of OpenDive's own windows, this one is read instead (if it still shows) and the
   * snapshot's `window.focused` is false.
   */
  target?: A11yTargetWindow;
}

/** The agent's target window: matched by `id` (an earlier snapshot's), else `pid` + `title`, else the largest window of `pid`. */
export interface A11yTargetWindow {
  id?: string;
  pid?: number;
  title: string;
}

/** Additive, optional (lot "agent loop"): options of `A11yApi.pageText`. */
export interface PageTextOptions {
  /** Cut the text at this many characters (native default 60 000). */
  maxChars?: number;
  timeBudgetMs?: number;
  /** Same rule as `A11yOptions.target`. */
  target?: A11yTargetWindow;
}

/**
 * Additive, optional (lot "agent loop"): the document shown in the active window (web page, …) in
 * reading order; links, buttons and fields appear inline as `[#N role "label" → url]` and can be
 * activated with `A11yApi.activateItem(N)`.
 */
export interface PageText {
  app: string;
  title: string;
  url?: string;
  text: string;
  /** Number of `[#N]` items. */
  items: number;
  truncated: boolean;
  /** Accessible objects read. */
  nodes: number;
  /** False when the window has no document node (then the text of the whole window). */
  document: boolean;
  /** False when the window read is the target window (`PageTextOptions.target`), not the active one. */
  focused?: boolean;
}

export interface A11yApi {
  available(): Promise<boolean>;
  snapshot(opts: A11yOptions): Promise<A11ySnapshot>;
  /** Additive, optional: text of the active window's document (Linux AT-SPI; absent elsewhere). */
  pageText?(opts: PageTextOptions): Promise<PageText>;
  /** Additive, optional: activate item `#n` of the latest `pageText` (follow a link, press a button, focus a field). */
  activateItem?(n: number): Promise<string>;
}

// ───────────────────────────── Overlay ─────────────────────────────

export type Annotation =
  | { id: string; kind: 'circle'; center: Point; radius: number; label?: string }
  | { id: string; kind: 'box'; rect: Rect; label?: string }
  | { id: string; kind: 'arrow'; from: Point; to: Point; label?: string }
  | { id: string; kind: 'text'; at: Point; text: string }
  | { id: string; kind: 'highlight'; rect: Rect };

export interface OverlayApi {
  /** Show / move the agent's ghost cursor. `null` hides it. */
  setCursor(p: Point | null, opts?: { clicking?: boolean; durationMs?: number }): Promise<void>;
  annotate(items: Annotation[]): Promise<void>;
  /** No ids = clear everything. */
  clear(ids?: string[]): Promise<void>;
}

// ───────────────────────────── Audio (native side) ─────────────────────────────

/** Mono 16-bit little-endian PCM, base64 encoded. */
export interface PcmChunk { sampleRate: number; dataBase64: string }

export interface AudioDevice { id: string; name: string; default: boolean }

/** Result of `AudioApi.probeInput` (crates/od-audio `InputProbe`). */
export interface InputProbe {
  /** "<device> @ <rate> Hz". */
  device: string;
  /** 0 = no frame arrived. */
  sampleRate: number;
  durationMs: number;
  blocks: number;
  samples: number;
  /** Longest wait between two blocks of frames. */
  maxGapMs: number;
  /** RMS after DC removal (what the meter shows), dBFS. */
  rmsDbfs: number;
  rawRmsDbfs: number;
  peakDbfs: number;
  dcOffset: number;
  levelMean: number;
  levelMax: number;
  levels: number;
}

export interface SpeechSegment {
  /** Complete utterance cut by the VAD. */
  audio: PcmChunk;
  durationMs: number;
  /** Voice-isolation statistics (native side, isolation on). */
  stats?: SegmentStats;
}

/** Voice isolation strictness (Settings → Voice → "Voice isolation"). */
export type VoiceIsolation = 'off' | 'light' | 'standard' | 'strict' | 'max';

/** Utterance statistics of the native voice isolation (RNNoise + near-voice gate). */
export interface SegmentStats {
  isolation: VoiceIsolation;
  /** 30 ms windows taken for near speech, ms. */
  voicedMs: number;
  /** Mean level of those windows, dBFS. */
  voiceDbfs: number;
  /** Background level at the end of the utterance, dBFS. */
  noiseDbfs: number;
  /** Denoised voice over the denoised background, dB. */
  snrDb: number;
  /** Mean RNNoise voice probability of the voiced windows. */
  voiceProb: number;
  /** The audio is the denoised stream (else only conditioned). */
  denoised: boolean;
  /** Brightness of the voiced windows (first-difference energy over energy), dB; a far voice is darker. Additive (0.3.1). */
  brightnessDb?: number | null;
  /** Clear-voice windows the native took for a far voice (not in `voicedMs`), ms. Additive (0.3.1). */
  farMs?: number | null;
  /** Gap depth between syllables (85th − 15th percentile of the window levels), plain / denoised, dB; reverberation fills the gaps of a far voice. Additive (0.3.1). */
  dipDb?: number | null;
  cleanDipDb?: number | null;
}

/** Live meter (~10 Hz): what the voice isolation takes for the user's voice right now. */
export interface VoiceActivity {
  /** 0..1 meter level. */
  level: number;
  /** Highest RNNoise voice probability of the period (0..1). */
  voice: number;
  /** Counted as near voice. */
  speech: boolean;
  levelDbfs: number;
  noiseDbfs: number;
  isolation: VoiceIsolation;
}

export interface LocalModelStatus {
  id: string;
  kind: 'stt' | 'tts' | 'vad' | 'kws';
  label: string;
  sizeMb: number;
  installed: boolean;
  /** 0..1 while downloading. */
  progress?: number;
}

export interface AudioApi {
  inputDevices(): Promise<AudioDevice[]>;
  outputDevices(): Promise<AudioDevice[]>;
  /** Starts the mic. With `vad: true` the native side emits onSpeechStart/onSpeechEnd; raw frames are only emitted if `raw: true`. */
  startCapture(opts: {
    deviceId?: string;
    vad: boolean;
    raw?: boolean;
    sampleRate?: number;
    /** Silence that ends an utterance (VoiceSettings.endOfSpeechMs). Absent = keep the native default/current value. */
    endOfSpeechMs?: number;
    /** Voice isolation (VoiceSettings.isolation). Absent = keep the current native value (default off). */
    isolation?: VoiceIsolation;
    /** Speech segments carry the denoised audio instead of the conditioned one. */
    sendDenoised?: boolean;
  }): Promise<void>;
  /** Live change of the voice isolation (running capture and microphone test). Optional. */
  setIsolation?(level: VoiceIsolation): Promise<void>;
  /** Voice / noise classification ~10 Hz while capturing with the isolation on. Optional. */
  onActivity?(cb: (a: VoiceActivity) => void): Unsubscribe;
  stopCapture(): Promise<void>;
  onSpeechStart(cb: () => void): Unsubscribe;
  onSpeechEnd(cb: (seg: SpeechSegment) => void): Unsubscribe;
  onRawAudio(cb: (chunk: PcmChunk) => void): Unsubscribe;
  /** Input level 0..1 for the UI meter, ~10 Hz while capturing. */
  onLevel(cb: (level: number) => void): Unsubscribe;
  /** Queue PCM for playback. Resolves when queued, not when played. */
  play(chunk: PcmChunk): Promise<void>;
  /** Stop and drop everything queued (barge-in). */
  stopPlayback(): Promise<void>;
  onPlaybackIdle(cb: () => void): Unsubscribe;
  /** Runtime device problem while capturing/playing (stream error, device lost). Optional. */
  onError?(cb: (message: string) => void): Unsubscribe;
  /**
   * "Test microphone": opens the device on its own stream for `ms` (does not disturb a running
   * capture), records nothing, calls `onLevel` (0..1) ~10×/s and resolves with statistics.
   * Optional (absent in the browser build).
   */
  probeInput?(opts: { deviceId?: string; ms?: number }, onLevel?: (level: number) => void, onActivity?: (a: VoiceActivity) => void): Promise<InputProbe>;
  /** Local engines (offline). Reject with a clear message when the model is not installed. */
  localTranscribe(audio: PcmChunk, opts?: { language?: string; model?: string }): Promise<{ text: string; language?: string }>;
  /** `language` (ISO 639-1, e.g. "fr") selects the pronunciation; absent = guessed from the text. */
  localSynthesize(text: string, opts?: { voice?: string; speed?: number; model?: string; language?: string }): Promise<PcmChunk>;
  localModels(): Promise<LocalModelStatus[]>;
  downloadLocalModel(id: string): Promise<void>;
  onLocalModelProgress(cb: (s: LocalModelStatus) => void): Unsubscribe;
}

// ───────────────────────────── Storage, secrets, misc ─────────────────────────────

export interface SecretsApi {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  /** Where secrets end up: OS keychain, or a plain-text local file (0600, not encrypted) when no keychain exists. */
  backend(): Promise<'keychain' | 'file'>;
}

export interface SkillFileEntry {
  /** Folder name = skill id. */
  id: string;
  /** Absolute path of the skill folder. */
  path: string;
  /** Raw content of SKILL.md. */
  skillMd: string;
  /** Other files in the folder, relative paths. */
  resources: string[];
  source: 'user' | 'builtin';
}

export interface SkillsFsApi {
  list(): Promise<SkillFileEntry[]>;
  write(id: string, skillMd: string): Promise<SkillFileEntry>;
  delete(id: string): Promise<void>;
  readResource(id: string, relPath: string): Promise<string>;
  /** Import from a local folder, a .zip, or an https URL (zip or git repo). Returns the imported ids. */
  import(source: string): Promise<string[]>;
  userDir(): Promise<string>;
}

export interface AuditEntry {
  id?: number;
  at: number;
  sessionId: string;
  /** e.g. tool-call, confirmation, takeover, blocked, error, user-message, assistant-message */
  kind: string;
  summary: string;
  detail?: unknown;
  model?: string;
}

export interface SessionRecord {
  id: string;
  startedAt: number;
  endedAt?: number;
  title: string;
  mode: string;
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
}

export interface HistoryApi {
  appendAudit(e: AuditEntry): Promise<void>;
  audit(q: { sessionId?: string; limit?: number; before?: number }): Promise<AuditEntry[]>;
  upsertSession(s: SessionRecord): Promise<void>;
  sessions(q: { limit?: number }): Promise<SessionRecord[]>;
  clear(): Promise<void>;
}

export type PermissionKind = 'screen-capture' | 'input-control' | 'accessibility' | 'microphone';
export interface PermissionStatus {
  kind: PermissionKind;
  state: 'granted' | 'denied' | 'unknown' | 'not-needed';
  /** Human hint on how to grant it on this OS. */
  hint?: string;
}

export interface SystemApi {
  os(): Promise<{ platform: 'linux' | 'macos' | 'windows'; version: string; sessionType?: 'x11' | 'wayland' }>;
  permissions(): Promise<PermissionStatus[]>;
  requestPermission(kind: PermissionKind): Promise<PermissionStatus>;
  openPermissionSettings(kind: PermissionKind): Promise<void>;
  readClipboard(): Promise<string>;
  writeClipboard(text: string): Promise<void>;
  /** (Re)register global shortcuts. Returns the ids that could not be registered. */
  setShortcuts(map: Record<string, string>): Promise<{ failed: string[] }>;
  onShortcut(cb: (id: string, phase: 'pressed' | 'released') => void): Unsubscribe;
  notify(title: string, body: string): Promise<void>;
  /**
   * Additive, optional (lot "agent loop"): write one line to the app's log file (`scope` is a short
   * word, e.g. "agent"). Never pass typed text or screen content.
   */
  log?(level: 'debug' | 'info' | 'warn' | 'error', scope: string, message: string): void;
}

/** CORS-free fetch (Rust side). Must support streaming response bodies. */
export type FetchLike = typeof fetch;

export interface Platform {
  screen: ScreenApi;
  input: InputApi;
  apps: AppsApi;
  a11y: A11yApi;
  overlay: OverlayApi;
  audio: AudioApi;
  secrets: SecretsApi;
  skillsFs: SkillsFsApi;
  history: HistoryApi;
  system: SystemApi;
  fetch: FetchLike;
}
