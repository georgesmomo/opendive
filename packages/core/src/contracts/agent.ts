/**
 * Public surface of an agent session, consumed by the UI (panel, overlay) and by the voice layer.
 */
import type { AgentMode, AutonomyLevel, ModelBinding } from './settings';
import type { Unsubscribe } from './platform';

export type AgentStatus =
  | 'idle' | 'listening' | 'transcribing' | 'thinking' | 'acting' | 'speaking'
  | 'awaiting-confirmation' | 'awaiting-user' | 'paused' | 'error';

/** Names of the on-screen elements a tool call refers to (click/type/scroll/move: `target`; drag: `from`, `to`). */
export interface ToolTargetLabels {
  target?: string;
  from?: string;
  to?: string;
}

export interface ToolCallInfo {
  id: string;
  /** Tool name, e.g. click, type_text, press_key, scroll, open_app, screenshot, annotate, ask_user, done. */
  name: string;
  input: unknown;
  /**
   * One-line human description in English ("Click “Send” button"). Kept for logs, audit and as the fallback
   * of the UI, which builds its own translated sentence from `name`, `input` and `targetLabels`.
   */
  summary: string;
  /**
   * Screen names of the elements the call points at, resolved by the core from the current element list
   * (the raw `input` only carries element numbers). Present, possibly empty, on calls built by the agent
   * loop; absent on events recorded before this field existed.
   */
  targetLabels?: ToolTargetLabels;
  sensitive?: { kind: string; reason: string };
  /**
   * Additive (0.6.0): the command line this call runs (Enter in a terminal) or types and will run
   * (supervised: one card covers typing and running it). Present only in a shell context.
   */
  commandLine?: string;
  /** Additive (0.6.0): the app the action lands in, when known. */
  app?: string;
}

/** How far an approval goes (additive, 0.6.0): this action, the rest of the task, or for good. */
export type ConfirmScope = 'once' | 'task' | 'always';

export interface UsageInfo {
  role: 'orchestrator' | 'vision' | 'fast' | 'realtime' | 'stt' | 'tts';
  providerId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Images sent in this call. */
  images?: number;
  costUsd?: number;
}

export type AgentEvent =
  | { type: 'status'; status: AgentStatus; detail?: string }
  | { type: 'user-message'; id: string; text: string; via: 'voice' | 'text' }
  /** Live partial transcript of what the user is saying. */
  | { type: 'user-partial'; text: string }
  | { type: 'assistant-delta'; id: string; delta: string }
  | { type: 'assistant-message'; id: string; text: string }
  | { type: 'tool-call'; call: ToolCallInfo }
  | { type: 'tool-result'; id: string; ok: boolean; summary: string }
  | { type: 'frame'; frameId: string; reason: 'changed' | 'after-action' | 'requested' | 'interval' | 'initial'; width: number; height: number; bytes: number }
  | {
      type: 'confirmation-request'; id: string; call: ToolCallInfo; expiresAt?: number;
      /**
       * Additive (0.6.0): the permission key "Allow for this task" / "Always allow this kind" grant
       * (`shell`, `delete`, `action:click`…), whether "Always allow" is offered (never for payment or
       * credentials), and the autonomy level that asked.
       */
      key?: string; canAlwaysAllow?: boolean; autonomy?: AutonomyLevel;
    }
  | { type: 'confirmation-resolved'; id: string; approved: boolean; scope?: ConfirmScope }
  /**
   * Additive (0.6.0): the autonomy level in force for the task that starts (`reason: 'task-start'`,
   * recorded in the audit log), or full autopilot going back to semi-autopilot by itself: the host
   * applies it to the settings (`reason` = why).
   */
  | { type: 'autonomy'; level: AutonomyLevel; user: AutonomyLevel; source: 'user' | 'skill'; reason: 'task-start' | 'task-ended' | 'conversation-ended' | 'time' }
  /** The agent asks the human something (missing parameter, ambiguity). */
  | { type: 'question'; id: string; text: string; choices?: string[] }
  | { type: 'takeover'; by: 'mouse' | 'keyboard' }
  /**
   * Additive (lot "agent loop"): the takeover pause will end by itself at `resumeAt` (epoch ms) if
   * the user stays idle; re-sent each time their activity pushes it back. `null`: no automatic
   * resume any more (the user chose to stay paused, or the setting is off).
   */
  | { type: 'takeover-countdown'; resumeAt: number | null }
  | { type: 'blocked'; reason: string }
  | { type: 'skill-activated'; skillId: string; name: string }
  | { type: 'usage'; usage: UsageInfo }
  /**
   * `message` is plain English and always present. `code` (e.g. `llm.invalid-key`, `role.incompatible`)
   * and `params` let the UI show a translated text instead; both are optional and additive.
   */
  | { type: 'error'; message: string; recoverable: boolean; code?: string; params?: Record<string, string> }
  | {
      type: 'done'; summary: string; steps: number; durationMs: number;
      /**
       * Additive, optional (lot "agent loop"): the task was ended by OpenDive, not by the model:
       * `stalled` = no progress for many steps (the summary is the model's final report).
       */
      reason?: 'stalled';
      /** Additive (0.6.0): the autonomy level the task ran at. */
      autonomy?: AutonomyLevel;
    };

export interface SendOptions {
  via?: 'voice' | 'text';
  /** Force a skill by id (hotkey / "/name"). */
  skillId?: string;
  skillParams?: Record<string, string>;
}

export interface AgentSession {
  readonly id: string;
  readonly status: AgentStatus;
  mode: AgentMode;
  /** Start a task or, if one is running, steer it (the new instruction is injected at the next step). */
  send(text: string, opts?: SendOptions): Promise<void>;
  /** Hard stop of the current task (Esc Esc, stop button). Resolves when the loop has actually stopped. */
  stop(reason?: string): Promise<void>;
  pause(): void;
  resume(): void;
  /** Additive, optional: keep a takeover pause until Resume is clicked (cancels the automatic resume). */
  stayPaused?(): void;
  /** `scope` (additive, 0.6.0, default `once`): also allow this kind for the rest of the task, or for good (the host saves `always` in the settings). */
  confirm(id: string, approved: boolean, scope?: ConfirmScope): void;
  /** `via` (additive, 0.3.1): how the answer was given; the `user-message` it produces carries it. */
  answer(id: string, text: string, opts?: { via?: 'voice' | 'text' }): void;
  on(cb: (e: AgentEvent) => void): Unsubscribe;
  /** Full event log of the session so far (for the transcript view). */
  history(): AgentEvent[];
  /**
   * Close the current conversation (a running task is stopped first) and start a new one: the event
   * log and the model context are emptied, the next `send()` opens a new history session. Optional
   * so minimal hosts and test doubles need not implement it.
   */
  newConversation?(): Promise<void>;
  /**
   * The user just pressed the mouse on the panel while a task runs (to stop, pause, type…): the
   * agent holds its next input action for a moment so its click in the target app does not pull
   * the keyboard away from the panel (a double Escape then went to the target app). Optional.
   */
  userAtPanel?(): void;
  dispose(): Promise<void>;
}

/** Per-task overrides, typically coming from a skill. */
export interface TaskOverrides {
  models?: { orchestrator?: ModelBinding; vision?: ModelBinding; fast?: ModelBinding };
  allowedApps?: string[];
  autonomy?: 'guide' | 'confirm-each' | 'confirm-sensitive' | 'autonomous';
  extraInstructions?: string;
}
