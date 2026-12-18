/**
 * "Test" action of the speech roles (Settings -> Models): a tiny real call through the very engines the
 * voice controller uses (`createTtsEngine` / `createSttEngine`), so a green test means a green conversation.
 *
 *  - tts: synthesises a two-word sentence with the configured provider/model/voice, counts the audio that
 *    comes back (bytes, duration) and does NOT play it (the Voice page has the audible test).
 *  - stt: transcribes a bundled 0.65 s spoken sample ("Hello world") with the configured provider/model.
 *
 * Failures are the classified, user-presentable errors of the engines (`RoleTestResult.error`).
 */
import type { ModelBinding, SttBinding, TtsBinding } from '../contracts/settings';
import type { PcmChunk } from '../contracts/platform';
import { classifyError, LlmError } from '../llm/errors';
import type { RoleTestResult } from '../llm/router';
import { getPreset } from '../llm/presets';
import { createSttEngine, createTtsEngine, type VoiceEngineDeps } from './engines';
import { chunkBytes } from './pcm';
import { STT_SAMPLE_PCM_BASE64, STT_SAMPLE_RATE, STT_SAMPLE_TEXT } from './stt-sample';

export const TTS_TEST_PHRASE = 'It works';
const TEST_TIMEOUT_MS = 45_000;

export interface SpeechRoleTestOptions {
  /** Sentence to synthesise (tts). Default `TTS_TEST_PHRASE`. */
  phrase?: string;
  /** Language hint for multilingual voices (tts). */
  language?: string;
  /** Replaces the bundled sample (stt); tests only. */
  sample?: PcmChunk;
  timeoutMs?: number;
  now?: () => number;
}

export type SpeechRole = 'stt' | 'tts' | 'realtime';

/** The bundled spoken sample, as the engines receive it. */
export function sttTestSample(): PcmChunk {
  return { sampleRate: STT_SAMPLE_RATE, dataBase64: STT_SAMPLE_PCM_BASE64 };
}

/** `true` when a transcript is the bundled sentence (punctuation and case ignored). */
export function matchesSttSample(transcript: string): boolean {
  return transcript.toLowerCase().replace(/[^a-z]/g, '') === STT_SAMPLE_TEXT.replace(/[^a-z]/g, '');
}

export async function testSpeechRole(
  role: SpeechRole,
  binding: ModelBinding & { voice?: string; speed?: number; language?: string },
  deps: VoiceEngineDeps,
  opts: SpeechRoleTestOptions = {},
): Promise<RoleTestResult> {
  if (role === 'realtime') return { ok: false, deferred: 'voice' };
  const now = opts.now ?? Date.now;
  const cfg = deps.getProviders().find((p) => p.id === binding.providerId);
  const ctx = { providerId: binding.providerId, model: binding.model, ...(cfg ? { providerLabel: cfg.label || getPreset(cfg.kind)?.label || cfg.id } : {}) };
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, opts.timeoutMs ?? TEST_TIMEOUT_MS);
  const t0 = now();
  const fail = (e: unknown): RoleTestResult => {
    const err = timedOut
      ? new LlmError({ code: 'timeout', providerId: binding.providerId, message: `${ctx.providerLabel ?? 'The provider'} did not answer in time. Try again.` })
      : classifyError(e, ctx);
    const out: RoleTestResult = { ok: false, error: { code: err.code, message: err.message } };
    if (err.detail) out.error!.detail = err.detail;
    return out;
  };
  try {
    if (role === 'tts') {
      const engine = createTtsEngine(binding as TtsBinding, deps);
      let bytes = 0;
      let samples = 0;
      let audioMs = 0;
      for await (const chunk of engine.synthesize(opts.phrase ?? TTS_TEST_PHRASE, {
        signal: ctrl.signal,
        ...(binding.voice ? { voice: binding.voice } : {}),
        ...(binding.speed ? { speed: binding.speed } : {}),
        ...(opts.language ? { language: opts.language } : {}),
      })) {
        const c = chunkBytes(chunk);
        bytes += c.bytes.length;
        samples += c.bytes.length / 2;
        if (c.sampleRate > 0) audioMs += (c.bytes.length / 2 / c.sampleRate) * 1000;
      }
      if (timedOut) return fail(undefined);
      if (!bytes || !samples) return { ok: false, error: { code: 'empty-audio', message: `${ctx.providerLabel ?? 'The provider'} answered but sent no audio.` } };
      return { ok: true, latencyMs: Math.max(0, now() - t0), audioBytes: bytes, audioMs: Math.round(audioMs) };
    }
    const engine = createSttEngine(binding as SttBinding, deps);
    // The sample is English: force it, whatever language the user's role is set to.
    const r = await engine.transcribe(opts.sample ?? sttTestSample(), { language: 'en', signal: ctrl.signal });
    const transcript = r.text.trim();
    if (!transcript) return { ok: false, error: { code: 'empty-transcript', message: `${ctx.providerLabel ?? 'The provider'} answered with an empty transcript.` } };
    return { ok: true, latencyMs: Math.max(0, now() - t0), transcript };
  } catch (e) {
    return fail(e);
  } finally {
    clearTimeout(timer);
  }
}
