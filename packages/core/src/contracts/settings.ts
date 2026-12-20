/**
 * User settings (persisted as JSON, exportable). Secrets are NOT stored here: a provider only
 * references a secret name resolved through `Platform.secrets`.
 * The zod schema, defaults and migrations live in ../settings (must stay in sync with these types).
 */
import type { CaptureTarget, CursorSpeed, ImageFormat } from './platform';

export type ProviderKind =
  | 'openai' | 'anthropic' | 'google' | 'deepseek' | 'openrouter' | 'ollama' | 'lmstudio'
  | 'mistral' | 'xai' | 'groq' | 'together' | 'fireworks' | 'cerebras' | 'perplexity'
  | 'azure-openai' | 'bedrock' | 'vertex'
  | 'elevenlabs' | 'deepgram' | 'cartesia'
  /** Any OpenAI-compatible endpoint (base URL + optional key). */
  | 'openai-compatible'
  /** Offline engines running inside the app (whisper / kokoro …). */
  | 'local';

export interface ProviderConfig {
  /** Unique id chosen by the app/user, e.g. "openai", "my-vllm". */
  id: string;
  kind: ProviderKind;
  label: string;
  enabled: boolean;
  baseUrl?: string;
  /** Name of the secret holding the API key (see Platform.secrets). Absent = no key needed. */
  apiKeyRef?: string;
  headers?: Record<string, string>;
  /** Provider-specific extras (azure resource/deployment/apiVersion, region, …). */
  extra?: Record<string, string>;
}

export type ReasoningEffort = 'none' | 'low' | 'medium' | 'high';

/** Which model plays a role. */
export interface ModelBinding {
  providerId: string;
  model: string;
  temperature?: number;
  reasoningEffort?: ReasoningEffort;
  maxOutputTokens?: number;
}

export interface SttBinding { providerId: string; model: string; language?: string }
export interface TtsBinding { providerId: string; model: string; voice?: string; speed?: number }

export interface RoleSettings {
  /** Understands the request, plans, decides actions. Needs tool calling. */
  orchestrator: ModelBinding | null;
  /** Reads screenshots / locates elements. `null` = use the orchestrator (it must accept images). */
  vision: ModelBinding | null;
  /** Cheap & fast model for micro-decisions and summaries. `null` = use the orchestrator. */
  fast: ModelBinding | null;
  /** Speech-to-speech realtime model (engine A). `null` = pipeline only. */
  realtime: ModelBinding | null;
  stt: SttBinding | null;
  tts: TtsBinding | null;
  /** Tried in order when the primary model of a role errors out (V1). */
  fallbacks?: Partial<Record<'orchestrator' | 'vision' | 'fast', ModelBinding[]>>;
}

export type CaptureStrategy = 'adaptive' | 'fixed' | 'on-demand';

export interface CaptureSettings {
  /** `capture` (default, optimised screenshots) or `video` (continuous stream, costs more, opt-in). */
  mode: 'capture' | 'video';
  strategy: CaptureStrategy;
  /** Adaptive: never capture more often than this. */
  minIntervalMs: number;
  /** Adaptive: refresh at least this often while a task runs. 0 = never force. */
  maxIntervalMs: number;
  /** Fixed strategy period. */
  fixedIntervalMs: number;
  /** Share of changed pixels (0..1) above which the screen counts as changed. */
  changeThreshold: number;
  target: CaptureTarget;
  maxWidth: number;
  format: ImageFormat;
  quality: number;
  video: {
    fps: number;
    /** Back to capture mode after this many idle seconds. 0 = never. */
    autoOffIdleSec: number;
    /** The user has seen and accepted the "video costs more" warning. */
    costWarningAcknowledged: boolean;
  };
}

export interface PerceptionSettings {
  accessibilityTree: boolean;
  setOfMarks: boolean;
  /** Max a11y nodes sent to the model per step. */
  maxNodes: number;
}

export type VoiceTrigger = 'push-to-talk' | 'hands-free' | 'wake-word';

export interface VoiceSettings {
  enabled: boolean;
  /** `pipeline` = VAD→STT→LLM→TTS (any LLM); `realtime` = native speech-to-speech when a realtime model is bound. */
  engine: 'pipeline' | 'realtime';
  trigger: VoiceTrigger;
  /** User-editable activation phrase for the wake-word trigger. */
  wakePhrase: string;
  /**
   * Spoken language: "system" (default since 0.4.2: the desktop's language when speech recognition
   * supports it, independently of the interface language), "ui" (same as the interface), "auto"
   * (the recogniser detects it) or a BCP-47 / ISO 639-1 code ("fr", "en-US").
   */
  language: string;
  /**
   * True once the user picked `language` in Settings → Voice. A saved "auto" or "ui" without it is
   * an old default (never chosen) and is migrated to "system" when the settings are read.
   */
  languageSet?: boolean;
  speakResponses: boolean;
  /** Also speak answers to questions typed as text (default false: text in → text out). */
  alwaysSpeak?: boolean;
  /**
   * Speaking during the spoken answer interrupts it (the microphone stays open while the answer
   * plays). Headset only: there is no echo cancellation. Off = half-duplex (the microphone is
   * closed while the answer plays).
   */
  bargeIn: boolean;
  /** True once the user chose `bargeIn`; a saved `true` without it (old default) is migrated to false. */
  bargeInSet?: boolean;
  inputDeviceId?: string;
  outputDeviceId?: string;
  /** Silence that ends an utterance. */
  endOfSpeechMs: number;
  /**
   * Voice isolation ("Isolation de la voix"): neural noise suppression and near-voice gating
   * before anything is detected, from `light` (permissive) to `max` (only a clear, close voice).
   * Absent = `standard`. `off` = the former plain detector.
   */
  isolation?: 'off' | 'light' | 'standard' | 'strict' | 'max';
  /**
   * What speech does while a task runs (conversation mode). `steer` (default since 0.3.1): a
   * sentence from the user's near voice is given to the running task as a new instruction, like a
   * typed message; stop / pause / resume / yes / no still act as commands. `commands`: only those
   * commands act, anything else is ignored (the 0.3.0 default).
   */
  duringTask?: 'commands' | 'steer';
  /** True once the user chose `duringTask`; a saved `commands` without it (0.3.0 default) becomes `steer`. */
  duringTaskSet?: boolean;
  /**
   * Conversation mode: the answers are spoken (default true). Off: the agent answers in text only
   * while the user keeps talking. Toggled by the speaker button of the voice strip.
   */
  replyAloud?: boolean;
  /** Conversation mode: the microphone is muted (the voice strip's mic button); the mode and any task go on. */
  micMuted?: boolean;
  /** Conversation mode: mute the microphone by itself while the agent works, unmute when it is done or asks. */
  muteWhileWorking?: boolean;
}

export type ConfirmLevel = 'always' | 'sensitive' | 'never';
export type SensitiveKind =
  | 'send-message' | 'delete' | 'payment' | 'credentials' | 'install' | 'shell' | 'publish' | 'system-settings';

/**
 * How freely the agent acts (additive, 0.6.0):
 * - `supervised`: it asks before every action that changes something (click, typing, keys, opening
 *   an app or a page); looking and reading never ask.
 * - `semi` (default): it acts alone and asks only before a sensitive action, decided by OpenDive's
 *   rules (safety/sensitivity.ts, safety/shell.ts), not only by what the model declares.
 * - `full`: it never asks for permission. Limits, Stop, takeover, the audit log and the handling of
 *   screen content as data stay; see `FullAutopilotSettings` for the remaining guards.
 */
export type AutonomyLevel = 'supervised' | 'semi' | 'full';

/** How long full autopilot stays on once turned on. */
export type AutopilotScope = 'task' | 'conversation' | 'until-off';

export interface FullAutopilotSettings {
  /** The warning was read and accepted (shown the first time it is turned on). */
  acknowledged: boolean;
  /** The scope chosen the last time it was turned on (default `task`). */
  scope: AutopilotScope;
  /** Back to semi-autopilot after this many minutes. 0 = no time limit. */
  autoReturnMinutes: number;
  /** Apps of the block list stay blocked in full autopilot (default true: password managers stay out of reach). */
  keepBlockList: boolean;
  /**
   * `decide` (default): the agent picks a reasonable default by itself and only asks (`ask_user`)
   * when it truly cannot go on. `ask`: it asks its clarifying questions as in the other levels.
   */
  questions: 'decide' | 'ask';
  /** When it was turned on (epoch ms): the time limit counts from here. */
  since?: number;
  /** Scope `conversation`: the conversation (history session id) it was turned on in. */
  conversationId?: string;
}

export interface SafetySettings {
  /**
   * Legacy (≤ 0.5.0), kept in step with `autonomy` so an older version reading the file behaves the
   * same: supervised ↔ `always`, semi ↔ `sensitive`, full ↔ `never`.
   */
  confirm: ConfirmLevel;
  /** Additive (0.6.0). Absent in older files: derived from `confirm` when read (`sensitive` → semi). */
  autonomy?: AutonomyLevel;
  /** Additive (0.6.0): options of full autopilot. Absent = the defaults (`defaultFullAutopilot`). */
  fullAutopilot?: FullAutopilotSettings;
  /**
   * Additive (0.6.0): kinds the user allowed for good from a confirmation card ("Always allow this
   * kind"): sensitive kinds (`shell`, `delete`…) or plain actions in supervised mode (`action:click`,
   * `action:type`, `action:key`, `action:open`, `action:clipboard`). Payment and credentials are never kept.
   * Reviewed and revoked in Settings → Safety.
   */
  alwaysAllow?: string[];
  /** Additive (0.6.0): a skill's `autonomy:` may raise the level above the user's (default false: it can only lower it). */
  skillsMayRaise?: boolean;
  /** Kinds that ask in semi-autopilot (supervised asks for every kind; full for none). */
  sensitiveKinds: SensitiveKind[];
  /** `blocklist`: everything allowed except blockedApps. `allowlist`: only allowedApps. */
  appPolicy: 'blocklist' | 'allowlist';
  allowedApps: string[];
  blockedApps: string[];
  pauseOnUserInput: boolean;
  /**
   * Additive, optional (default true): after pausing because the user took the mouse / keyboard,
   * resume by itself once they have been idle for a few seconds (countdown in the pause card).
   * false = stay paused until Resume is clicked.
   */
  takeoverAutoResume?: boolean;
  maxStepsPerTask: number;
  /** Shell tool is opt-in. */
  allowShell: boolean;
}

export type AgentMode = 'act' | 'guide' | 'ask';

export interface ShortcutSettings {
  /** Tauri accelerator strings, e.g. "Ctrl+Space". Empty string = unbound. */
  togglePanel: string;
  pushToTalk: string;
  stop: string;
  toggleVoiceText: string;
  cycleMode: string;
  openSettings: string;
  /** Double-press Escape (while a task runs) also stops. */
  doubleEscapeStops: boolean;
}

export interface Settings {
  version: 1;
  general: {
    /**
     * Interface language: a code of the language registry (`i18n/languages.json`: "en", "fr",
     * "pt-BR"…) or `system`. English by default (since 0.4.2); `system` follows the desktop locale
     * (English when the registry has no complete translation for it) and is only ever an explicit choice.
     */
    language: string;
    /**
     * True once the user picked `language` (Settings → General, first-run wizard). A saved `system`
     * without it is the pre-0.4.2 default (never chosen) and is migrated to `en` when read.
     */
    languageSet?: boolean;
    theme: 'system' | 'light' | 'dark';
    launchAtLogin: boolean;
    /** The floating panel's behaviour as a window. Applied by the desktop shell at startup and live. */
    window: {
      /** Keep the panel above other windows (and on every workspace). Off: a plain window that can be covered. Default true. */
      alwaysOnTop: boolean;
      /** Show the panel in the dock / taskbar / Alt-Tab (so it can be minimised and restored from there). Default true. */
      showInTaskbar: boolean;
    };
    defaultMode: AgentMode;
    /** Always false: OpenDive ships no telemetry. Kept so the UI can state it. */
    telemetry: false;
  };
  providers: ProviderConfig[];
  roles: RoleSettings;
  capture: CaptureSettings;
  perception: PerceptionSettings;
  voice: VoiceSettings;
  speed: {
    /** `fast` prefers the `fast` role model and lower reasoning effort. */
    model: 'default' | 'fast';
    cursor: CursorSpeed;
  };
  safety: SafetySettings;
  shortcuts: ShortcutSettings;
  /** Standing custom instructions injected in every session. */
  instructions: string;
  skills: {
    disabled: string[];
    /** skill id → accelerator */
    hotkeys: Record<string, string>;
  };
  budget: {
    /** 0 = no cap. */
    dailyUsd: number;
    sessionUsd: number;
  };
  onboardingDone: boolean;
  /**
   * The app version that last started on this profile and was acknowledged (`''` = never recorded).
   * A different, newer running version shows the "updated to X" notice once in the panel.
   */
  lastSeenVersion: string;
}
