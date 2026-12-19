import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentSession, AgentStatus, SendOptions } from '../../src/contracts/agent';
import type { PcmChunk } from '../../src/contracts/platform';
import type { Settings, VoiceSettings } from '../../src/contracts/settings';
import type { SttEngine, TtsEngine, VoiceEvent } from '../../src/contracts/voice';
import { parseSettings } from '../../src/settings';
import { ScriptableFakeAudio, silentPcm } from '../../src/testing/fake-audio';
import { makeTestSettings } from '../../src/testing/settings-fixture';
import {
  analyseSpeech,
  bytesToInt16,
  chunkBytes,
  createSttEngine,
  createVoiceController,
  isLikelyHallucination,
  isResumeCommand,
  iso639,
  languageOption,
  normaliseSpeech,
  parseWav,
  pcmChunkFromInt16,
  resolveVoiceLanguage,
  systemSpeechLanguage,
} from '../../src/voice/index';

/** French speech (OpenAI TTS "Combien font douze plus trente ?", 24 kHz mono), as the native layer delivers it. */
const fixture = (() => {
  const w = parseWav(new Uint8Array(readFileSync(new URL('../../../../e2e/fixtures/fr-calcul.wav', import.meta.url))));
  return { samples: bytesToInt16(w.data), rate: w.sampleRate };
})();

function rng(seed: number) {
  let x = seed;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 4294967296 - 0.5;
  };
}

/** Fixture × gain (dB) + white noise (dBFS RMS), with `padMs` of noise before and after. */
function speech(gainDb: number, noiseDb: number, padMs = 400): PcmChunk {
  const { samples, rate } = fixture;
  const pad = Math.round((rate * padMs) / 1000);
  const g = 10 ** (gainDb / 20);
  const nAmp = noiseDb <= -120 ? 0 : 10 ** (noiseDb / 20) * Math.sqrt(12) * 32768;
  const r = rng(3);
  const out = new Int16Array(samples.length + 2 * pad);
  for (let i = 0; i < out.length; i++) {
    const s = i >= pad && i - pad < samples.length ? samples[i - pad]! * g : 0;
    out[i] = Math.max(-32768, Math.min(32767, Math.round(s + nAmp * r())));
  }
  return pcmChunkFromInt16(out, rate);
}
function noise(ms: number, noiseDb: number, rate = 16000): PcmChunk {
  const r = rng(9);
  const amp = 10 ** (noiseDb / 20) * Math.sqrt(12) * 32768;
  return pcmChunkFromInt16(Int16Array.from({ length: Math.round((rate * ms) / 1000) }, () => Math.round(amp * r())), rate);
}

describe('speech analysis and automatic gain', () => {
  it('normal laptop speech: voice found, no gain needed beyond the target, not low', () => {
    const a = analyseSpeech(speech(-6, -45));
    expect(a.hasSpeech).toBe(true);
    expect(a.lowLevel).toBe(false);
    expect(a.speechDbfs).toBeGreaterThan(-35);
    expect(a.activeMs).toBeGreaterThan(600);
  });

  it('a microphone 34 dB too quiet (27 % input volume): voice still found, flagged low, gained back to ≈ -20 dBFS', () => {
    const quiet = speech(-34, -78);
    const a = analyseSpeech(quiet);
    expect(a.hasSpeech).toBe(true);
    expect(a.lowLevel).toBe(true);
    expect(a.speechDbfs).toBeLessThan(-50);
    const { chunk, gainDb } = normaliseSpeech(quiet, a);
    expect(gainDb).toBeGreaterThan(25);
    const b = analyseSpeech(chunk);
    expect(b.speechDbfs).toBeGreaterThan(-24);
    expect(b.speechDbfs).toBeLessThan(-16);
    expect(b.peakDbfs).toBeLessThanOrEqual(-0.9);
    expect(chunkBytes(chunk).sampleRate).toBe(fixture.rate);
  });

  it('noise only, silence and a click are not speech', () => {
    expect(analyseSpeech(noise(5000, -50)).hasSpeech).toBe(false);
    expect(analyseSpeech(noise(5000, -36)).hasSpeech).toBe(false); // the user's measured room level
    expect(analyseSpeech(silentPcm(3000)).hasSpeech).toBe(false);
    const click = new Int16Array(16000);
    for (let i = 8000; i < 8000 + 800; i++) click[i] = i % 2 ? 12000 : -12000; // 50 ms burst
    expect(analyseSpeech(pcmChunkFromInt16(click, 16000)).hasSpeech).toBe(false);
  });

  it('the measured room (-38 dBFS with -22 dBFS bursts) is not speech, although an energy VAD cuts an utterance per burst', () => {
    const r = rng(4);
    const rate = 16000;
    const out = new Int16Array(rate * 4);
    for (let i = 0; i < out.length; i++) {
      const inBurst = i % (rate * 1.2) > rate * 0.9; // 300 ms burst every 1.2 s
      const amp = (inBurst ? 10 ** (-22 / 20) : 10 ** (-38 / 20)) * Math.sqrt(12) * 32768;
      out[i] = Math.round(amp * r());
    }
    const a = analyseSpeech(pcmChunkFromInt16(out, rate));
    expect(a.activeMs).toBeGreaterThan(600); // loud enough to look like speech by level
    expect(a.voicedMs).toBeLessThan(100);
    expect(a.hasSpeech).toBe(false);
    // speech over the same room is still found
    expect(analyseSpeech(speech(-6, -40)).hasSpeech).toBe(true);
  });

  it("the user's first take of 17/12: a cold-start transient (340 ms at full scale, then a decaying offset) before the voice is ignored", () => {
    // Shape measured on the user's laptop microphone (crates/od-audio/src/condition.rs).
    const voice = speech(-6, -45, 200);
    const { samples: v, rate } = (() => {
      const { bytes, sampleRate } = chunkBytes(voice);
      return { samples: bytesToInt16(bytes), rate: sampleRate };
    })();
    const sat = Math.round(rate * 0.34);
    const decay = Math.round(rate * 1.0);
    const r = rng(5);
    const out = new Int16Array(sat + decay + v.length);
    for (let i = 0; i < sat; i++) out[i] = 32767;
    for (let i = 0; i < decay; i++) out[sat + i] = Math.round(0.95 * Math.exp(-i / (0.19 * rate)) * 32767 + 10 ** (-45 / 20) * Math.sqrt(12) * 32768 * r());
    out.set(v, sat + decay);
    const take = pcmChunkFromInt16(out, rate);
    const clean = analyseSpeech(voice);
    const a = analyseSpeech(take);
    expect(a.clippedMs).toBeGreaterThanOrEqual(320);
    expect(a.hasSpeech).toBe(true);
    // the voice is measured as the voice, not as the transient (was "-2.2 dBFS" in the user's log)
    expect(Math.abs(a.speechDbfs - clean.speechDbfs)).toBeLessThan(3);
    expect(a.noiseDbfs).toBeLessThan(-35);
    // what goes to the recogniser: no full-scale stretch, no offset
    const { chunk } = normaliseSpeech(take, a);
    const b = analyseSpeech(chunk);
    expect(b.clippedMs).toBe(0);
    const s = bytesToInt16(chunkBytes(chunk).bytes);
    let head = 0;
    for (let i = 0; i < sat + decay; i++) head = Math.max(head, Math.abs(s[i]!));
    // (the native conditioner removes it completely; this safety net leaves a short residue)
    expect(20 * Math.log10(head / 32768)).toBeLessThan(-25);
  });

  it('recogniser output on noise is recognised as such', () => {
    for (const t of ['DESU DESU DESU DESU', '대쓰 대쓰 대쓰 대쓰', 'Sous-titres réalisés par la communauté d’Amara.org', 'Thank you for watching!', 'Merci.'])
      expect(isLikelyHallucination(t), t).toBe(true);
    for (const t of ['Combien font 12 plus 30 ?', 'Ouvre Firefox', 'non non non je veux le bleu', 'Quelle est la capitale de l’Italie ?'])
      expect(isLikelyHallucination(t), t).toBe(false);
  });
});

describe('voice language', () => {
  const s = (language: string, ui: string) => ({ general: { language }, voice: { language: ui } });
  it('"ui" follows the interface language, "system" the locale, "auto" lets the recogniser detect', () => {
    expect(resolveVoiceLanguage(s('fr', 'ui'))).toBe('fr');
    expect(resolveVoiceLanguage(s('en', 'ui'))).toBe('en');
    expect(resolveVoiceLanguage(s('system', 'ui'), 'fr-CA')).toBe('fr');
    expect(resolveVoiceLanguage(s('fr', 'auto'))).toBeUndefined();
    expect(resolveVoiceLanguage(s('fr', 'de-DE'))).toBe('de-DE');
  });

  it('"system" (the default) is the desktop language when speech recognition supports it, whatever the interface language', () => {
    // fresh profile on a French desktop: English interface, French speech
    expect(resolveVoiceLanguage(s('en', 'system'), 'fr-FR')).toBe('fr');
    expect(resolveVoiceLanguage(s('en', 'system'), 'fr_FR.UTF-8')).toBe('fr');
    expect(resolveVoiceLanguage(s('fr', 'system'), 'en-US')).toBe('en');
    expect(resolveVoiceLanguage(s('en', 'system'), 'nb-NO')).toBe('no');
    // a locale the recognisers do not take as a hint, or none: the interface language
    expect(resolveVoiceLanguage(s('fr', 'system'), 'C')).toBe('fr');
    expect(resolveVoiceLanguage(s('en', 'system'), 'xx-YY')).toBe('en');
    expect(resolveVoiceLanguage(s('en', 'system'), '')).toBe('en');
    expect(resolveVoiceLanguage(s('system', 'system'), 'de-DE')).toBe('de');
    // "ui" keeps following the interface, not the desktop
    expect(resolveVoiceLanguage(s('en', 'ui'), 'fr-FR')).toBe('en');
    expect(systemSpeechLanguage('es-MX')).toBe('es');
    expect(systemSpeechLanguage('C.UTF-8')).toBeUndefined();
    expect(languageOption('system')).toBeUndefined();
  });

  it('new installs default to "system"; a saved "auto" or "ui" the user never chose is migrated once, a chosen one is kept', () => {
    expect(parseSettings({}).settings.voice.language).toBe('system');
    expect(parseSettings({ version: 1, voice: { language: 'auto' } }).settings.voice.language).toBe('system');
    expect(parseSettings({ version: 1, voice: { language: 'ui' } }).settings.voice.language).toBe('system');
    const chosen = parseSettings({ version: 1, voice: { language: 'auto', languageSet: true } }).settings.voice;
    expect(chosen.language).toBe('auto');
    const chosenUi = parseSettings({ version: 1, voice: { language: 'ui', languageSet: true } }).settings.voice;
    expect(chosenUi.language).toBe('ui');
    expect(parseSettings({ version: 1, voice: { language: 'es' } }).settings.voice.language).toBe('es');
    // the 0.4.1 owner's profile shape: interface "system" and voice "ui", neither chosen →
    // English interface, voice still French on a French desktop
    const old = parseSettings({ version: 1, general: { language: 'system' }, voice: { language: 'ui' } }).settings;
    expect(old.general.language).toBe('en');
    expect(old.voice.language).toBe('system');
    expect(resolveVoiceLanguage(old, 'fr-FR')).toBe('fr');
  });

  it('barge-in is off by default; a saved "on" the user never chose (old default) is migrated, a chosen one is kept', () => {
    expect(parseSettings({}).settings.voice.bargeIn).toBe(false);
    expect(parseSettings({ version: 1, voice: { bargeIn: true } }).settings.voice.bargeIn).toBe(false);
    expect(parseSettings({ version: 1, voice: { bargeIn: true, bargeInSet: true } }).settings.voice.bargeIn).toBe(true);
  });

  it('the STT language: only real language codes reach a provider, never "ui" / "auto" / a list', () => {
    expect(iso639('fr')).toBe('fr');
    expect(iso639('fr-FR')).toBe('fr');
    expect(iso639('pt_BR')).toBe('pt');
    expect(iso639('FR')).toBe('fr');
    for (const v of ['ui', 'UI', 'auto', 'system', '', '  ', 'fr,en', 'french', 'c', undefined]) expect(iso639(v), String(v)).toBeUndefined();
  });

  it('the OpenAI STT request carries only the caller language, never the role binding field', async () => {
    const sent: Array<string | null> = [];
    const fetch = (async (_url: string, init: { body: Uint8Array }) => {
      const m = /name="language"\r\n\r\n([^\r]*)/.exec(new TextDecoder().decode(init.body));
      sent.push(m ? m[1]! : null);
      return new Response(JSON.stringify({ text: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof globalThis.fetch;
    const deps = {
      getProviders: () => [{ id: 'openai', kind: 'openai' as const, label: 'OpenAI', enabled: true, apiKeyRef: 'k' }],
      secrets: { get: async () => 'sk-test', set: async () => {}, delete: async () => {}, backend: async () => 'file' as const },
      fetch,
    };
    const audio = pcmChunkFromInt16(new Int16Array(1600), 16000);
    for (const [bindingLang, callerLang] of [['ui', undefined], ['fr', undefined], ['ui', 'fr'], [undefined, 'ui'], [undefined, 'fr-FR']] as const) {
      const eng = createSttEngine({ providerId: 'openai', model: 'whisper-1', ...(bindingLang ? { language: bindingLang } : {}) } as never, deps as never);
      await eng.transcribe(audio, callerLang ? { language: callerLang } : {});
    }
    expect(sent).toEqual([null, null, 'fr', null, 'fr']);
  });

  it('the old STT-role language hint is migrated once into voice.language (or dropped), never kept', () => {
    // the user's profile shape: voice.language "auto" never chosen, UI language "system"
    const user = parseSettings({ version: 1, general: { language: 'system' }, voice: { language: 'auto' }, roles: { stt: { providerId: 'openai', model: 'whisper-1' } } }).settings;
    expect(user.voice.language).toBe('system');
    expect(resolveVoiceLanguage(user, 'fr-FR')).toBe('fr');
    const withUi = parseSettings({ version: 1, voice: { language: 'auto' }, roles: { stt: { providerId: 'openai', model: 'whisper-1', language: 'ui' } } }).settings;
    expect((withUi.roles.stt as { language?: string }).language).toBeUndefined();
    expect(withUi.voice.language).toBe('system');
    const withFr = parseSettings({ version: 1, voice: { language: 'auto' }, roles: { stt: { providerId: 'openai', model: 'whisper-1', language: 'fr' } } }).settings;
    expect(withFr.voice).toMatchObject({ language: 'fr', languageSet: true });
    expect((withFr.roles.stt as { language?: string }).language).toBeUndefined();
    // an explicit "automatic detection" is not overridden by the old field
    const chosenAuto = parseSettings({ version: 1, voice: { language: 'auto', languageSet: true }, roles: { stt: { providerId: 'openai', model: 'whisper-1', language: 'fr' } } }).settings;
    expect(chosenAuto.voice.language).toBe('auto');
    expect(resolveVoiceLanguage(chosenAuto, 'fr-FR')).toBeUndefined();
  });

  it('"reprends" / "continue" resume a paused task; other sentences do not', () => {
    for (const t of ['Reprends.', 'Continue !', 'Vas-y', "C'est bon, reprends.", 'Resume', 'go on']) expect(isResumeCommand(t), t).toBe(true);
    for (const t of ['Reprends la lecture du deuxième mail', 'Continue à chercher des chaussures', 'Stop']) expect(isResumeCommand(t), t).toBe(false);
  });
});

// ───────────── controller with the speech check on ─────────────

class Session implements AgentSession {
  readonly id = 's';
  status: AgentStatus = 'idle';
  mode = 'act' as const;
  sends: string[] = [];
  private l = new Set<(e: AgentEvent) => void>();
  async send(text: string, opts?: SendOptions) {
    this.sends.push(text);
    for (const cb of this.l) cb({ type: 'user-message', id: 'u', text, via: opts?.via ?? 'text' });
  }
  async stop() {}
  pause() {}
  resume() {}
  confirm() {}
  answer() {}
  on(cb: (e: AgentEvent) => void) {
    this.l.add(cb);
    return () => this.l.delete(cb);
  }
  history() {
    return [];
  }
  async dispose() {}
}

class RecordingStt implements SttEngine {
  id = 'rec';
  calls: Array<{ audio: PcmChunk; language?: string }> = [];
  text = 'Combien font 12 plus 30 ?';
  async transcribe(audio: PcmChunk, opts: { language?: string } = {}) {
    this.calls.push({ audio, ...(opts.language ? { language: opts.language } : {}) });
    return { text: this.text };
  }
}
const noTts: TtsEngine = { id: 'none', async *synthesize() {} };

function setup(voice: Partial<VoiceSettings>, general: Partial<Settings['general']> = { language: 'fr' }, options = {}) {
  const base = makeTestSettings({ voice: { enabled: true, trigger: 'push-to-talk', ...voice } as VoiceSettings });
  const settings: Settings = { ...base, general: { ...base.general, ...general } };
  const audio = new ScriptableFakeAudio();
  const session = new Session();
  const stt = new RecordingStt();
  const events: VoiceEvent[] = [];
  const v = createVoiceController({
    platform: { audio, secrets: { get: async () => null, set: async () => {}, delete: async () => {}, backend: async () => 'file' }, fetch: globalThis.fetch },
    session,
    getSettings: () => settings,
    stt,
    tts: noTts,
    options: { pttTailMs: 0, ...options },
  });
  v.on((e) => events.push(e));
  return { v, audio, session, stt, events };
}
const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy(), { timeout: 3000, interval: 5 });
/** Splits a chunk into 100 ms raw frames as the native capture emits them. */
function rawFrames(c: PcmChunk): PcmChunk[] {
  const { bytes, sampleRate } = chunkBytes(c);
  const s = bytesToInt16(bytes);
  const n = Math.round(sampleRate / 10);
  const out: PcmChunk[] = [];
  for (let i = 0; i < s.length; i += n) out.push(pcmChunkFromInt16(s.slice(i, i + n), sampleRate));
  return out;
}

describe('controller: what reaches the speech recogniser', () => {
  it('tap-to-talk with quiet French speech: one STT call, gained audio, language "fr" from the interface, low-input notice', async () => {
    const t = setup({ language: 'ui' });
    await t.v.start();
    t.v.toggleListen();
    await until(() => t.audio.capturing);
    for (const f of rawFrames(speech(-34, -78))) t.audio.emitRaw(f);
    t.v.toggleListen(); // second click ends the turn
    await until(() => t.session.sends.length === 1);
    expect(t.stt.calls).toHaveLength(1);
    expect(t.stt.calls[0]!.language).toBe('fr');
    expect(analyseSpeech(t.stt.calls[0]!.audio).speechDbfs).toBeGreaterThan(-25);
    const info = t.events.find((e) => e.type === 'utterance');
    expect(info).toMatchObject({ type: 'utterance', info: { source: 'tap', sent: true, language: 'fr' } });
    expect(t.events.some((e) => e.type === 'notice' && e.code === 'low-input')).toBe(true);
  });

  it('tap-to-talk on noise only: nothing sent to the STT, no task, "nothing heard"', async () => {
    const t = setup({ language: 'ui' });
    await t.v.start();
    t.v.toggleListen();
    await until(() => t.audio.capturing);
    for (const f of rawFrames(noise(3000, -50))) t.audio.emitRaw(f);
    t.v.toggleListen();
    await until(() => t.events.some((e) => e.type === 'error' && e.code === 'no-speech'));
    expect(t.stt.calls).toHaveLength(0);
    expect(t.session.sends).toHaveLength(0);
    await until(() => t.v.state === 'idle');
  });

  it('a noise burst ends nothing: the VAD segment without voice is ignored and the turn keeps listening', async () => {
    const t = setup({ language: 'ui' });
    await t.v.start();
    t.v.toggleListen();
    await until(() => t.audio.capturing);
    t.audio.emitSpeechStart();
    t.audio.emitSpeechEnd({ audio: noise(600, -40), durationMs: 600 });
    await new Promise((r) => setTimeout(r, 30));
    expect(t.v.state).toBe('listening');
    expect(t.stt.calls).toHaveLength(0);
    // then the real request
    t.audio.emitSpeechStart();
    t.audio.emitSpeechEnd({ audio: speech(-6, -45), durationMs: 2700 });
    await until(() => t.session.sends.length === 1);
    expect(t.stt.calls).toHaveLength(1);
  });

  it('quiet speech the VAD missed is still transcribed when the no-speech timer fires', async () => {
    const t = setup({ language: 'ui' }, { language: 'fr' }, { noSpeechMs: 80, noAudioMs: 5000 });
    await t.v.start();
    t.v.toggleListen();
    await until(() => t.audio.capturing);
    for (const f of rawFrames(speech(-34, -78))) t.audio.emitRaw(f);
    await until(() => t.session.sends.length === 1);
    expect(t.stt.calls).toHaveLength(1);
  });

  it('noise bursts in progress when the no-speech timer fires do not leave the turn listening forever', async () => {
    const t = setup({ language: 'ui' }, { language: 'fr' }, { noSpeechMs: 50, noAudioMs: 5000 });
    await t.v.start();
    t.v.toggleListen();
    await until(() => t.audio.capturing);
    t.audio.emitSpeechStart(); // a burst starts before the timer…
    for (const f of rawFrames(noise(500, -40))) t.audio.emitRaw(f);
    await new Promise((r) => setTimeout(r, 120));
    expect(t.v.state).toBe('listening');
    t.audio.emitSpeechEnd({ audio: noise(500, -40), durationMs: 500 }); // … and ends after it
    await until(() => t.events.some((e) => e.type === 'error' && e.code === 'no-speech'));
    expect(t.stt.calls).toHaveLength(0);
    await until(() => t.v.state === 'idle');
  });

  it('a "DESU DESU DESU" transcript is not sent to the agent', async () => {
    const t = setup({ language: 'auto', languageSet: true });
    t.stt.text = 'DESU DESU DESU DESU';
    await t.v.start();
    t.v.toggleListen();
    await until(() => t.audio.capturing);
    for (const f of rawFrames(speech(-6, -45))) t.audio.emitRaw(f);
    t.v.toggleListen();
    await until(() => t.events.some((e) => e.type === 'error' && e.code === 'no-speech'));
    expect(t.stt.calls[0]!.language).toBeUndefined(); // explicit automatic detection
    expect(t.session.sends).toHaveLength(0);
  });

  it('hands-free: a noise segment is dropped silently, a spoken one is sent', async () => {
    const t = setup({ trigger: 'hands-free', language: 'ui' });
    await t.v.start();
    await until(() => t.audio.capturing);
    t.audio.emitSpeechStart();
    t.audio.emitSpeechEnd({ audio: noise(800, -40), durationMs: 800 });
    await new Promise((r) => setTimeout(r, 30));
    expect(t.stt.calls).toHaveLength(0);
    expect(t.events.some((e) => e.type === 'error')).toBe(false);
    t.audio.emitSpeechStart();
    t.audio.emitSpeechEnd({ audio: speech(-6, -45), durationMs: 2700 });
    await until(() => t.session.sends.length === 1);
  });
});
