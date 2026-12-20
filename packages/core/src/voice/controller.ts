/**
 * Voice controller (pipeline engine): mic/VAD → STT → AgentSession.send → sentence-chunked TTS →
 * native playback, with push-to-talk, tap-to-talk, hands-free and wake-phrase triggers and barge-in.
 *
 *   const voice = createVoiceController({ platform, session, getSettings: () => settings });
 *   voice.on((e) => ui.onVoice(e));
 *   await voice.start();                       // per voice.trigger
 *   shortcut "pushToTalk" pressed → voice.pttDown(), released → voice.pttUp()   (hold to talk)
 *   mic button clicked → voice.toggleListen()   (tap to talk: one turn, ended by the VAD or a 2nd tap)
 *   settings changed → voice.refresh()          (or pass `onSettingsChange`)
 *
 * States: off (not started) · idle (waiting: PTT not pressed / wake phrase not heard) · armed (the
 * next utterance is a command: hands-free, or after the wake phrase) · listening · transcribing ·
 * waiting-agent (sent, answer pending) · speaking. Every failure emits `error` with a
 * `VoiceErrorCode` and goes back to the resting state of the trigger; nothing fails silently
 * (except noise in hands-free mode that transcribes to nothing).
 */
import type { AgentEvent, AgentSession } from '../contracts/agent';
import type { PcmChunk, Platform, SegmentStats, SpeechSegment, Unsubscribe } from '../contracts/platform';
import type { Settings, VoiceTrigger } from '../contracts/settings';
import type { SttEngine, TtsEngine, UtteranceInfo, VoiceController, VoiceErrorCode, VoiceEvent, VoiceState } from '../contracts/voice';
import { SentenceChunker, splitSentences } from './chunker';
import { createSttEngine, createTtsEngine, type VoiceEngineDeps } from './engines';
import { captureErrorCode, errMessage, VoiceError, voiceErrorCode, withTimeout } from './errors';
import { chunkDurationMs, concatChunks } from './pcm';
import { resolveVoiceLanguage, shouldSpeakResponse } from './policy';
import { analyseSpeech, isLikelyHallucination, normaliseSpeech } from './speech';
import { focusNearVoice, isMuteCommand, isSteerSentence, resolveIsolation, taskCommand, taskCommandIn, type TaskCommand } from './isolation';
import { judgeUtterance, UserVoiceRange } from './judge';
import { RealtimeNotImplementedError } from './realtime';
import { autonomyCommand, isResumeCommand, isStopCommand } from './phrases';
import { joinUtterances, looksUnfinished } from './continuation';
import { matchWakePhrase } from './wake';

export interface VoiceControllerOptions {
  /** A barge-in utterance shorter than this is a false start: dropped, not sent. Default 400. */
  falseStartMs?: number;
  /** After the wake phrase (or an answer in wake mode), back to idle after this much quiet. Default 8000. */
  wakeTimeoutMs?: number;
  /** Push-to-talk / tap recordings shorter than this are not transcribed ("too short"). Default 250. */
  minPttMs?: number;
  /** Wait after stopping the mic so the last raw frames arrive. Default 60. */
  pttTailMs?: number;
  /** Back-pressure: do not queue more than this much synthesised audio ahead of playback. Default 4000. */
  maxAheadMs?: number;
  /** The microphone delivered no frame at all within this time → `no-audio`. Default 3000. */
  noAudioMs?: number;
  /** Tap-to-talk: no speech detected within this time → `no-speech`. Default 8000. */
  noSpeechMs?: number;
  /** Tap-to-talk: a turn is cut (and transcribed) after this long. Default 20000. */
  maxTurnMs?: number;
  /** Speech recognition taking longer than this → `stt-timeout`. Default 30000. */
  sttTimeoutMs?: number;
  /**
   * Look at the recording before the STT (default true): no voice in it → "nothing heard" and no
   * request; quiet voice → automatic gain; typical noise transcripts ("DESU DESU…") → dropped.
   * Off only for tests that feed synthetic, non-speech PCM.
   */
  speechCheck?: boolean;
  /**
   * Conversation mode, half-duplex: the microphone reopens this long after the answer stopped
   * playing (device latency + room echo of laptop speakers). Default 350.
   */
  echoTailMs?: number;
  /** Conversation mode: this many failures in a row (STT, TTS, agent) end the mode. Default 3. */
  maxConversationErrors?: number;
  /**
   * While a task runs (`voice.duringTask: 'commands'`), utterances longer than this are not even
   * transcribed: a stop / pause command is short (even cut together with a TV voice). Default 6000.
   */
  maxCommandMs?: number;
  /**
   * Conversation mode: a new request that sounds unfinished ("Can you open Firefox and…", see
   * continuation.ts) waits this long for its continuation before it is sent; the next utterance
   * started within it is joined to it (one request). Capped at 1500; 0 = off. Default 1200.
   */
  continuationHoldMs?: number;
}

export interface VoiceControllerDeps {
  platform: Pick<Platform, 'audio' | 'secrets' | 'fetch'>;
  session: AgentSession;
  getSettings: () => Settings;
  /** Injected engines; default = resolved from `settings.roles.stt/tts` on every use. */
  stt?: SttEngine;
  tts?: TtsEngine;
  now?: () => number;
  /** Optional sound cues (the app decides what to play). */
  earcons?: { listenStart?(): void; listenStop?(): void; wake?(): void };
  /** Subscribe to settings changes (else call `refresh()`). */
  onSettingsChange?: (cb: () => void) => Unsubscribe;
  options?: VoiceControllerOptions;
}

export interface VoiceControllerApi extends VoiceController {
  /** Re-reads settings (trigger, device, end-of-speech, enabled). The wake phrase is always read live. */
  refresh(): Promise<void>;
  toggleListen(): void;
}

interface Utterance {
  bargeIn: boolean;
  ignore: boolean;
  wakeCheck: boolean;
  /** Nothing voice-like was heard in the 1.2 s before it (computed when it ended). */
  isolated?: boolean;
}

/** One tap-to-talk turn. */
interface Turn {
  chunks: PcmChunk[];
  /** The VAD heard speech start. */
  heard: boolean;
  /** Between a VAD speech start and its end (the user is talking right now). */
  inSpeech: boolean;
  /** At least one frame / level arrived from the mic. */
  gotAudio: boolean;
  finishing: boolean;
  timers: Array<ReturnType<typeof setTimeout>>;
  ready: Promise<void>;
}

const BUSY_STATUSES = new Set(['thinking', 'acting', 'awaiting-confirmation', 'speaking', 'paused']);
/** Failures that count towards ending the conversation mode. */
const COUNTED_ERRORS = new Set<VoiceErrorCode>(['stt', 'stt-timeout', 'tts', 'playback', 'agent', 'device', 'no-audio']);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/**
 * A held request whose continuation started (the user speaks again) is sent anyway after this
 * long: an utterance that never ends (capture closed under it) must not keep it forever.
 */
const HOLD_SAFETY_MS = 20_000;
/** VAD segments shorter than this end nothing in tap-to-talk (clicks, breath). */
const MIN_SEGMENT_MS = 250;

export function createVoiceController(deps: VoiceControllerDeps): VoiceControllerApi {
  const { platform, session } = deps;
  const audio = platform.audio;
  const now = deps.now ?? (() => Date.now());
  const opt = {
    falseStartMs: deps.options?.falseStartMs ?? 400,
    wakeTimeoutMs: deps.options?.wakeTimeoutMs ?? 8000,
    minPttMs: deps.options?.minPttMs ?? 250,
    pttTailMs: deps.options?.pttTailMs ?? 60,
    maxAheadMs: deps.options?.maxAheadMs ?? 4000,
    noAudioMs: deps.options?.noAudioMs ?? 3000,
    noSpeechMs: deps.options?.noSpeechMs ?? 8000,
    maxTurnMs: deps.options?.maxTurnMs ?? 20000,
    sttTimeoutMs: deps.options?.sttTimeoutMs ?? 30000,
    speechCheck: deps.options?.speechCheck ?? true,
    echoTailMs: deps.options?.echoTailMs ?? 350,
    maxConversationErrors: deps.options?.maxConversationErrors ?? 3,
    maxCommandMs: deps.options?.maxCommandMs ?? 6000,
    continuationHoldMs: Math.min(1500, Math.max(0, deps.options?.continuationHoldMs ?? 1200)),
  };
  const listeners = new Set<(e: VoiceEvent) => void>();
  const settings = () => deps.getSettings();
  const engineDeps: VoiceEngineDeps = {
    getProviders: () => settings().providers,
    secrets: platform.secrets,
    fetch: platform.fetch,
    audio,
  };

  let state: VoiceState = 'off';
  let started = false;
  /** The `start()` in flight: a second caller (a click arriving during the start-up) waits for it. */
  let starting: Promise<void> | null = null;
  let activeTrigger: VoiceTrigger | null = null;
  let activeCaptureKey = '';
  let captureOn = false;
  // hands-free / wake-word: did the always-on capture deliver anything?
  let framesSeen = false;
  let noAudioTimer: ReturnType<typeof setTimeout> | null = null;
  // push-to-talk (hold)
  let pttActive = false;
  let collecting = false;
  let pttChunks: PcmChunk[] = [];
  let pttStart: Promise<void> = Promise.resolve();
  // tap-to-talk
  let turn: Turn | null = null;
  // VAD utterances
  let utt: Utterance | null = null;
  let segChain: Promise<void> = Promise.resolve();
  /** VAD segments queued or being processed. */
  let segPending = 0;
  /**
   * Conversation mode: a new request that sounded unfinished, not sent yet (see `holdRequest`).
   * `expired` = the window passed while the user was speaking again (sent once that utterance has
   * been processed, joined or not).
   */
  let held: {
    text: string;
    expired: boolean;
    timer: ReturnType<typeof setTimeout> | null;
    safety: ReturnType<typeof setTimeout>;
  } | null = null;
  // wake word
  let engagedUntil = 0;
  let wakeTimer: ReturnType<typeof setTimeout> | null = null;
  // agent
  let lastVia: 'voice' | 'text' | undefined;
  let awaitingReply = false;
  let agentBusy = false;
  let pendingQuestion: string | null = null;
  let lastLanguage: string | undefined;
  // speech output
  let speechAbort = new AbortController();
  const pending: string[] = [];
  let loop: Promise<void> | null = null;
  let audioOut = false;
  let queuedUntil = 0;
  const chunkers = new Map<string, SentenceChunker>();
  const muted = new Set<string>();
  let idleWaiters: Array<() => void> = [];
  const subs: Unsubscribe[] = [];
  let sttCache: { key: string; engine: SttEngine } | null = null;
  let ttsCache: { key: string; engine: TtsEngine } | null = null;
  // conversation mode ("Switch to voice", or the hands-free trigger)
  let conversation = false;
  /** Who entered the mode: the hands-free trigger (left when the trigger changes) or the user. */
  let convOrigin: 'trigger' | 'user' = 'user';
  let micMuted = false;
  /** Half-duplex: the microphone is closed while the answer plays. */
  let duplexPaused = false;
  let resumeTimer: ReturnType<typeof setTimeout> | null = null;
  let convErrors = 0;
  /** Bumped when the mode stops: a transcription still in flight is then dropped. */
  let convGen = 0;
  let capOp: Promise<void> = Promise.resolve();
  /** `voice.trigger` as of the last start / refresh (refresh reacts to a change only). */
  let seenTrigger: VoiceTrigger | null = null;
  // voice isolation: the user's own voice levels (far voices are quieter), the level in effect
  const nearVoice = new UserVoiceRange(now);
  let seenIsolation = resolveIsolation(deps.getSettings().voice);
  /** Last time an utterance was rejected (an utterance after quiet is "isolated"). */
  let lastOtherVoiceAt = -Infinity;
  /** When voice-like activity was reported outside an utterance (the last 4 s). */
  const voiceTimes: number[] = [];
  /** When the always-on capture opened (0 = closed) and when the last utterance ended. */
  let listeningSince = 0;
  let lastSegEndAt = -Infinity;
  /** When the current utterance started (VAD speech start). */
  let uttStartedAt = 0;
  /** A conversation is going on: a turn accepted, an answer spoken, the mode entered. */
  let engagedAt = -Infinity;
  /** "Mute while the agent works" muted the microphone (it unmutes it when the task ends). */
  let autoMuted = false;
  let seenReplyAloud = deps.getSettings().voice.replyAloud !== false;
  /** Agent status as last reported (what speech may do while a task runs). */
  let agentStatus: string = session.status;
  let pendingConfirm: string | null = null;

  const emit = (e: VoiceEvent) => {
    for (const l of [...listeners]) {
      try {
        l(e);
      } catch {
        /* listener errors never break the controller */
      }
    }
  };
  const setState = (s: VoiceState) => {
    if (s === state) return;
    state = s;
    emit({ type: 'state', state: s });
  };
  const emitError = (e: unknown, code?: VoiceErrorCode) => {
    const c = e instanceof VoiceError ? e.code : code;
    emit({ type: 'error', message: errMessage(e), ...(c ? { code: c } : {}) });
    // Conversation mode: a failure is shown and the loop goes on listening; several in a row
    // (no network, key refused…) end the mode clearly instead of failing on every utterance.
    if (conversation && c && COUNTED_ERRORS.has(c)) {
      convErrors++;
      if (convErrors >= opt.maxConversationErrors) queueMicrotask(() => void leaveConversation('errors'));
    }
  };

  const stt = (): SttEngine => {
    if (deps.stt) return deps.stt;
    const key = JSON.stringify(settings().roles.stt);
    if (sttCache?.key !== key) sttCache = { key, engine: createSttEngine(settings().roles.stt, engineDeps) };
    return sttCache.engine;
  };
  const tts = (): TtsEngine => {
    if (deps.tts) return deps.tts;
    const key = JSON.stringify(settings().roles.tts);
    if (ttsCache?.key !== key) ttsCache = { key, engine: createTtsEngine(settings().roles.tts, engineDeps) };
    return ttsCache.engine;
  };

  const engaged = () => now() < engagedUntil;
  const speaking = () => audioOut || loop !== null;

  function restState(): VoiceState {
    if (!started) return 'off';
    if (audioOut) return 'speaking';
    if (conversation && duplexPaused) return 'speaking'; // answer being synthesised / echo tail
    if (conversation && micMuted) return awaitingReply && agentBusy ? 'waiting-agent' : 'idle';
    if (pttActive || (turn && !turn.finishing)) return 'listening';
    if (awaitingReply && agentBusy) return 'waiting-agent';
    switch (activeTrigger) {
      case 'hands-free':
        return 'armed';
      case 'wake-word':
        return engaged() ? 'armed' : 'idle';
      default:
        return 'idle';
    }
  }
  const rest = () => setState(restState());

  function engage() {
    if (activeTrigger !== 'wake-word') return;
    engagedUntil = now() + opt.wakeTimeoutMs;
    if (wakeTimer) clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => {
      wakeTimer = null;
      if (state === 'armed') rest();
    }, opt.wakeTimeoutMs + 5);
  }

  // ───────────── speech output ─────────────

  function resolveIdle() {
    const w = idleWaiters;
    idleWaiters = [];
    for (const f of w) f();
  }

  function leaveSpeaking() {
    // an answer was just spoken: the conversation is going on (judge.ts, `engaged`)
    if (conversation) engagedAt = now();
    if (duplexPaused) {
      // The answer is over: listen again once its echo has died out (laptop speakers).
      scheduleResume(opt.echoTailMs);
      resolveIdle();
      return;
    }
    if (state === 'speaking' || state === 'waiting-agent') {
      if (activeTrigger === 'wake-word' && !awaitingReply) engage();
      rest();
    }
    resolveIdle();
  }

  // ───────────── conversation mode: microphone ─────────────

  function bargeInOn() {
    return settings().voice.bargeIn === true;
  }

  /** The microphone should be open now (outside tap / push-to-talk turns). */
  function captureWanted(): boolean {
    if (!started) return false;
    if (activeTrigger !== 'hands-free' && activeTrigger !== 'wake-word') return false;
    if (conversation && (micMuted || duplexPaused)) return false;
    return true;
  }

  /**
   * Opens / closes the always-on capture to match `captureWanted()`; `force` reopens it (device or
   * end-of-speech changed). Serialised: start and stop never overlap.
   */
  function syncCapture(force = false): Promise<void> {
    const run = capOp.then(async () => {
      if (turn || pttActive) return; // a tap / push-to-talk turn owns the microphone
      const want = captureWanted();
      if (captureOn && (!want || force)) {
        captureOn = false;
        listeningSince = 0;
        clearNoAudio();
        await audio.stopCapture().catch((e) => emitError(e, 'device'));
      }
      if (want && !captureOn) {
        const s = settings();
        try {
          seenIsolation = resolveIsolation(s.voice);
          await audio.startCapture({
            vad: true,
            endOfSpeechMs: s.voice.endOfSpeechMs,
            isolation: seenIsolation,
            ...(s.voice.inputDeviceId ? { deviceId: s.voice.inputDeviceId } : {}),
          });
        } catch (e) {
          throw new VoiceError(captureErrorCode(e), errMessage(e), { cause: e });
        }
        captureOn = true;
        framesSeen = false;
        listeningSince = now();
        clearNoAudio();
        noAudioTimer = setTimeout(() => {
          noAudioTimer = null;
          if (started && captureOn && !framesSeen) emitError(new VoiceError('no-audio', 'The microphone delivers no sound.'));
        }, opt.noAudioMs);
      }
    });
    capOp = run.catch(() => undefined);
    return run;
  }

  /** Runtime re-sync (mute, half-duplex): a failure to reopen the microphone ends the mode. */
  function resync() {
    void syncCapture().then(
      () => rest(),
      (e) => {
        emitError(e, captureErrorCode(e));
        if (conversation) void leaveConversation('device');
      },
    );
  }

  /** Mutes / unmutes the conversation microphone (the mode, and any task, go on). */
  function applyMute(m: boolean, auto: boolean): Promise<void> {
    if (!conversation || micMuted === m) {
      if (!m) autoMuted = false;
      return Promise.resolve();
    }
    micMuted = m;
    autoMuted = m && auto;
    utt = null;
    emitConversation();
    return syncCapture().then(
      () => rest(),
      (e) => {
        emitError(e, captureErrorCode(e));
        return leaveConversation('device');
      },
    );
  }

  /**
   * "Mute while the agent works" (`voice.muteWhileWorking`): the microphone closes when a task
   * starts thinking / acting and reopens when it ends, asks a question or needs a yes / no. A mute
   * chosen by the user is never undone here.
   */
  function autoMute(status: string) {
    if (!conversation) return;
    const working = status === 'thinking' || status === 'acting';
    if (working && settings().voice.muteWhileWorking === true && !micMuted) void applyMute(true, true);
    else if (!working && autoMuted && micMuted) void applyMute(false, false);
  }

  /** Conversation, half-duplex: an answer is about to be spoken → close the microphone first. */
  function pauseForSpeech() {
    if (!conversation || bargeInOn()) return;
    if (resumeTimer) {
      clearTimeout(resumeTimer);
      resumeTimer = null;
    }
    if (duplexPaused) return;
    duplexPaused = true;
    // An utterance cut by the closing microphone is the start of the echo or noise: drop it.
    if (utt) utt.ignore = true;
    else utt = { bargeIn: false, ignore: true, wakeCheck: false };
    resync();
  }

  function scheduleResume(ms: number) {
    if (!duplexPaused) return;
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = setTimeout(() => {
      resumeTimer = null;
      if (!duplexPaused || speaking()) return;
      duplexPaused = false;
      utt = null;
      resync();
    }, ms);
  }

  async function backpressure(signal: AbortSignal) {
    while (!signal.aborted && queuedUntil - now() > opt.maxAheadMs) {
      await sleep(Math.min(100, queuedUntil - now() - opt.maxAheadMs + 5));
    }
  }

  async function runLoop() {
    while (pending.length) {
      const text = pending.shift()!;
      const ctrl = speechAbort;
      const b = settings().roles.tts;
      try {
        const language = lastLanguage ?? resolveVoiceLanguage(settings());
        for await (const chunk of tts().synthesize(text, {
          ...(b?.voice ? { voice: b.voice } : {}),
          ...(b?.speed ? { speed: b.speed } : {}),
          ...(language ? { language } : {}),
          signal: ctrl.signal,
        })) {
          if (ctrl.signal.aborted) break;
          await backpressure(ctrl.signal);
          if (ctrl.signal.aborted) break;
          try {
            await audio.play(chunk);
          } catch (e) {
            throw new VoiceError('playback', errMessage(e), { cause: e });
          }
          if (ctrl.signal.aborted) break;
          audioOut = true;
          queuedUntil = Math.max(now(), queuedUntil) + chunkDurationMs(chunk);
          setState('speaking');
        }
      } catch (e) {
        if (!ctrl.signal.aborted) {
          emitError(e, voiceErrorCode(e, 'tts'));
          // The rest of this answer would fail the same way: drop it (the text stays in the panel).
          pending.length = 0;
        }
      }
    }
  }

  function enqueueSpeech(sentences: string[]) {
    pending.push(...sentences);
    if (!pending.length) return;
    pauseForSpeech();
    if (!loop) {
      loop = runLoop().finally(() => {
        loop = null;
        if (pending.length) enqueueSpeech([]);
        else if (!audioOut) leaveSpeaking();
      });
    }
  }

  /** Stops playback and pending synthesis; mutes the rest of the messages being spoken. */
  async function stopSpeech() {
    speechAbort.abort();
    speechAbort = new AbortController();
    pending.length = 0;
    for (const id of chunkers.keys()) muted.add(id);
    chunkers.clear();
    const wasOut = audioOut;
    audioOut = false;
    queuedUntil = 0;
    if (wasOut || loop) await audio.stopPlayback().catch((e) => emitError(e, 'playback'));
    // Interrupted on purpose: nothing echoes any more, listen again right away.
    if (duplexPaused) scheduleResume(0);
    resolveIdle();
  }

  // Conversation mode: every answer is spoken — final summaries, questions, short answers — unless
  // the user turned spoken answers off in the strip (`replyAloud`). (0.3.0 spoke only after a
  // turn marked "voice"; an answer to a question was marked "text", so the rest of that task,
  // its summary included, was silent.) Elsewhere "Speak responses" decides.
  const replyAloud = () => settings().voice.replyAloud !== false;
  const shouldSpeak = () => started && (conversation ? settings().voice.enabled && replyAloud() : shouldSpeakResponse(settings().voice, lastVia));

  function onAgent(e: AgentEvent) {
    switch (e.type) {
      case 'user-message':
        lastVia = e.via;
        break;
      case 'assistant-delta': {
        if (muted.has(e.id) || !shouldSpeak()) return;
        let c = chunkers.get(e.id);
        if (!c) chunkers.set(e.id, (c = new SentenceChunker()));
        enqueueSpeech(c.push(e.delta));
        break;
      }
      case 'assistant-message': {
        if (muted.has(e.id)) return;
        const c = chunkers.get(e.id);
        chunkers.delete(e.id);
        if (!shouldSpeak()) return;
        enqueueSpeech(c ? c.flush() : splitSentences(e.text));
        break;
      }
      case 'question':
        pendingQuestion = e.id;
        awaitingReply = false;
        if (shouldSpeak()) enqueueSpeech(splitSentences(e.text));
        break;
      case 'confirmation-request':
        pendingConfirm = e.id;
        break;
      case 'confirmation-resolved':
        if (pendingConfirm === e.id) pendingConfirm = null;
        break;
      case 'status':
        agentStatus = e.status;
        if (e.status === 'idle' || e.status === 'error') pendingConfirm = null;
        agentBusy = BUSY_STATUSES.has(e.status);
        autoMute(e.status);
        if (e.status === 'idle' || e.status === 'error' || e.status === 'awaiting-user') {
          awaitingReply = false;
          if (state === 'waiting-agent' && !loop) {
            if (activeTrigger === 'wake-word') engage();
            rest();
          }
        }
        break;
      case 'done':
      case 'error':
        agentBusy = false;
        awaitingReply = false;
        pendingConfirm = null;
        if (state === 'waiting-agent' && !loop) rest();
        break;
      default:
        break;
    }
  }

  // ───────────── input ─────────────

  const NOTHING_HEARD = 'Nothing was heard: speak after clicking the microphone, or check the microphone input level.';

  /**
   * Speech check, automatic gain, then STT. Returns the transcript, `''` when the recording holds
   * no speech (nothing was sent, or the recogniser returned noise-text), `null` on failure (error
   * already emitted).
   */
  async function transcribe(chunk: PcmChunk, source: UtteranceInfo['source'], beforeStt?: () => void, stats?: SegmentStats, soft = false): Promise<{ text: string; silent?: true } | null> {
    const s = settings();
    const b = s.roles.stt;
    // `voice.language` is the only source of truth (an old `roles.stt.language` such as "ui" was
    // once sent verbatim, or overrode an explicit "automatic detection").
    const language = resolveVoiceLanguage(s);
    let audioIn = chunk;
    if (opt.speechCheck) {
      // With the isolation's statistics the native side already found clear near voice (RNNoise
      // + the near-voice decision): a one-word reply ("Oui.", "Stop.") only needs the shorter check.
      const a = analyseSpeech(chunk, { short: !!stats && stats.voicedMs > 0 });
      const has = a.hasSpeech || (!!stats && stats.voicedMs >= 60);
      const { chunk: normalised, gainDb } = a.hasSpeech ? normaliseSpeech(chunk, a) : { chunk, gainDb: 0 };
      const { lowLevel: _l, hasSpeech: _h, ...m } = a;
      emit({
        type: 'utterance',
        info: { source, ...m, gainDb, sent: has, ...(language ? { language } : {}), ...(b?.model ? { sttModel: b.model } : {}), ...(stats ? { isolation: stats } : {}) },
      });
      if (!has) return { text: '', silent: true };
      if (a.lowLevel) {
        emit({ type: 'notice', code: 'low-input', message: `The microphone is very quiet (voice at ${Math.round(a.speechDbfs)} dBFS): raise the input volume in the system sound settings.` });
      }
      audioIn = normalised;
    }
    // Near-voice focus: far voices before / after / between the user's words are turned down.
    if (stats && source === 'vad') audioIn = focusNearVoice(audioIn, resolveIsolation(s.voice)).chunk;
    beforeStt?.();
    const ctrl = new AbortController();
    try {
      const r = await withTimeout(
        Promise.resolve().then(() => stt().transcribe(audioIn, { ...(language ? { language } : {}), signal: ctrl.signal })),
        opt.sttTimeoutMs,
        'stt-timeout',
        `Speech recognition did not answer within ${Math.round(opt.sttTimeoutMs / 1000)} s.`,
        ctrl,
      );
      const text = r.text.trim();
      if (isLikelyHallucination(text, language)) {
        emit({ type: 'notice', code: 'noise-transcript', message: `The recogniser returned a typical noise transcript (${text.length} chars): dropped, counted as nothing heard.` });
        if (source === 'vad') emit({ type: 'ignored', reason: 'noise-transcript', text });
        return { text: '', silent: true };
      }
      // A real transcript from the near voice: its level is the user's own voice level.
      if (stats && text) nearVoice.learn(stats, soft);
      if (text) engagedAt = now();
      if (r.language) lastLanguage = r.language;
      return { text };
    } catch (e) {
      emitError(e, 'stt');
      return null;
    }
  }

  /**
   * A task is in progress and nobody asked the user anything: what is heard now must not become
   * an instruction by accident (see `taskSpeech`). A question (`ask_user`) is not "running": the
   * next utterance answers it, as before.
   */
  function taskRunning(): boolean {
    if (pendingQuestion) return false;
    const st = (session.status as string | undefined) ?? agentStatus;
    // just sent: the session has not reported "thinking" yet
    if (awaitingReply && agentBusy && (st === 'idle' || st === undefined)) return true;
    return st === 'thinking' || st === 'acting' || st === 'paused' || st === 'awaiting-confirmation';
  }

  async function stopTask() {
    await stopSpeech();
    await session.stop('voice').catch((e) => emitError(e, 'agent'));
    emit({ type: 'task-command', command: 'stop' });
    awaitingReply = false;
    rest();
  }

  /**
   * Speech heard while a task ran (conversation mode), from the user's near voice (noise and far
   * voices were already dropped by `judgeUtterance`). Commands first: stop ("arrête", "stop",
   * "annule"), pause ("attends", "pause"), resume ("reprends", "continue") when paused, yes / no
   * while a confirmation waits, "coupe le micro". Then, by default (`voice.duringTask: 'steer'`),
   * any other sentence is given to the task as a new instruction — exactly what a typed message
   * does while the agent works (it adapts, or switches to the new request) — shown as a user
   * message and acknowledged in the strip. No keyword is needed. With `duringTask: 'commands'`
   * (the 0.3.0 rule, an option) anything else is shown as ignored. If the task ended while the
   * sentence was being transcribed, it is the next request (never dropped as "busy").
   */
  async function taskSpeech(text: string) {
    emit({ type: 'final', text });
    const st = (session.status as string | undefined) ?? agentStatus;
    const ignore = (reason: 'busy' | 'unclear') => {
      emit({ type: 'ignored', reason, text });
      rest();
    };
    if (conversation && isMuteCommand(text)) {
      await applyMute(true, false);
      emit({ type: 'task-command', command: 'mute' });
      return;
    }
    // The task ended (or asked something) while this was transcribed: it is the next turn.
    if (st === 'idle' || st === 'error' || st === 'awaiting-user' || st === undefined) {
      // a late "stop" / "attends": nothing left to stop, only the voice (if it speaks)
      const late = taskCommand(text, ['stop', 'pause']);
      if (late === 'stop') return void (await stopSpeech(), rest());
      if (late === 'pause') return rest();
      return command(text, true, true);
    }
    if (st === 'awaiting-confirmation' && pendingConfirm) {
      // "oui pour toute la tâche" before "oui": the longer phrase is the answer
      const c = taskCommand(text, ['stop', 'yesTask', 'yes', 'no']);
      if (c === 'stop') return stopTask();
      if (c === 'yes' || c === 'no' || c === 'yesTask') {
        const id = pendingConfirm;
        pendingConfirm = null;
        if (c === 'yesTask') session.confirm(id, true, 'task');
        else session.confirm(id, c === 'yes');
        emit({ type: 'task-command', command: c === 'no' ? 'deny' : 'confirm' });
        return rest();
      }
      return ignore('busy');
    }
    // "mode supervisé" / "passe en pilote automatique" while a task runs: applies to its next actions
    if (spokenAutonomy(text)) return;
    const c: TaskCommand | null = taskCommandIn(text, ['stop', 'pause', 'resume']);
    if (c === 'stop') return stopTask();
    if (c === 'pause') {
      if (st === 'thinking' || st === 'acting') {
        session.pause();
        emit({ type: 'task-command', command: 'pause' });
        return rest();
      }
      return ignore('busy'); // already paused / waiting for a confirmation
    }
    if (c === 'resume') {
      if (st === 'paused') {
        session.resume();
        emit({ type: 'task-command', command: 'resume' });
        awaitingReply = true;
        agentBusy = true;
        setState('waiting-agent');
        return;
      }
      return ignore('busy'); // nothing to resume
    }
    if (settings().voice.duringTask === 'commands') return ignore('busy');
    if (st === 'awaiting-confirmation') return ignore('busy'); // only yes / no / stop answer a confirmation card
    if (!isSteerSentence(text)) return ignore('unclear');
    return steer(text);
  }

  /** A spoken "full autopilot" waits for a spoken yes / no until then (epoch ms). */
  let autonomyAnswerUntil = 0;
  /**
   * "Mode supervisé", "semi-autopilote", "passe en pilote automatique" (any registered language):
   * the host changes the level. Full autopilot is never turned on by one utterance: the host says
   * what it allows and the next spoken yes / no (within 20 s) answers. True when consumed.
   */
  function spokenAutonomy(text: string): boolean {
    const level = autonomyCommand(text);
    if (level) {
      autonomyAnswerUntil = level === 'full' ? now() + 20_000 : 0;
      emit({ type: 'autonomy-command', level });
      rest();
      return true;
    }
    if (autonomyAnswerUntil > now()) {
      const c = taskCommand(text, ['yes', 'no']);
      if (c) {
        autonomyAnswerUntil = 0;
        emit({ type: 'autonomy-answer', yes: c === 'yes' });
        rest();
        return true;
      }
    }
    return false;
  }

  /** A new instruction for the running task, spoken: the session's steering path (like typing). */
  function steer(text: string) {
    lastVia = 'voice';
    awaitingReply = true;
    agentBusy = true;
    emit({ type: 'task-command', command: 'steer' });
    void Promise.resolve()
      .then(() => session.send(text, { via: 'voice' }))
      .catch((e) => emitError(e, 'agent'));
    rest();
  }

  function cancelHeld() {
    if (!held) return;
    if (held.timer) clearTimeout(held.timer);
    clearTimeout(held.safety);
    held = null;
  }

  /** The user is speaking again, or an utterance is queued / being transcribed. */
  const moreSpeech = () => (utt !== null && !utt.ignore) || segPending > 0;

  /** The held request goes out alone (no continuation came). */
  function flushHeld(why: string) {
    const h = held;
    cancelHeld();
    if (!h || !started || !conversation) return;
    emit({ type: 'notice', code: 'continuation', message: `Held request sent alone (${why}).` });
    void command(h.text).catch((e) => emitError(e, 'agent'));
  }

  /**
   * Conversation mode: "Est-ce que tu peux lancer Firefox et…" — the user paused, the VAD cut the
   * sentence. The request is not sent yet: if the user speaks again within the window, the next
   * utterance is joined to it (`command`); otherwise it goes out alone when the window ends (the
   * whole wait: `continuationHoldMs`, at most 1.5 s). If the window ends while the user is speaking
   * again, it waits for that utterance (joined, or sent alone right after if it was not a request).
   */
  function holdRequest(text: string) {
    cancelHeld();
    const h: NonNullable<typeof held> = {
      text,
      expired: false,
      timer: null,
      safety: setTimeout(() => flushHeld('safety limit'), HOLD_SAFETY_MS),
    };
    h.timer = setTimeout(() => {
      h.timer = null;
      if (held !== h) return;
      if (moreSpeech()) {
        h.expired = true;
        return;
      }
      flushHeld(`no continuation within ${opt.continuationHoldMs} ms`);
    }, opt.continuationHoldMs);
    held = h;
    emit({ type: 'notice', code: 'continuation', message: `Request sounds unfinished: waiting up to ${opt.continuationHoldMs} ms for its continuation.` });
  }

  /** After each VAD segment: a held request whose window passed meanwhile goes out now. */
  function afterSegment() {
    if (held && held.expired && !moreSpeech()) flushHeld('the next utterance was not a continuation');
  }

  /**
   * An utterance as a request. `canHold` (conversation mode, VAD utterances): a new request that
   * sounds unfinished is held for its continuation (`holdRequest`); one held before is joined.
   */
  async function command(text: string, final = false, canHold = false) {
    if (held) {
      const first = held.text;
      cancelHeld();
      if (!isStopCommand(text)) {
        text = joinUtterances(first, text);
        emit({ type: 'notice', code: 'continuation', message: 'Held request joined with its continuation (one request).' });
      }
    }
    const hold =
      canHold && conversation && opt.continuationHoldMs > 0 && !pendingQuestion && !taskRunning() && !isStopCommand(text) && looksUnfinished(text);
    if (hold) return holdRequest(text);
    if (!final) emit({ type: 'final', text });
    // Autonomy commands, and the spoken yes / no that full autopilot waits for: never a request.
    if (spokenAutonomy(text)) return;
    // "attends" / "pause" said while the agent works (tap-to-talk, wake word).
    if (agentBusy && (session.status === 'thinking' || session.status === 'acting') && taskCommand(text, ['pause']) === 'pause') {
      session.pause();
      emit({ type: 'task-command', command: 'pause' });
      return rest();
    }
    // A task paused because the user took the mouse: "reprends" / "continue" resumes it.
    if (session.status === 'paused' && isResumeCommand(text)) {
      session.resume();
      awaitingReply = true;
      agentBusy = true;
      setState('waiting-agent');
      return;
    }
    if (isStopCommand(text)) {
      await stopSpeech();
      if (agentBusy) await session.stop('voice').catch((e) => emitError(e, 'agent'));
      awaitingReply = false;
      rest();
      return;
    }
    try {
      if (pendingQuestion) {
        const id = pendingQuestion;
        pendingQuestion = null;
        lastVia = 'voice';
        session.answer(id, text, { via: 'voice' });
        awaitingReply = true;
        agentBusy = true;
        setState('waiting-agent');
        return;
      }
      lastVia = 'voice';
      awaitingReply = true;
      agentBusy = true;
      setState('waiting-agent');
      // Not awaited: `send` resolves when the whole TASK ends. Awaiting it held every later
      // utterance in the queue until then — a spoken "arrête" could not stop anything, and what
      // was said during the task became a new request the moment the task ended.
      void Promise.resolve()
        .then(() => session.send(text, { via: 'voice' }))
        .catch((e) => {
          awaitingReply = false;
          agentBusy = false;
          emitError(e, 'agent');
          rest();
        });
    } catch (e) {
      awaitingReply = false;
      agentBusy = false;
      emitError(e, 'agent');
      rest();
    }
  }

  /** Explicit turn (push-to-talk, tap): transcribe and send, reporting an empty transcript. */
  async function transcribeAndSend(chunk: PcmChunk, source: 'tap' | 'ptt') {
    setState('transcribing');
    const r = await transcribe(chunk, source);
    if (!started) return;
    if (r === null) return rest();
    if (r.silent) {
      // No voice in the recording (or the recogniser returned noise-text): nothing is sent.
      emitError(new VoiceError('no-speech', NOTHING_HEARD));
      return rest();
    }
    if (!r.text) {
      emitError(new VoiceError('empty-transcript', 'Speech was recorded but no words were recognised.'));
      return rest();
    }
    await command(r.text);
  }

  async function processSegment(seg: SpeechSegment, u: Utterance) {
    if (!started || u.ignore) return;
    // Muted: the capture is closed; a late event of the closing capture is never a turn.
    if (conversation && micMuted) return;
    if (u.bargeIn && seg.durationMs < opt.falseStartMs) return rest();
    if (u.wakeCheck) {
      const text = (await transcribe(seg.audio, 'vad'))?.text;
      if (!started || !text) return;
      const m = matchWakePhrase(text, settings().voice.wakePhrase);
      if (!m) return;
      emit({ type: 'wake', phrase: m.matched });
      deps.earcons?.wake?.();
      if (m.rest) return command(m.rest);
      engage();
      return setState('armed');
    }
    deps.earcons?.listenStop?.();
    // Voice isolation: only the user's near voice goes further (see judge.ts: level against the
    // user's own range, voice probability, SNR, duration, isolation in time; no doubt zone while a
    // task runs — noise must never steer a task).
    const running = taskRunning();
    const commandsOnly = running && settings().voice.duringTask === 'commands';
    const level = resolveIsolation(settings().voice);
    const ctx = {
      command: commandsOnly,
      busy: running,
      isolated: u.isolated === true,
      // a conversation is going on: a turn accepted or an answer spoken lately (entering the mode is not enough)
      engaged: now() - engagedAt <= 180_000,
    };
    const g = judgeUtterance(seg.stats, level, nearVoice, ctx);
    const tag = running && g.ok === false && g.why !== 'far' ? ' (a task runs)' : '';
    if (!g.ok) {
      nearVoice.noteRejected(seg.stats ?? { voiceDbfs: -100 }, g);
      emit({ type: 'ignored', reason: 'far-voice', detail: `${seg.durationMs} ms, ${g.why}: ${g.detail}${g.userLike ? ' (user-like)' : ''}${tag}` });
      lastOtherVoiceAt = now();
      return rest();
    }
    if (g.doubt) emit({ type: 'notice', code: 'adapted', message: `Soft voice accepted as the user's: ${seg.durationMs} ms, ${g.detail ?? ''}` });
    // While a task runs only a short command can act on it ('commands' option): a long utterance is not even sent.
    if (commandsOnly && seg.durationMs > opt.maxCommandMs) {
      emit({ type: 'ignored', reason: 'busy', detail: `${seg.durationMs} ms > ${opt.maxCommandMs} ms while a task runs: not a command, not transcribed` });
      return rest();
    }
    const gen = convGen;
    // "Transcribing" only once the segment is known to hold a voice (noise is dropped silently).
    let text = (
      await transcribe(seg.audio, 'vad', running ? undefined : () => setState('transcribing'), seg.stats, g.ok && g.doubt === true)
    )?.text;
    if (!started) return;
    if (gen !== convGen) return rest(); // the conversation was left meanwhile: drop it
    // Hands-free: noise that transcribes to nothing is not worth an error message.
    if (!text) return rest();
    // Heard while a task ran: a command, a new instruction for it, or — the task ended meanwhile —
    // the next request (taskSpeech decides on the status at the time of the transcript).
    if (running || taskRunning()) return taskSpeech(text);
    // "Coupe le micro" between tasks.
    if (conversation && isMuteCommand(text)) {
      emit({ type: 'final', text });
      await applyMute(true, false);
      emit({ type: 'task-command', command: 'mute' });
      return;
    }
    if (activeTrigger === 'wake-word') {
      const m = matchWakePhrase(text, settings().voice.wakePhrase);
      if (m && text.slice(0, text.indexOf(m.matched)).trim() === '') {
        emit({ type: 'wake', phrase: m.matched });
        text = m.rest;
        if (!text) {
          engage();
          return setState('armed');
        }
      }
    }
    await command(text, false, true);
  }

  async function doBargeIn() {
    await stopSpeech();
    emit({ type: 'barge-in' });
  }

  // ───────────── tap-to-talk ─────────────

  function clearTurn(t: Turn) {
    for (const x of t.timers.splice(0)) clearTimeout(x);
  }

  function beginTurn() {
    if (!started || turn || pttActive) return;
    if (speaking()) void doBargeIn();
    const s = settings();
    const t: Turn = { chunks: [], heard: false, inSpeech: false, gotAudio: false, finishing: false, timers: [], ready: Promise.resolve() };
    turn = t;
    setState('listening');
    deps.earcons?.listenStart?.();
    t.ready = audio
      .startCapture({
        vad: true,
        raw: true,
        endOfSpeechMs: s.voice.endOfSpeechMs,
        isolation: (seenIsolation = resolveIsolation(s.voice)),
        ...(s.voice.inputDeviceId ? { deviceId: s.voice.inputDeviceId } : {}),
      })
      .then(() => {
        captureOn = true;
        if (turn !== t) return;
        t.timers.push(
          setTimeout(() => {
            if (turn === t && !t.gotAudio) void abortTurn(t, new VoiceError('no-audio', 'The microphone delivers no sound.'));
          }, opt.noAudioMs),
          setTimeout(() => noSpeechCheck(t), opt.noSpeechMs),
          setTimeout(() => {
            if (turn === t) void finishTurn(t, null);
          }, opt.maxTurnMs),
        );
      })
      .catch((e) => {
        if (turn === t) {
          clearTurn(t);
          turn = null;
          emitError(e, captureErrorCode(e));
          rest();
        }
        throw e;
      });
    t.ready.catch(() => undefined);
  }

  /**
   * `noSpeechMs` after the start of a tap-to-talk turn without a usable end of speech: still
   * talking (VAD in speech) → keep listening (the max duration still applies); the recording holds
   * a voice the VAD missed (very quiet microphone) → transcribe it; otherwise "nothing heard".
   */
  function noSpeechCheck(t: Turn) {
    if (turn !== t || t.finishing) return;
    // The VAD is inside an utterance (speech, or a noise burst it cannot tell apart): look again
    // shortly. Only a voiced utterance ends the turn (onSpeechEnd); the max duration still applies.
    if (t.inSpeech) {
      t.timers.push(setTimeout(() => noSpeechCheck(t), 1000));
      return;
    }
    if (opt.speechCheck) {
      const rec = concatChunks(t.chunks);
      if (rec && analyseSpeech(rec).hasSpeech) return void finishTurn(t, null);
      return void abortTurn(t, new VoiceError('no-speech', NOTHING_HEARD));
    }
    if (!t.heard) void abortTurn(t, new VoiceError('no-speech', NOTHING_HEARD));
  }

  async function abortTurn(t: Turn, err: VoiceError) {
    if (turn !== t || t.finishing) return;
    t.finishing = true;
    clearTurn(t);
    deps.earcons?.listenStop?.();
    turn = null;
    if (captureOn) {
      captureOn = false;
      await audio.stopCapture().catch(() => undefined);
    }
    emitError(err);
    rest();
  }

  /** Ends the turn: `seg` = the VAD's utterance, `null` = what was recorded so far. */
  function finishTurn(t: Turn, seg: PcmChunk | null): Promise<void> {
    if (turn !== t || t.finishing) return segChain;
    t.finishing = true;
    clearTurn(t);
    deps.earcons?.listenStop?.();
    segChain = segChain
      .then(async () => {
        try {
          await t.ready;
        } catch {
          return;
        }
        if (captureOn) {
          captureOn = false;
          await audio.stopCapture().catch((e) => emitError(e, 'device'));
        }
        if (!seg && opt.pttTailMs) await sleep(opt.pttTailMs);
        if (turn === t) turn = null;
        if (!started) return;
        const chunk = seg ?? concatChunks(t.chunks);
        if (!chunk || chunkDurationMs(chunk) < opt.minPttMs) {
          emitError(t.gotAudio || chunk ? new VoiceError('too-short', 'Nothing was recorded: speak after the tone, then tap again (or wait).') : new VoiceError('no-audio', 'The microphone delivers no sound.'));
          return rest();
        }
        await transcribeAndSend(chunk, 'tap');
      })
      .catch((e) => emitError(e));
    return segChain;
  }

  // ───────────── VAD events ─────────────

  function onSpeechStart() {
    if (turn) {
      turn.heard = true;
      turn.inSpeech = true;
      return;
    }
    if (!started || pttActive || activeTrigger === 'push-to-talk') return;
    uttStartedAt = now();
    if (wakeTimer) {
      clearTimeout(wakeTimer);
      wakeTimer = null;
    }
    if (speaking()) {
      if (settings().voice.bargeIn) {
        utt = { bargeIn: true, ignore: false, wakeCheck: false };
        setState('listening');
        void doBargeIn();
      } else {
        utt = { bargeIn: false, ignore: true, wakeCheck: false };
      }
      return;
    }
    if (activeTrigger === 'wake-word' && !engaged()) {
      utt = { bargeIn: false, ignore: false, wakeCheck: true };
      return;
    }
    utt = { bargeIn: false, ignore: false, wakeCheck: false };
    // While a task runs the panel keeps showing the task: a sound is not a new turn (yet).
    if (taskRunning()) return;
    setState('listening');
    deps.earcons?.listenStart?.();
  }

  function onSpeechEnd(seg: SpeechSegment) {
    if (turn) {
      turn.inSpeech = false;
      // A click, a breath or a noise burst must not end the turn before the user has spoken: only
      // an utterance that holds a voice ends it (else keep listening; the no-speech check and the
      // max duration still apply).
      if (!turn.finishing && seg.durationMs >= MIN_SEGMENT_MS && (!opt.speechCheck || analyseSpeech(seg.audio).hasSpeech)) {
        turn.heard = true;
        void finishTurn(turn, seg.audio);
      }
      return;
    }
    if (!started || activeTrigger === 'push-to-talk') return;
    const u = utt ?? { bargeIn: false, ignore: speaking() && !settings().voice.bargeIn, wakeCheck: activeTrigger === 'wake-word' && !engaged() };
    utt = null;
    // "Alone" (judge.ts, the doubt zone): the microphone has been listening for a while, no other
    // utterance ended and nothing voice-like was reported in the 1.2 s before this one started.
    const t = now();
    const startedAt = uttStartedAt || t - seg.durationMs;
    uttStartedAt = 0;
    u.isolated =
      listeningSince > 0 &&
      listeningSince <= startedAt - 1700 &&
      startedAt - 500 - Math.max(lastOtherVoiceAt, lastSegEndAt) >= 1200 &&
      !voiceTimes.some((v) => v >= startedAt - 1700 && v < startedAt - 500);
    lastSegEndAt = t;
    segPending++;
    segChain = segChain
      .then(() => processSegment(seg, u))
      .catch((e) => emitError(e))
      .then(() => {
        segPending--;
        afterSegment();
      });
  }

  function sawFrames() {
    framesSeen = true;
    if (turn) turn.gotAudio = true;
  }

  /**
   * The trigger in effect: the conversation mode listens hands-free; outside it, the hands-free
   * trigger only means "enter the conversation mode by itself", so the mic button taps to talk.
   */
  function effectiveTrigger(s: Settings): VoiceTrigger {
    if (conversation) return 'hands-free';
    return s.voice.trigger === 'hands-free' ? 'push-to-talk' : s.voice.trigger;
  }

  function captureKey(s: Settings) {
    // Without a live `setIsolation` a new strictness needs a new capture.
    const iso = audio.setIsolation ? '' : resolveIsolation(s.voice);
    return JSON.stringify([effectiveTrigger(s), s.voice.inputDeviceId ?? '', s.voice.endOfSpeechMs, iso]);
  }

  function clearNoAudio() {
    if (noAudioTimer) clearTimeout(noAudioTimer);
    noAudioTimer = null;
  }

  async function configure() {
    const s = settings();
    activeTrigger = effectiveTrigger(s);
    activeCaptureKey = captureKey(s);
    engagedUntil = 0;
    await syncCapture(true);
    rest();
  }

  const emitConversation = (reason?: 'user' | 'errors' | 'disabled' | 'device') =>
    emit({ type: 'conversation', active: conversation, muted: micMuted, ...(reason ? { reason } : {}), ...(micMuted && autoMuted ? { autoMuted: true } : {}) });

  async function enterConversation(origin: 'trigger' | 'user') {
    if (conversation) return;
    conversation = true;
    convOrigin = origin;
    // "Micro coupé" is a setting: entering the mode again keeps the microphone as the user left it.
    micMuted = settings().voice.micMuted === true;
    autoMuted = false;
    duplexPaused = false;
    convErrors = 0;
    utt = null;
    if (turn) {
      // A tap-to-talk turn in progress becomes the first conversation turn's microphone: end it
      // without sending, the conversation capture takes over.
      clearTurn(turn);
      turn = null;
      if (captureOn) {
        captureOn = false;
        await audio.stopCapture().catch(() => undefined);
      }
    }
    emitConversation();
    try {
      await configure();
    } catch (e) {
      emitError(e, captureErrorCode(e));
      await leaveConversation('device');
    }
  }

  async function leaveConversation(reason: 'user' | 'errors' | 'disabled' | 'device') {
    if (!conversation) return;
    conversation = false;
    convGen++;
    cancelHeld(); // a request held for its continuation is dropped with the mode
    micMuted = false;
    duplexPaused = false;
    if (resumeTimer) clearTimeout(resumeTimer);
    resumeTimer = null;
    utt = null;
    // Later answers of the task in flight are not spoken any more (text in the panel only).
    lastVia = undefined;
    await stopSpeech();
    if (reason === 'errors') {
      emit({ type: 'error', code: 'conversation-stopped', message: 'The voice conversation stopped after several failures in a row.' });
    }
    emitConversation(reason);
    if (!started) return;
    try {
      await configure();
    } catch (e) {
      emitError(e, captureErrorCode(e));
    }
  }

  function subscribe() {
    subs.push(
      audio.onSpeechStart(onSpeechStart),
      audio.onSpeechEnd(onSpeechEnd),
      audio.onLevel((level) => {
        sawFrames();
        if (started) emit({ type: 'level', level });
      }),
      audio.onRawAudio((c) => {
        sawFrames();
        if (collecting) pttChunks.push(c);
        if (turn && !turn.finishing) turn.chunks.push(c);
      }),
    );
    if (audio.onActivity) {
      subs.push(
        audio.onActivity((activity) => {
          // A voice-like sound outside an utterance (a TV, people talking, sub-threshold speech):
          // the next utterance is not "alone" (see judge.ts, the doubt zone).
          if (!utt && activity.voice >= 0.5 && activity.levelDbfs >= activity.noiseDbfs + 10) {
            const t = now();
            voiceTimes.push(t);
            while (voiceTimes.length && voiceTimes[0]! < t - 4000) voiceTimes.shift();
          }
          if (started) emit({ type: 'activity', activity });
        }),
      );
    }
    if (audio.onError) {
      subs.push(
        audio.onError((message) => {
          if (turn) void abortTurn(turn, new VoiceError('device', message));
          else if (captureOn || pttActive) {
            emitError(new VoiceError('device', message));
            // The conversation cannot go on without its microphone: leave it clearly.
            if (conversation) void leaveConversation('device');
          }
        }),
      );
    }
    if (deps.onSettingsChange) subs.push(deps.onSettingsChange(() => void api.refresh()));
  }

  // Always on: playback-idle (also for say() while off) and the agent session.
  audio.onPlaybackIdle(() => {
    if (audioOut) convErrors = 0; // an answer was heard: the loop works
    audioOut = false;
    queuedUntil = 0;
    if (!loop && !pending.length) leaveSpeaking();
  });
  session.on(onAgent);

  async function startNow() {
    const s = settings();
    if (!s.voice.enabled) return emitError(new VoiceError('voice-disabled', 'Voice is turned off. Enable it in Settings → Voice.'));
    if (s.voice.engine === 'realtime') return emitError(new RealtimeNotImplementedError(), 'realtime-unavailable');
    started = true;
    seenTrigger = s.voice.trigger;
    subscribe();
    if (s.voice.trigger === 'hands-free') {
      // The hands-free trigger is the conversation mode, entered by itself.
      conversation = true;
      convOrigin = 'trigger';
      micMuted = s.voice.micMuted === true;
      duplexPaused = false;
      convErrors = 0;
      emitConversation();
    }
    try {
      await configure();
    } catch (e) {
      emitError(e, captureErrorCode(e));
      await api.stop();
    }
  }

  const api: VoiceControllerApi = {
    get state() {
      return state;
    },

    async start() {
      // Already starting (the panel's own start-up): wait for it, so the caller sees the final
      // state ('idle') instead of 'off' — an early mic click / `voiceToggle` is handled once, then.
      if (starting) return starting;
      if (started) return;
      starting = startNow().finally(() => {
        starting = null;
      });
      return starting;
    },

    get conversation() {
      return conversation;
    },
    get muted() {
      return micMuted;
    },

    async startConversation() {
      if (!started) await api.start();
      else if (starting) await starting;
      if (!started) return; // disabled / realtime / no microphone: the error is already emitted
      await enterConversation('user');
    },

    async stopConversation() {
      await leaveConversation('user');
    },

    async setMuted(m: boolean) {
      await applyMute(m, false);
    },

    async stop() {
      const wasStarted = started;
      if (conversation) {
        conversation = false;
        convGen++;
        micMuted = false;
        duplexPaused = false;
        if (resumeTimer) clearTimeout(resumeTimer);
        resumeTimer = null;
        emitConversation('disabled');
      }
      started = false;
      cancelHeld();
      pttActive = false;
      collecting = false;
      utt = null;
      if (turn) {
        clearTurn(turn);
        turn = null;
      }
      clearNoAudio();
      if (wakeTimer) clearTimeout(wakeTimer);
      wakeTimer = null;
      for (const u of subs.splice(0)) u();
      await stopSpeech();
      if (captureOn) {
        captureOn = false;
        await audio.stopCapture().catch(() => {});
      }
      activeTrigger = null;
      if (wasStarted || state !== 'off') setState('off');
    },

    async refresh() {
      if (!started) return;
      const s = settings();
      if (!s.voice.enabled || s.voice.engine === 'realtime') return api.stop();
      // The hands-free trigger was just chosen (enter the mode) / given up (leave the mode it opened).
      if (s.voice.trigger !== seenTrigger) {
        const was = seenTrigger;
        seenTrigger = s.voice.trigger;
        if (s.voice.trigger === 'hands-free' && !conversation) return enterConversation('trigger');
        if (was === 'hands-free' && conversation && convOrigin === 'trigger') return leaveConversation('user');
      }
      // Spoken answers turned off (the strip's speaker button): the answer playing stops at once,
      // the rest of it stays in the panel as text.
      const aloud = s.voice.replyAloud !== false;
      if (aloud !== seenReplyAloud) {
        seenReplyAloud = aloud;
        if (!aloud && conversation && (speaking() || pending.length)) {
          await stopSpeech();
          rest();
        }
      }
      // Voice isolation: applied live to the running capture (no restart).
      const iso = resolveIsolation(s.voice);
      if (iso !== seenIsolation && audio.setIsolation) {
        seenIsolation = iso;
        await audio.setIsolation(iso).catch(() => undefined);
      }
      if (captureKey(s) === activeCaptureKey) return;
      if (state === 'listening' || state === 'transcribing' || turn) return; // re-checked by the next refresh
      try {
        await configure();
      } catch (e) {
        emitError(e, captureErrorCode(e));
        await api.stop();
      }
    },

    pttDown() {
      if (!started || pttActive || turn || activeTrigger !== 'push-to-talk') return;
      if (speaking()) void doBargeIn();
      pttActive = true;
      collecting = true;
      pttChunks = [];
      framesSeen = false;
      setState('listening');
      deps.earcons?.listenStart?.();
      const s = settings();
      pttStart = audio
        .startCapture({ vad: false, raw: true, ...(s.voice.inputDeviceId ? { deviceId: s.voice.inputDeviceId } : {}) })
        .then(() => {
          captureOn = true;
        })
        .catch((e) => {
          emitError(e, captureErrorCode(e));
          pttActive = false;
          collecting = false;
          rest();
          throw e;
        });
      pttStart.catch(() => undefined);
    },

    pttUp() {
      if (!pttActive) return;
      pttActive = false;
      deps.earcons?.listenStop?.();
      segChain = segChain
        .then(async () => {
          try {
            await pttStart;
          } catch {
            return;
          }
          captureOn = false;
          await audio.stopCapture().catch((e) => emitError(e, 'device'));
          if (opt.pttTailMs) await sleep(opt.pttTailMs);
          collecting = false;
          const chunk = concatChunks(pttChunks);
          pttChunks = [];
          if (!started) return;
          if (!chunk || chunkDurationMs(chunk) < opt.minPttMs) {
            emitError(
              chunk || framesSeen
                ? new VoiceError('too-short', 'The push-to-talk key was released before anything was recorded: hold it while you speak, or click the microphone once.')
                : new VoiceError('no-audio', 'The microphone delivers no sound.'),
            );
            return rest();
          }
          await transcribeAndSend(chunk, 'ptt');
        })
        .catch((e) => emitError(e));
    },

    toggleListen() {
      if (!started) return;
      if (conversation) {
        // While the answer plays: interrupt it and listen now. Otherwise: mute / unmute.
        if (speaking() || duplexPaused) {
          void doBargeIn().then(() => rest());
          return;
        }
        void api.setMuted?.(!micMuted);
        return;
      }
      if (turn) {
        if (!turn.finishing) void finishTurn(turn, null);
        return;
      }
      if (pttActive) return api.pttUp();
      if (activeTrigger === 'wake-word') {
        // Skip the wake phrase: the next utterance is a command.
        if (speaking()) void doBargeIn();
        engage();
        return setState('armed');
      }
      if (activeTrigger === 'hands-free') return; // always listening; the UI stops it with stop()
      if (state === 'transcribing') return;
      beginTurn();
    },

    async say(text: string) {
      const sentences = splitSentences(text);
      if (!sentences.length) return;
      const done = new Promise<void>((r) => idleWaiters.push(r));
      enqueueSpeech(sentences);
      await done;
    },

    async interrupt() {
      await stopSpeech();
      rest();
    },

    on(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  return api;
}
