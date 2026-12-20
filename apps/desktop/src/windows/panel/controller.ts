/**
 * Panel controller: the framework-free brain of the panel window. It owns
 *   - the transcript (folded from `AgentEvent`s with app/transcript.ts),
 *   - everything that must happen around a task (focus hand-back, takeover watcher, overlay
 *     "acting" edge, tray state),
 *   - global shortcuts / tray actions / settings + skills reloads,
 *   - voice state (push-to-talk, hands-free).
 * React only renders `controller.store` and calls its methods. Built on an `AppRuntime`, so it works
 * the same with the real session and with the demo session.
 */
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  autonomyPatch, autopilotReturnDue, canAlwaysAllow, LANGUAGES, resolveVoiceLanguage,
  type AgentEvent, type AgentMode, type AgentStatus, type AutonomyLevel, type AutopilotScope, type ConfirmScope, type IgnoredReason, type Skill, type Unsubscribe, type VoiceErrorCode, type VoiceEvent, type VoiceState,
} from '@opendive/core';
import { buildStepSentence } from '@/app/step-sentence';
import i18n from '@/i18n';
import {
  initialTranscript, isRunning, lastUserText, markConfirmationResolved, markQuestionAnswered, reduceEvent, type TranscriptItem, type TranscriptState,
} from '@/app/transcript';
import type { AppRuntime } from '@/app/runtime';
import type { AppShell } from '@/app/shell';
import type { Bus, SettingsPageId } from '@/app/bus';
import type { SettingsStore } from '@/settings/store';
import { hasConfiguredModel } from '@/app/model-status';
import { chatModelIssue, fixChatModelIssues, localizeAgentError, type ModelIssueView } from '@/app/model-issues';

export const MODES: readonly AgentMode[] = ['act', 'guide', 'ask'];

/**
 * What the voice UI shows, derived from the controller's state:
 * idle → listening (mic open, live `level`) → transcribing → thinking → speaking → idle; `error`
 * after a failure until the next voice action (or ~10 s).
 */
export type VoicePhase = 'off' | 'idle' | 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'error';

export function voicePhase(state: VoiceState): Exclude<VoicePhase, 'error'> {
  switch (state) {
    case 'armed':
    case 'listening':
      return 'listening';
    case 'waiting-agent':
      return 'thinking';
    case 'transcribing':
    case 'speaking':
    case 'idle':
    case 'off':
      return state;
  }
}

export interface VoiceUiError {
  code?: VoiceErrorCode;
  /** Translated, user-facing text. */
  text: string;
  /** Raw (English) detail from the engine / provider. */
  detail: string;
  /** Where the user can fix it. */
  action: 'voice-settings' | 'providers' | null;
}

export interface VoiceUiState {
  /** A voice controller exists in this runtime. */
  available: boolean;
  state: VoiceState;
  phase: VoicePhase;
  level: number;
  /** The spoken conversation mode ("Switch to voice") is on: the microphone listens hands-free. */
  conversation: boolean;
  /** Conversation mode with the microphone muted by the user. */
  muted: boolean;
  /** Voice isolation: the latest meter period counted as the user's near voice (absent = no isolation data). */
  voiced?: boolean;
  /** Something heard was deliberately not acted on (shown discreetly for a few seconds). */
  ignored?: { reason: IgnoredReason; at: number };
  /** A spoken command acted on the task, or a sentence was taken as a new instruction (shown for a few seconds). */
  command?: { command: 'stop' | 'pause' | 'resume' | 'confirm' | 'deny' | 'steer' | 'mute'; at: number };
  /** The microphone is muted by "mute while the agent works" (unmuted when the task ends). */
  autoMuted?: boolean;
  /** A soft take was accepted as the user's voice below the usual level (shown for a few seconds). */
  adapted?: number;
  /** Last voice failure (cleared by the next voice action). Kept as text for older consumers. */
  error?: string;
  lastError?: VoiceUiError;
}

/** Translated text + way forward for a voice error. */
export function describeVoiceError(code: VoiceErrorCode | undefined, detail: string): VoiceUiError {
  if (!code) return { text: detail, detail, action: null };
  const key = `panel:voice.errors.${code}`;
  const text = i18n.exists(key) ? i18n.t(key, { detail }) : detail;
  const action = code === 'stt' || code === 'tts' ? (/api key|401|403|provider/i.test(detail) ? 'providers' : 'voice-settings') : code === 'agent' ? null : 'voice-settings';
  return { code, text, detail, action };
}

export interface PanelState {
  transcript: TranscriptState;
  mode: AgentMode;
  expanded: boolean;
  inputMode: 'text' | 'voice';
  voice: VoiceUiState;
  /** Increments to ask the composer to focus itself. */
  focusNonce: number;
  /** Text to put in the composer (skill hotkey); `nonce` makes repeats observable. */
  prefill: { text: string; nonce: number } | null;
  /** Short-lived message (shortcut registration failure, voice error). */
  notice: string | null;
  /** Settings page that fixes the problem the notice describes (rendered as a link). */
  noticeAction: { page: SettingsPageId; label: string } | null;
  /** Shortcut ids that the OS refused. */
  shortcutFailures: string[];
  /**
   * A chat role is bound to a model that cannot play it (e.g. a realtime model as orchestrator):
   * translated text + the model `fixModels()` will bind. `null` when the models are usable.
   */
  modelIssue: ModelIssueView | null;
  /**
   * "New conversation" was requested while a task runs: the panel asks "Stop and start" / "Cancel"
   * before anything is stopped. Cleared when the user answers or the task ends by itself.
   */
  confirmNew: boolean;
  /**
   * The autonomy chooser is open (in the panel, above the composer): `menu` lists the three levels,
   * `enable` asks before turning full autopilot on (warning, scope, time limit). `via`: who opened it.
   */
  autonomySheet: { view: 'menu' | 'enable'; via: AutonomyVia } | null;
  /** Level in force for the running / latest task (a skill may have lowered it), from the session. */
  taskAutonomy: { level: AutonomyLevel; source: 'user' | 'skill' } | null;
}

/** Where a change of autonomy level came from. */
export type AutonomyVia = 'panel' | 'voice' | 'tray' | 'cli' | 'settings';

export interface PanelStorage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}
const STORAGE_KEY = 'opendive.panel.v1';

export interface PanelControllerDeps {
  runtime: AppRuntime;
  settings: SettingsStore;
  shell: AppShell;
  bus?: Bus;
  storage?: PanelStorage | null;
}

/** A task is in flight (as opposed to the voice-only statuses listening / transcribing / speaking). */
export const isTaskStatus = (s: AgentStatus): boolean =>
  s === 'thinking' || s === 'acting' || s === 'awaiting-confirmation' || s === 'awaiting-user' || s === 'paused';

/**
 * Skill activated by the current task, if it is still running. Returns the transcript item itself
 * (stable identity, so it is safe as a zustand selector result).
 */
export function activeSkill(t: TranscriptState): Extract<TranscriptItem, { kind: 'skill' }> | null {
  if (!isRunning(t.status)) return null;
  for (let i = t.items.length - 1; i >= 0; i--) {
    const it = t.items[i]!;
    if (it.kind === 'skill') return it;
    if (it.kind === 'done') return null;
  }
  return null;
}

export interface PanelController {
  readonly store: StoreApi<PanelState>;
  readonly runtime: AppRuntime;
  /** Register shortcuts, tray, bus, settings listeners. Idempotent. Returns `dispose`. */
  start(): Promise<void>;
  /** `false` when nothing was sent (empty text, or no model configured yet: the setup opens). */
  send(text: string, via?: 'text' | 'voice'): boolean;
  stop(): Promise<void>;
  pause(): void;
  resume(): void;
  /** Keep a takeover pause until Resume (cancels the automatic resume countdown). */
  stayPaused(): void;
  /** `scope`: `task` also allows that kind for the rest of the task; `always` saves it in Settings → Safety. */
  confirm(id: string, approved: boolean, scope?: ConfirmScope): void;
  /**
   * Change the autonomy level. Supervised and semi-autopilot apply at once; full autopilot opens the
   * confirmation in the panel first (warning the first time, scope, time limit), or by voice asks for
   * a spoken "yes".
   */
  setAutonomy(level: AutonomyLevel, via?: AutonomyVia): void;
  /** The deliberate "Turn on full autopilot" of the confirmation. */
  enableFullAutopilot(opts: { scope: AutopilotScope; autoReturnMinutes: number }): void;
  openAutonomy(): void;
  closeAutonomy(): void;
  /** A spoken yes / no while a spoken "full autopilot" waits for it. True when it was that answer. */
  autonomyVoiceAnswer(yes: boolean): boolean;
  answer(id: string, text: string): void;
  retry(): void;
  setMode(m: AgentMode): void;
  cycleMode(): void;
  setExpanded(v: boolean): void;
  setInputMode(m: 'text' | 'voice'): void;
  toggleInputMode(): void;
  /** Hold-to-talk (push-to-talk trigger). */
  pttDown(): void;
  pttUp(): void;
  /** Hands-free / wake-word: toggle the always-listening state. */
  toggleListening(): Promise<void>;
  /**
   * The mic button: push-to-talk trigger → tap to talk (first click listens, the end of speech or
   * a second click stops and transcribes); hands-free → start/stop the conversation loop;
   * wake-word → start, then a click skips the wake phrase.
   */
  micClick(): Promise<void>;
  /** Conversation mode: mute / unmute the microphone (a setting; the task is never stopped). */
  setMicMuted(muted: boolean): void;
  /** Conversation mode: spoken answers on / off (a setting; off stops the answer playing). */
  setReplyAloud(on: boolean): void;
  openSettings(page?: SettingsPageId): void;
  /** Same handler as the native shortcut event (exposed for tests and the browser debug handle). */
  handleShortcut(id: string, phase: 'pressed' | 'released'): void;
  /** Called by the UI on Escape; true when this press stopped the task. */
  escape(now?: number): boolean;
  /**
   * The user clicked the composer: make sure the panel window really has the keyboard (the window
   * manager may not have focused it for that click; GNOME Wayland keeps it non-focusable while the
   * agent acts). No-op when the window already has the focus.
   */
  claimKeyboard(): void;
  /**
   * The mouse was pressed on the panel. While a task runs, the agent holds its next input action
   * for a moment, and if the panel had (or was asked for, `claim`) the keyboard, it takes it back
   * should an agent action already in flight pull it away.
   */
  pointerDownOnPanel(claim: boolean): void;
  dismissNotice(): void;
  /** Rebinds every chat role that cannot work to its recommended model (see `PanelState.modelIssue`). */
  fixModels(): void;
  /**
   * "New conversation": closes the current one (it stays in Settings → History) and starts from nothing.
   * While a task runs or is paused it only raises `confirmNew`; nothing is stopped before the user agrees.
   * Refused (with a notice) while the voice conversation mode is on.
   */
  newConversation(): Promise<void>;
  /** "Stop and start": the answer to `confirmNew`. */
  confirmNewConversation(): Promise<void>;
  /** "Cancel": the task keeps running. */
  cancelNewConversation(): void;
  dispose(): Promise<void>;
}

export function createPanelController(deps: PanelControllerDeps): PanelController {
  const { runtime, settings, shell, bus } = deps;
  const { session } = runtime;
  const getSettings = () => settings.getState().settings;
  // Phrases the panel says aloud are heard, not read: in the language the user speaks (Settings →
  // Voice) when the interface has it, so an English interface does not answer a French speaker in English.
  const spokenLng = (): string => {
    const code = resolveVoiceLanguage(getSettings())?.toLowerCase();
    // the speech code ("pt") → the interface language that has those strings ("pt-BR")
    const spoken = code ? LANGUAGES.find((l) => !l.pseudo && (l.code.toLowerCase() === code || l.speech === code.split('-')[0]) && i18n.hasResourceBundle(l.code, 'panel')) : undefined;
    return spoken?.code ?? i18n.language;
  };
  const spokenT = (key: string, opts: Record<string, unknown> = {}): string => i18n.getFixedT(spokenLng())(key, opts);

  const readExpanded = (): boolean => {
    try {
      return deps.storage?.getItem(STORAGE_KEY) === 'expanded';
    } catch {
      return false;
    }
  };
  const writeExpanded = (v: boolean) => {
    try {
      deps.storage?.setItem(STORAGE_KEY, v ? 'expanded' : 'collapsed');
    } catch {
      /* private mode */
    }
  };

  const store = createStore<PanelState>()(() => ({
    transcript: (() => {
      let t = initialTranscript(session.status);
      for (const e of session.history()) t = reduceEvent(t, localizeAgentError(e));
      return t;
    })(),
    mode: session.mode,
    expanded: readExpanded(),
    inputMode: runtime.voice?.conversation ? 'voice' : 'text',
    voice: {
      available: !!runtime.voice,
      state: runtime.voice?.state ?? 'off',
      phase: voicePhase(runtime.voice?.state ?? 'off'),
      level: 0,
      conversation: !!runtime.voice?.conversation,
      muted: !!runtime.voice?.muted,
    },
    focusNonce: 0,
    prefill: null,
    notice: null,
    noticeAction: null,
    shortcutFailures: [],
    modelIssue: chatModelIssue(getSettings()),
    confirmNew: false,
    autonomySheet: null,
    taskAutonomy: null,
  }));
  const set = store.setState;
  const get = store.getState;

  const subs: Unsubscribe[] = [];
  let started = false;
  let prevStatus: AgentStatus = session.status;
  let lastEscape = 0;
  let pttHeld = false;
  let noticeTimer: ReturnType<typeof setTimeout> | undefined;

  const notice = (text: string | null, ms = 6000, action: PanelState['noticeAction'] = null) => {
    if (noticeTimer) clearTimeout(noticeTimer);
    set({ notice: text, noticeAction: text ? action : null });
    if (text) noticeTimer = setTimeout(() => set({ notice: null, noticeAction: null }), ms);
  };
  let voiceErrorTimer: ReturnType<typeof setTimeout> | undefined;
  const clearVoiceError = () => {
    if (voiceErrorTimer) clearTimeout(voiceErrorTimer);
    voiceErrorTimer = undefined;
    if (get().voice.lastError) {
      set((s) => {
        const { error: _e, lastError: _l, ...rest } = s.voice;
        return { voice: { ...rest, phase: voicePhase(s.voice.state) } };
      });
    }
  };

  const apply = (e: AgentEvent) => set((s) => ({ transcript: reduceEvent(s.transcript, e) }));

  // ───────────── task lifecycle side effects ─────────────

  let compactWhileActing = false;
  let collapsedByAgent = false;

  const setActing = (active: boolean) => {
    const overlay = runtime.platform.overlay as { setActing?: (a: boolean, opts?: { autopilot?: boolean; label?: string }) => Promise<void> };
    // full autopilot: the screen edge and a badge say so while the agent works
    const autopilot = active && get().taskAutonomy?.level === 'full';
    void overlay.setActing?.(active, autopilot ? { autopilot, label: i18n.t('panel:autonomy.overlay') } : {})?.catch?.(() => undefined);
  };

  // `acting` enables the tray's Pause/Resume and Stop items: they must stay usable while paused
  // (the item then reads "Resume").
  const syncTray = (status: AgentStatus) =>
    void shell.tray.setState({ mode: get().mode, acting: isTaskStatus(status), paused: status === 'paused' });

  const onStatus = (status: AgentStatus) => {
    const was = isTaskStatus(prevStatus);
    const now = isTaskStatus(status);
    if (now && !was) void shell.takeover.start();
    if (!now && was) void shell.takeover.stop();
    setActing(status === 'acting' || status === 'thinking');
    // GNOME Wayland: OpenDive's windows cannot be hidden from screenshots, so keep the panel compact
    // while the agent works (less of the screen covered), then expand it again.
    if (compactWhileActing && get().mode !== 'ask') {
      const working = status === 'acting' || status === 'thinking';
      if (working && get().expanded) {
        collapsedByAgent = true;
        api.setExpanded(false);
      } else if (!working && collapsedByAgent) {
        collapsedByAgent = false;
        if (!get().expanded) api.setExpanded(true);
      }
    }
    syncTray(status);
    // The task the user was about to stop ended by itself: there is nothing left to confirm.
    if (!isTaskStatus(status) && get().confirmNew) set({ confirmNew: false });
    if (status === 'awaiting-confirmation' || status === 'awaiting-user' || status === 'paused' || status === 'error') {
      if (!get().expanded) api.setExpanded(true);
    }
    if (status === 'awaiting-confirmation' && prevStatus !== status) {
      // Y / N answer the card only when the panel has the keyboard focus and no text field has it;
      // otherwise the keystroke would be typed into the application the agent is working in.
      (document.activeElement as HTMLElement | null)?.blur?.();
      void shell.panel.focus?.();
    }
    // Conversation mode: the user may not be looking at the panel; say why the task stopped moving.
    if (status === 'paused' && prevStatus !== 'paused' && get().voice.conversation) {
      const c = get().voice.command;
      const byVoice = c?.command === 'pause' && Date.now() - c.at < 3000;
      void runtime.voice?.say(spokenT(byVoice ? 'panel:voice.conversation.pausedByVoiceSpoken' : 'panel:voice.conversation.pausedSpoken')).catch(() => undefined);
    }
    prevStatus = status;
  };

  // When the agent's latest action finished (see `pointerDownOnPanel`).
  let lastAgentActionAt = 0;
  // Bumped whenever the panel hands the keyboard back on purpose (send, Resume, an answer): the
  // "take the keyboard back" loop of `pointerDownOnPanel` must not fight that.
  let reclaimEpoch = 0;
  const handBack = () => {
    reclaimEpoch++;
    return shell.restoreFocus();
  };
  // Conversation mode: every turn is answered aloud. Answers, questions and final summaries are
  // spoken by the voice controller; what has no text of its own is said here, translated: a task
  // that ended without a word, an error, a confirmation card waiting for "oui" / "non".
  let spokeSinceUser = true;
  const sayInConversation = (text: string) => {
    if (!get().voice.conversation || getSettings().voice.replyAloud === false || !text) return;
    void runtime.voice?.say(text).catch(() => undefined);
  };
  const onEvent = (e: AgentEvent) => {
    const shown = localizeAgentError(e);
    apply(shown);
    if (e.type === 'tool-result') lastAgentActionAt = Date.now();
    if (e.type === 'status') onStatus(e.status);
    if (e.type === 'user-message' && !get().expanded) api.setExpanded(true);
    if (e.type === 'user-message') spokeSinceUser = false;
    else if (e.type === 'assistant-message' || e.type === 'question') spokeSinceUser = true;
    else if (e.type === 'done') {
      if (!spokeSinceUser) sayInConversation(spokenT('panel:voice.conversation.doneSpoken'));
      spokeSinceUser = true;
    } else if (e.type === 'error') {
      sayInConversation(spokenT('panel:voice.conversation.errorSpoken', { message: shown.type === 'error' ? shown.message : e.message }));
      spokeSinceUser = true;
    } else if (e.type === 'confirmation-request') {
      // brief, the action in words: a spoken answer is enough ("oui", "oui pour toute la tâche", "non")
      const lng = spokenLng();
      const action = buildStepSentence(i18n.getFixedT(lng, 'panel'), e.call, 'running', lng);
      sayInConversation(action ? spokenT('panel:voice.conversation.confirmSpokenAction', { action }) : spokenT('panel:voice.conversation.confirmSpoken'));
    } else if (e.type === 'autonomy') {
      if (e.reason === 'task-start') {
        set({ taskAutonomy: { level: e.level, source: e.source } });
        const st = get().transcript.status;
        setActing(st === 'acting' || st === 'thinking');
      }
      else if (getSettings().safety.autonomy === 'full') returnToSemi();
    }
  };

  // ───────────── autonomy ─────────────

  /** Full autopilot is over (its scope or its time): back to semi-autopilot, said once. */
  const returnToSemi = () => {
    const s = getSettings().safety;
    settings.getState().update({ safety: autonomyPatch(s, 'semi', { now: Date.now() }) });
    notice(i18n.t('panel:autonomy.returned'), 8000);
    sayInConversation(spokenT('panel:autonomy.returned'));
  };
  const applyLevel = (level: AutonomyLevel, opts: { scope?: AutopilotScope; autoReturnMinutes?: number; acknowledged?: boolean } = {}) => {
    const s = getSettings().safety;
    settings.getState().update({
      safety: autonomyPatch(s, level, { now: Date.now(), conversationId: session.id, ...opts }),
    });
    set({ autonomySheet: null });
    sayInConversation(spokenT(`panel:autonomy.spoken.${level}`));
  };
  /** A spoken "full autopilot" waits for a spoken yes / no (until this time). */
  let voiceAutopilotUntil = 0;
  const syncAutonomy = () => {
    void shell.tray.setState({ autonomy: getSettings().safety.autonomy ?? 'semi' });
  };

  // "Very low input" hint while a tap-to-talk turn listens: ~4 s with the meter at the bottom.
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let quietMax = 0;
  let lastActivity = 0;
  let ignoredTimer: ReturnType<typeof setTimeout> | undefined;
  const lowInputNotice = () =>
    notice(i18n.t('panel:voice.notices.low-input'), 9000, { page: 'voice' as const, label: i18n.t('panel:voice.openSettings') });
  const onVoice = (e: VoiceEvent) => {
    switch (e.type) {
      case 'notice':
        if (e.code === 'low-input') lowInputNotice();
        else if (e.code === 'quiet-voice') notice(i18n.t('panel:voice.notices.quiet-voice'), 12_000, { page: 'voice' as const, label: i18n.t('panel:voice.openSettings') });
        else if (e.code === 'adapted') {
          // discreet: the strip says it for a few seconds, nothing to do for the user
          set((s) => ({ voice: { ...s.voice, adapted: Date.now() } }));
          setTimeout(() => set((s) => (s.voice.adapted && Date.now() - s.voice.adapted >= 3900 ? { voice: { ...s.voice, adapted: undefined } } : s)), 4000);
        }
        break;
      case 'state': {
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = undefined;
        if (e.state === 'listening') {
          quietMax = 0;
          quietTimer = setTimeout(() => {
            quietTimer = undefined;
            if (get().voice.state === 'listening' && quietMax < 0.04) lowInputNotice();
          }, 4000);
        }
        // A new turn starts: the previous error is history.
        if (e.state === 'listening' || e.state === 'transcribing') clearVoiceError();
        const listening = e.state === 'listening' || e.state === 'armed';
        set((s) => ({
          voice: { ...s.voice, state: e.state, phase: s.voice.lastError ? 'error' : voicePhase(e.state), level: listening ? s.voice.level : 0 },
        }));
        break;
      }
      case 'level':
        quietMax = Math.max(quietMax, e.level);
        // With the voice isolation the meter follows its own reports (level + voice / noise).
        if (Date.now() - lastActivity < 600) break;
        set((s) => ({ voice: { ...s.voice, level: e.level } }));
        break;
      case 'activity': {
        lastActivity = Date.now();
        quietMax = Math.max(quietMax, e.activity.level);
        const voiced = e.activity.isolation === 'off' ? undefined : e.activity.speech;
        set((s) => ({ voice: { ...s.voice, level: e.activity.level, voiced } }));
        break;
      }
      case 'ignored':
        set((s) => ({ voice: { ...s.voice, ignored: { reason: e.reason, at: Date.now() } } }));
        if (ignoredTimer) clearTimeout(ignoredTimer);
        ignoredTimer = setTimeout(() => set((s) => ({ voice: { ...s.voice, ignored: undefined } })), 4000);
        break;
      case 'autonomy-command':
        api.setAutonomy(e.level, 'voice');
        break;
      case 'autonomy-answer':
        api.autonomyVoiceAnswer(e.yes);
        break;
      case 'task-command':
        set((s) => ({ voice: { ...s.voice, command: { command: e.command, at: Date.now() }, ignored: undefined } }));
        if (ignoredTimer) clearTimeout(ignoredTimer);
        ignoredTimer = setTimeout(() => set((s) => ({ voice: { ...s.voice, command: undefined } })), 4000);
        break;
      case 'partial':
        apply({ type: 'user-partial', text: e.text });
        break;
      case 'final':
        apply({ type: 'user-partial', text: '' });
        break;
      case 'conversation':
        // The composer shows the voice strip exactly while the conversation mode is on.
        set((s) => ({
          inputMode: e.active ? 'voice' : 'text',
          voice: { ...s.voice, conversation: e.active, muted: e.active && e.muted, autoMuted: e.active && e.muted && e.autoMuted === true, level: e.active && !e.muted ? s.voice.level : 0 },
          focusNonce: e.active ? s.focusNonce : s.focusNonce + 1,
        }));
        if (e.active && !get().expanded) api.setExpanded(true);
        // "Coupe le micro" said aloud: the mute is the user's choice, kept as a setting.
        if (e.active && !e.autoMuted && getSettings().voice.micMuted !== e.muted) settings.getState().update({ voice: { micMuted: e.muted } });
        break;
      case 'error': {
        const err = describeVoiceError(e.code, e.message);
        set((s) => ({ voice: { ...s.voice, error: err.text, lastError: err, phase: 'error', level: 0 } }));
        if (voiceErrorTimer) clearTimeout(voiceErrorTimer);
        voiceErrorTimer = setTimeout(clearVoiceError, 10_000);
        const action = err.action === 'providers' ? { page: 'providers' as const, label: i18n.t('panel:voice.openProviders') } : err.action === 'voice-settings' ? { page: 'voice' as const, label: i18n.t('panel:voice.openSettings') } : null;
        notice(err.text, 10_000, action);
        if (!get().expanded) api.setExpanded(true);
        break;
      }
    }
  };

  // ───────────── shortcuts ─────────────

  const shortcutMap = (): Record<string, string> => {
    const s = getSettings();
    const map: Record<string, string> = {};
    for (const [id, acc] of Object.entries(s.shortcuts)) if (typeof acc === 'string' && acc.trim()) map[id] = acc;
    for (const [skillId, acc] of Object.entries(s.skills.hotkeys)) if (acc && !s.skills.disabled.includes(skillId)) map[`skill:${skillId}`] = acc;
    // A `hotkey:` written in a SKILL.md counts too, unless the Shortcuts page set (or cleared) one.
    for (const sk of runtime.skills.all()) {
      if (sk.hotkey && !(sk.id in s.skills.hotkeys) && !s.skills.disabled.includes(sk.id)) map[`skill:${sk.id}`] = sk.hotkey;
    }
    return map;
  };
  let lastMapJson = '';
  const registerShortcuts = async () => {
    const map = shortcutMap();
    const json = JSON.stringify(map);
    if (json === lastMapJson) return;
    lastMapJson = json;
    try {
      const { failed } = await runtime.platform.system.setShortcuts(map);
      set({ shortcutFailures: failed });
      if (failed.length) console.warn('[panel] shortcuts not registered:', failed.join(', '));
    } catch (e) {
      console.warn('[panel] setShortcuts failed', e);
    }
  };

  // skills can carry their own hotkey: register again once the list is reloaded
  const reloadSkills = () => void runtime.skills.reload().then(() => registerShortcuts(), () => undefined);

  // ───────────── voice ─────────────

  const voiceWanted = () => !!runtime.voice && getSettings().voice.enabled;
  const syncVoice = async () => {
    const v = runtime.voice as (typeof runtime.voice & { refresh?: () => Promise<void> }) | undefined;
    if (!v) return;
    if (!getSettings().voice.enabled) {
      if (v.state !== 'off') await v.stop().catch(() => undefined);
      return;
    }
    if (v.state === 'off') await v.start().catch(() => undefined);
    else await v.refresh?.().catch(() => undefined);
  };

  /**
   * What prevents the conversation mode from working, as a notice with the Settings page that
   * fixes it; `null` when it can start. Checked before opening the microphone so the button never
   * "does nothing": voice off, realtime engine, or no speech recognition / synthesis available
   * (no STT/TTS role and no on-device model installed).
   */
  const conversationBlocker = async (): Promise<{ text: string; page: SettingsPageId; label: string } | null> => {
    const s = getSettings();
    const toVoice = { page: 'voice' as const, label: i18n.t('panel:voice.openSettings') };
    if (!runtime.voice?.startConversation) return { text: i18n.t('panel:voice.unavailable'), ...toVoice };
    if (!s.voice.enabled) return { text: i18n.t('panel:voice.errors.voice-disabled'), ...toVoice };
    if (s.voice.engine === 'realtime') return { text: i18n.t('panel:voice.errors.realtime-unavailable'), ...toVoice };
    if (s.roles.stt && s.roles.tts) return null;
    const local = await Promise.resolve()
      .then(() => runtime.platform.audio.localModels())
      .catch(() => []);
    const noStt = !s.roles.stt && !local.some((m) => m.kind === 'stt' && m.installed);
    const noTts = !s.roles.tts && !local.some((m) => m.kind === 'tts' && m.installed);
    if (!noStt && !noTts) return null;
    // one whole sentence per case (never "X" + " and " + "Y" glued together: not translatable)
    const key = noStt && noTts ? 'needsModelsBoth' : noStt ? 'needsModelsStt' : 'needsModelsTts';
    return { text: i18n.t(`panel:voice.conversation.${key}`), page: 'models', label: i18n.t('panel:voice.conversation.openModels') };
  };

  const enterConversation = async () => {
    const v = runtime.voice;
    clearVoiceError();
    const block = await conversationBlocker();
    if (block) {
      notice(block.text, 12_000, { page: block.page, label: block.label });
      if (!get().expanded) api.setExpanded(true);
      return;
    }
    if (get().notice && get().noticeAction?.page === 'voice') notice(null);
    await v!.startConversation!().catch(() => undefined);
  };
  const leaveConversation = async () => {
    await runtime.voice?.stopConversation?.().catch(() => undefined);
  };

  // ───────────── new conversation ─────────────

  let resettingConversation = false;
  /** Close the session's conversation and empty everything the panel shows of it. */
  const resetConversation = async () => {
    if (resettingConversation) return;
    resettingConversation = true;
    try {
      set({ confirmNew: false });
      // The task (if any) is stopped like the Stop button does: overlay, takeover watcher, pending cards.
      if (isTaskStatus(get().transcript.status) || isTaskStatus(session.status)) await api.stop();
      await session.newConversation?.().catch((e) => console.warn('[panel] newConversation failed', e));
      notice(null);
      set((s) => ({
        transcript: initialTranscript(session.status),
        prefill: null,
        focusNonce: s.focusNonce + 1,
        confirmNew: false,
      }));
      // The welcome screen (with the suggestions) lives in the conversation area.
      if (!get().expanded) api.setExpanded(true);
    } finally {
      resettingConversation = false;
    }
  };

  const api: PanelController = {
    store,
    runtime,

    async start() {
      if (started) return;
      started = true;
      void Promise.resolve()
        .then(() => runtime.platform.system.os())
        .then((o) => (compactWhileActing = (o as { nativeBackend?: string }).nativeBackend === 'gnome-wayland'))
        .catch(() => undefined);
      subs.push(session.on(onEvent));
      // Interface language changed: cards whose text the panel translated (errors, safety refusals)
      // are rebuilt from the session's events in the new language, never left in the old one.
      const relocalize = () => {
        let t = initialTranscript(session.status);
        for (const e of session.history()) t = reduceEvent(t, localizeAgentError(e));
        set({ transcript: t });
      };
      i18n.on('languageChanged', relocalize);
      subs.push(() => i18n.off('languageChanged', relocalize));
      if (runtime.voice) subs.push(runtime.voice.on(onVoice));
      subs.push(runtime.platform.system.onShortcut((id, phase) => api.handleShortcut(id, phase)));
      subs.push(shell.tray.onAction((a) => {
        if (a.action === 'mode') api.setMode(a.mode);
        else if (a.action === 'autonomy') api.setAutonomy(a.level, 'tray');
        else if (a.action === 'pause') api.pause();
        else if (a.action === 'resume') api.resume();
        else void api.stop();
      }));
      subs.push(
        shell.panel.onVisibility((v) => {
          if (v) set((s) => ({ focusNonce: s.focusNonce + 1 }));
          // Hiding the panel leaves the conversation mode (microphone released at once); showing
          // it again with the hands-free trigger enters it again.
          if (!v && get().voice.conversation) void leaveConversation();
          else if (v && !get().voice.conversation && getSettings().voice.enabled && getSettings().voice.trigger === 'hands-free' && runtime.voice?.state !== 'off') {
            void enterConversation();
          }
        }),
      );
      if (bus) {
        subs.push(bus.on('panel', (m) => {
          if (m.action === 'toggle') void shell.panel.toggle();
          else if (m.action === 'show') void shell.panel.show();
          else if (m.action === 'hide') void shell.panel.hide();
          else set((s) => ({ focusNonce: s.focusNonce + 1 }));
        }));
        // Another window saved settings or skills: skills may have changed on disk.
        subs.push(bus.on('settings-changed', reloadSkills));
      }
      subs.push(settings.subscribe((s, prev) => {
        if (s.settings.shortcuts !== prev.settings.shortcuts || s.settings.skills !== prev.settings.skills) void registerShortcuts();
        if (s.settings.voice !== prev.settings.voice) void syncVoice();
        if (s.settings.roles !== prev.settings.roles || s.settings.providers !== prev.settings.providers) set({ modelIssue: chatModelIssue(s.settings) });
        // Settings → Safety → "Default mode" changed: the panel switches now (not only at the next start).
        if (s.settings.general.defaultMode !== prev.settings.general.defaultMode && MODES.includes(s.settings.general.defaultMode)) api.setMode(s.settings.general.defaultMode);
        if (s.settings.safety.autonomy !== prev.settings.safety.autonomy) syncAutonomy();
      }));
      // Full autopilot's time limit, also while nothing runs.
      const tick = setInterval(() => {
        if (autopilotReturnDue(getSettings().safety, 'tick', Date.now())) returnToSemi();
      }, 15_000);
      subs.push(() => clearInterval(tick));
      syncAutonomy();
      const onFocus = () => reloadSkills();
      window.addEventListener('focus', onFocus);
      subs.push(() => window.removeEventListener('focus', onFocus));

      await registerShortcuts();
      await syncVoice();
      syncTray(session.status);
      onStatus(session.status);
    },

    send(text, via = 'text') {
      const t = text.trim();
      if (!t) return false;
      if (!hasConfiguredModel(getSettings()) && !runtime.demo) {
        // First run: nothing can answer yet. Keep the text in the composer and open the setup.
        api.openSettings('get-started');
        return false;
      }
      if (!get().expanded) api.setExpanded(true);
      void (async () => {
        // Keyboard actions are blocked while an OpenDive window is active: hand focus back first.
        reclaimEpoch++;
        await runtime.beforeTask().catch(() => undefined);
        try {
          await session.send(t, { via });
        } catch (e) {
          apply({ type: 'error', message: e instanceof Error ? e.message : String(e), recoverable: true });
        }
      })();
      return true;
    },

    async stop() {
      void shell.takeover.cancelAction();
      void runtime.voice?.interrupt().catch(() => undefined);
      await session.stop('stopped by the user').catch(() => undefined);
      // A voice-only status (listening…) has no task to stop: make sure the panel does not look stuck.
      if (!isTaskStatus(session.status) && session.status !== 'idle' && session.status !== 'error') {
        apply({ type: 'status', status: 'idle' });
      }
    },

    pause: () => session.pause(),
    stayPaused: () => session.stayPaused?.(),
    // Resuming from the panel / tray: the panel has the focus (the user clicked it), so give it back to
    // the app the agent works in first, otherwise the next observation (and keyboard actions) hit the panel.
    resume: () => void Promise.resolve(handBack()).catch(() => undefined).finally(() => session.resume()),

    confirm(id, approved, scope = 'once') {
      const card = get().transcript.items.find((i): i is Extract<TranscriptItem, { kind: 'confirmation' }> => i.kind === 'confirmation' && i.id === id);
      // "Always allow this kind": saved first (reviewed and revoked in Settings → Safety); never payment / credentials
      let effective: ConfirmScope = scope;
      if (approved && scope === 'always') {
        if (card?.key && card.canAlwaysAllow !== false && canAlwaysAllow(card.key)) {
          const cur = getSettings().safety.alwaysAllow ?? [];
          if (!cur.includes(card.key)) settings.getState().update({ safety: { alwaysAllow: [...cur, card.key] } });
        } else effective = 'task';
      }
      set((s) => ({ transcript: markConfirmationResolved(s.transcript, id, approved, effective) }));
      session.confirm(id, approved, effective);
      // The panel took the focus to receive Y / N: hand it back so the next action types in the right app.
      void handBack();
    },

    setAutonomy(level, via = 'panel') {
      if (level !== 'full') {
        voiceAutopilotUntil = 0;
        applyLevel(level);
        return;
      }
      if (getSettings().safety.autonomy === 'full' && via !== 'voice') {
        set({ autonomySheet: null });
        return;
      }
      // Full autopilot is never turned on in one gesture: the panel asks (warning, scope), by voice a spoken yes.
      if (!get().expanded) api.setExpanded(true);
      set({ autonomySheet: { view: 'enable', via } });
      if (via === 'tray' || via === 'cli') void shell.panel.show();
      if (via === 'voice') {
        voiceAutopilotUntil = Date.now() + 20_000;
        void runtime.voice?.say(spokenT('panel:autonomy.enable.voicePrompt')).catch(() => undefined);
      }
    },
    enableFullAutopilot({ scope, autoReturnMinutes }) {
      voiceAutopilotUntil = 0;
      applyLevel('full', { scope, autoReturnMinutes, acknowledged: true });
    },
    openAutonomy() {
      set({ autonomySheet: get().autonomySheet ? null : { view: 'menu', via: 'panel' } });
    },
    closeAutonomy() {
      voiceAutopilotUntil = 0;
      set({ autonomySheet: null });
    },
    /** A spoken yes / no while "full autopilot?" waits for it (true when it was the answer). */
    autonomyVoiceAnswer(yes: boolean): boolean {
      if (Date.now() > voiceAutopilotUntil) return false;
      voiceAutopilotUntil = 0;
      if (yes) {
        const f = getSettings().safety.fullAutopilot;
        api.enableFullAutopilot({ scope: f?.scope ?? 'task', autoReturnMinutes: f?.autoReturnMinutes ?? 0 });
      } else {
        set({ autonomySheet: null });
        sayInConversation(spokenT('panel:autonomy.spoken.cancelled'));
      }
      return true;
    },
    answer(id, text) {
      const a = text.trim();
      if (!a) return;
      set((s) => ({ transcript: markQuestionAnswered(s.transcript, id, a) }));
      session.answer(id, a);
    },
    retry() {
      const last = lastUserText(get().transcript.items);
      if (last) api.send(last);
    },

    setMode(m) {
      session.mode = m;
      set({ mode: m });
      syncTray(session.status);
    },
    cycleMode() {
      api.setMode(MODES[(MODES.indexOf(get().mode) + 1) % MODES.length]!);
    },

    setExpanded(v) {
      if (get().expanded === v && started) return;
      set({ expanded: v });
      writeExpanded(v);
    },

    // "Switch to voice" / "Switch to typing": the voice side IS the spoken conversation mode (the
    // microphone opens at once); `inputMode` follows the controller's `conversation` events.
    setInputMode: (m) => void (m === 'voice' ? enterConversation() : leaveConversation()),
    toggleInputMode: () => void (get().voice.conversation ? leaveConversation() : enterConversation()),

    pttDown() {
      if (!voiceWanted()) return api.openSettings('voice');
      const v = runtime.voice!;
      pttHeld = true;
      if (v.state !== 'off') return v.pttDown();
      // Not started yet (voice was just enabled): start, then press if the key is still held.
      void v.start().then(() => {
        if (pttHeld) v.pttDown();
      });
    },
    pttUp() {
      pttHeld = false;
      runtime.voice?.pttUp();
    },
    async toggleListening() {
      const v = runtime.voice;
      if (!v || !getSettings().voice.enabled) return api.openSettings('voice');
      if (get().voice.conversation) return leaveConversation();
      return enterConversation();
    },
    async micClick() {
      const v = runtime.voice;
      if (!v || !getSettings().voice.enabled) return api.openSettings('voice');
      clearVoiceError();
      if (get().notice && get().noticeAction?.page === 'voice') notice(null);
      // Conversation mode: mute / unmute (kept as a setting), or interrupt the answer while it plays.
      if (get().voice.conversation && v.toggleListen) {
        if (get().voice.muted || v.state !== 'speaking') return api.setMicMuted(!get().voice.muted);
        return v.toggleListen();
      }
      const trigger = getSettings().voice.trigger;
      // Hands-free trigger: the mic button (re)enters the conversation mode.
      if (trigger === 'hands-free' && v.startConversation) return enterConversation();
      if (v.state === 'off') await v.start().catch(() => undefined);
      if (v.state === 'off') return; // start failed: its error is already shown
      if (trigger === 'wake-word' && v.state !== 'idle') return; // already engaged / busy
      if (v.toggleListen) return v.toggleListen();
      // Minimal controllers (demo): emulate the tap with press / release.
      if (v.state === 'listening') v.pttUp();
      else v.pttDown();
    },

    setMicMuted(m) {
      // Muting never stops or pauses the task; the choice is a setting (kept for the next time).
      if (getSettings().voice.micMuted !== m) settings.getState().update({ voice: { micMuted: m } });
      void runtime.voice?.setMuted?.(m).catch(() => undefined);
    },
    setReplyAloud(on) {
      // The controller stops the answer playing at once when this turns off (refresh).
      if (getSettings().voice.replyAloud !== on) settings.getState().update({ voice: { replyAloud: on } });
      if (!on && get().voice.state === 'speaking') void runtime.voice?.interrupt().catch(() => undefined);
    },

    openSettings(page) {
      void shell.openSettings(page);
    },

    handleShortcut(id, phase) {
      if (id.startsWith('skill:')) {
        if (phase !== 'pressed') return;
        const skill: Skill | undefined = runtime.skills.get(id.slice(6));
        if (!skill) return;
        void shell.panel.show();
        set((s) => ({ prefill: { text: `/${skill.id} `, nonce: (s.prefill?.nonce ?? 0) + 1 }, focusNonce: s.focusNonce + 1 }));
        return;
      }
      if (id === 'pushToTalk') {
        // Conversation mode: the push-to-talk key unmutes a muted microphone (it listens hands-free anyway).
        if (get().voice.conversation) {
          if (phase === 'pressed' && get().voice.muted) api.setMicMuted(false);
          return;
        }
        if (phase === 'pressed') api.pttDown();
        else api.pttUp();
        return;
      }
      if (phase !== 'pressed') return;
      switch (id) {
        // Same as clicking the mic. Bindable on desktops whose custom shortcuts only report the
        // key press (GNOME Wayland): `opendive --shortcut voiceToggle`.
        case 'voiceToggle':
          void api.micClick();
          break;
        case 'togglePanel':
          void shell.panel.toggle();
          break;
        case 'stop':
          void api.stop();
          break;
        case 'toggleVoiceText':
          api.toggleInputMode();
          break;
        case 'cycleMode':
          api.cycleMode();
          break;
        // `opendive --new` (and `--shortcut newConversation`)
        case 'newConversation':
          void api.newConversation();
          break;
        case 'openSettings':
          api.openSettings();
          break;
        // `opendive --autonomy supervised|semi|full`
        case 'autonomySupervised':
          api.setAutonomy('supervised', 'cli');
          break;
        case 'autonomySemi':
          api.setAutonomy('semi', 'cli');
          break;
        case 'autonomyFull':
          api.setAutonomy('full', 'cli');
          break;
      }
    },

    claimKeyboard() {
      if (typeof document !== 'undefined' && document.hasFocus()) return;
      void shell.panel.claimKeyboard?.();
    },

    pointerDownOnPanel(claim) {
      if (!isTaskStatus(get().transcript.status) || typeof document === 'undefined') return;
      session.userAtPanel?.();
      let wanted = claim || document.hasFocus();
      const down = Date.now();
      const until = down + 1500;
      const epoch = reclaimEpoch;
      const tick = () => {
        if (Date.now() > until || epoch !== reclaimEpoch || !isTaskStatus(get().transcript.status)) return;
        if (document.hasFocus()) wanted = true;
        // only when an agent action finished since the press (it is what moved the keyboard; a
        // click of the user elsewhere is left alone)
        else if (wanted && lastAgentActionAt > down) void shell.panel.claimKeyboard?.();
        setTimeout(tick, 60);
      };
      setTimeout(tick, 60);
    },

    escape(now = Date.now()) {
      // Escape first leaves the conversation mode (microphone released, playback stopped).
      if (get().voice.conversation) {
        lastEscape = 0;
        void leaveConversation();
        return true;
      }
      const double = now - lastEscape < 600;
      lastEscape = double ? 0 : now;
      if (double && getSettings().shortcuts.doubleEscapeStops && isRunning(get().transcript.status)) {
        void api.stop();
        return true;
      }
      return false;
    },

    dismissNotice: () => notice(null),

    async newConversation() {
      if (resettingConversation) return;
      // The spoken conversation keeps the microphone open and waits for the agent's answers: leave it alone.
      if (get().voice.conversation) {
        notice(i18n.t('panel:newConversation.voiceBlocked'));
        return;
      }
      if (isTaskStatus(get().transcript.status)) {
        // Never kill a task silently: the panel asks first (card above the composer).
        set({ confirmNew: true });
        if (!get().expanded) api.setExpanded(true);
        return;
      }
      await resetConversation();
    },
    async confirmNewConversation() {
      if (!get().confirmNew) return;
      await resetConversation();
    },
    cancelNewConversation() {
      if (!get().confirmNew) return;
      set({ confirmNew: false });
      // The task goes on: the panel took the keyboard focus for the question, hand it back to the app the
      // agent works in (the agent refuses to act while an OpenDive window has the focus), like Resume does.
      void Promise.resolve(handBack()).catch(() => undefined);
    },

    fixModels() {
      if (!fixChatModelIssues(settings)) api.openSettings('models');
      set({ modelIssue: chatModelIssue(getSettings()) });
    },

    async dispose() {
      if (noticeTimer) clearTimeout(noticeTimer);
      if (voiceErrorTimer) clearTimeout(voiceErrorTimer);
      for (const u of subs.splice(0)) u();
      started = false;
    },
  };
  return api;
}
