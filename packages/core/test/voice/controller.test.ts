import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentSession, AgentStatus, SendOptions } from '../../src/contracts/agent';
import type { PcmChunk } from '../../src/contracts/platform';
import type { Settings, VoiceSettings } from '../../src/contracts/settings';
import type { SttEngine, TtsEngine, VoiceEvent } from '../../src/contracts/voice';
import { ScriptableFakeAudio, silentPcm } from '../../src/testing/fake-audio';
import { makeTestSettings } from '../../src/testing/settings-fixture';
import { base64ToBytes, createVoiceController, pcmChunkFromInt16, type VoiceControllerOptions } from '../../src/voice/index';

class FakeSession implements AgentSession {
  readonly id = 's1';
  status: AgentStatus = 'idle';
  mode = 'act' as const;
  sends: Array<{ text: string; opts?: SendOptions }> = [];
  answers: Array<[string, string]> = [];
  stops = 0;
  sendImpl: (text: string) => Promise<void> = async () => {};
  private l = new Set<(e: AgentEvent) => void>();
  async send(text: string, opts?: SendOptions) {
    this.sends.push({ text, ...(opts ? { opts } : {}) });
    this.emit({ type: 'user-message', id: `u${this.sends.length}`, text, via: opts?.via ?? 'text' });
    this.setStatus('thinking');
    await this.sendImpl(text);
  }
  async stop() {
    this.stops++;
    this.setStatus('idle');
  }
  pause() {}
  resume() {}
  confirm() {}
  answer(id: string, text: string) {
    this.answers.push([id, text]);
  }
  on(cb: (e: AgentEvent) => void) {
    this.l.add(cb);
    return () => this.l.delete(cb);
  }
  history() {
    return [];
  }
  async dispose() {}
  emit(e: AgentEvent) {
    for (const cb of [...this.l]) cb(e);
  }
  setStatus(s: AgentStatus) {
    this.status = s;
    this.emit({ type: 'status', status: s });
  }
  /** Streams an answer as deltas, then the full message, then idle. */
  reply(id: string, text: string, pieces = 3) {
    const size = Math.ceil(text.length / pieces);
    for (let i = 0; i < text.length; i += size) this.emit({ type: 'assistant-delta', id, delta: text.slice(i, i + size) });
    this.emit({ type: 'assistant-message', id, text });
    this.setStatus('idle');
  }
}

/** STT keyed by the first sample of the utterance (ScriptableFakeAudio.utter(ms, tag)). */
class FakeStt implements SttEngine {
  id = 'fake-stt';
  texts = new Map<number, string>();
  calls = 0;
  fail = false;
  async transcribe(audio: PcmChunk) {
    this.calls++;
    if (this.fail) throw new Error('STT service down');
    const b = base64ToBytes(audio.dataBase64);
    const tag = b.length >= 2 ? (b[0]! | (b[1]! << 8)) : 0;
    return { text: this.texts.get(tag) ?? '', language: 'en' };
  }
}

class FakeTts implements TtsEngine {
  id = 'fake-tts';
  texts: string[] = [];
  aborted = 0;
  delayMs = 5;
  chunkMs = 200;
  fail = false;
  async *synthesize(text: string, opts: { signal?: AbortSignal } = {}) {
    this.texts.push(text);
    await new Promise((r) => setTimeout(r, this.delayMs));
    if (opts.signal?.aborted) {
      this.aborted++;
      return;
    }
    if (this.fail) throw new Error('TTS quota exceeded');
    yield silentPcm(this.chunkMs, 24000);
  }
}

function setup(voice: Partial<VoiceSettings> = {}, options: VoiceControllerOptions = {}, now?: () => number) {
  let settings: Settings = makeTestSettings({ voice: { enabled: true, trigger: 'hands-free', speakResponses: true, bargeIn: true, ...voice } as VoiceSettings });
  const audio = new ScriptableFakeAudio();
  const session = new FakeSession();
  const stt = new FakeStt();
  const tts = new FakeTts();
  const events: VoiceEvent[] = [];
  const settingsCbs = new Set<() => void>();
  const voiceCtl = createVoiceController({
    platform: { audio, secrets: { get: async () => null, set: async () => {}, delete: async () => {}, backend: async () => 'file' }, fetch: globalThis.fetch },
    session,
    getSettings: () => settings,
    stt,
    tts,
    ...(now ? { now } : {}),
    onSettingsChange: (cb) => {
      settingsCbs.add(cb);
      return () => settingsCbs.delete(cb);
    },
    // The fake audio is synthetic constant PCM, not speech: the speech check is tested separately.
    options: { pttTailMs: 0, falseStartMs: 400, speechCheck: false, ...options },
  });
  voiceCtl.on((e) => events.push(e));
  const states = () => events.filter((e) => e.type === 'state').map((e) => (e as { state: string }).state);
  const setVoice = (patch: Partial<VoiceSettings>) => {
    settings = { ...settings, voice: { ...settings.voice, ...patch } };
    for (const cb of settingsCbs) cb();
  };
  return { voice: voiceCtl, audio, session, stt, tts, events, states, setVoice };
}

const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy(), { timeout: 2000, interval: 5 });

describe('push-to-talk', () => {
  it('pttDown/pttUp bracket the utterance, answer is spoken, back to idle', async () => {
    const t = setup({ trigger: 'push-to-talk' });
    t.stt.texts.set(7, 'open firefox');
    await t.voice.start();
    expect(t.voice.state).toBe('idle');
    expect(t.audio.capturing).toBe(false);
    t.voice.pttDown();
    expect(t.voice.state).toBe('listening');
    await until(() => t.audio.capturing);
    expect(t.audio.captureOpts).toMatchObject({ vad: false, raw: true });
    for (let i = 0; i < 4; i++) t.audio.emitRaw(pcmChunkFromInt16(new Int16Array(1600).fill(7), 16000));
    t.voice.pttUp();
    await until(() => t.session.sends.length === 1);
    expect(t.session.sends[0]).toEqual({ text: 'open firefox', opts: { via: 'voice' } });
    expect(t.audio.capturing).toBe(false);
    expect(t.voice.state).toBe('waiting-agent');
    t.session.reply('a1', 'Opening Firefox. It is ready now.');
    await until(() => t.audio.played.length === 2);
    expect(t.tts.texts).toEqual(['Opening Firefox.', 'It is ready now.']);
    await until(() => t.voice.state === 'idle');
    expect(t.states()).toEqual(['idle', 'listening', 'transcribing', 'waiting-agent', 'speaking', 'idle']);
    expect(t.events).toContainEqual({ type: 'final', text: 'open firefox' });
  });

  it('a too-short press is ignored; pttDown while speaking interrupts', async () => {
    const t = setup({ trigger: 'push-to-talk' }, {}, undefined);
    await t.voice.start();
    t.voice.pttDown();
    t.audio.emitRaw(pcmChunkFromInt16(new Int16Array(1600), 16000)); // 100 ms
    t.voice.pttUp();
    await until(() => !t.audio.capturing && t.voice.state === 'idle');
    expect(t.stt.calls).toBe(0);
    t.audio.playbackSpeed = 0;
    void t.voice.say('A long announcement. With two sentences.');
    await until(() => t.voice.state === 'speaking');
    t.voice.pttDown();
    await until(() => t.events.some((e) => e.type === 'barge-in'));
    expect(t.audio.stopPlaybackCount).toBe(1);
    expect(t.voice.state).toBe('listening');
  });
});

describe('hands-free', () => {
  it('every VAD utterance is sent; levels forwarded; endOfSpeechMs passed to the VAD', async () => {
    // steering by voice during a task is opt-in (default: only stop / pause / resume act)
    const t = setup({ trigger: 'hands-free', endOfSpeechMs: 900, inputDeviceId: 'usb-mic', duringTask: 'steer' });
    t.stt.texts.set(1, 'what is on my screen');
    t.stt.texts.set(2, 'and scroll down');
    await t.voice.start();
    expect(t.audio.captureOpts).toEqual({ vad: true, endOfSpeechMs: 900, isolation: 'strict', deviceId: 'usb-mic' });
    expect(t.voice.state).toBe('armed');
    t.audio.emitLevel(0.4);
    expect(t.events).toContainEqual({ type: 'level', level: 0.4 });
    t.audio.utter(1000, 1);
    await until(() => t.session.sends.length === 1);
    t.audio.utter(800, 2); // while the agent works: steering
    await until(() => t.session.sends.length === 2);
    expect(t.session.sends.map((s) => s.text)).toEqual(['what is on my screen', 'and scroll down']);
    t.session.setStatus('idle');
    await until(() => t.voice.state === 'armed');
  });

  it('empty transcripts and STT failures return to armed; the next utterance works', async () => {
    const t = setup();
    t.stt.texts.set(3, 'hello');
    await t.voice.start();
    t.audio.utter(600, 9); // → ''
    await until(() => t.stt.calls === 1 && t.voice.state === 'armed');
    t.stt.fail = true;
    t.audio.utter(600, 3);
    await until(() => t.events.some((e) => e.type === 'error' && e.message === 'STT service down'));
    await until(() => t.voice.state === 'armed');
    t.stt.fail = false;
    t.audio.utter(600, 3);
    await until(() => t.session.sends.length === 1);
  });

  it('send failures and TTS failures never leave the controller stuck', async () => {
    const t = setup();
    t.stt.texts.set(1, 'do it');
    t.session.sendImpl = async () => {
      throw new Error('No model configured');
    };
    await t.voice.start();
    t.audio.utter(600, 1);
    await until(() => t.events.some((e) => e.type === 'error' && e.message === 'No model configured'));
    t.session.setStatus('idle');
    await until(() => t.voice.state === 'armed');
    t.session.sendImpl = async () => {};
    t.tts.fail = true;
    t.audio.utter(600, 1);
    await until(() => t.session.sends.length === 2);
    t.session.reply('a2', 'Done. Bye.');
    await until(() => t.events.some((e) => e.type === 'error' && e.message === 'TTS quota exceeded'));
    await until(() => t.voice.state === 'armed');
  });

  it('a spoken "stop" stops the agent instead of being sent', async () => {
    const t = setup();
    t.stt.texts.set(1, 'Arrête !');
    await t.voice.start();
    t.session.setStatus('acting');
    t.audio.utter(500, 1);
    await until(() => t.session.stops === 1);
    expect(t.session.sends).toHaveLength(0);
  });

  it('answers a pending agent question instead of sending a new task', async () => {
    const t = setup();
    t.stt.texts.set(1, 'the blue one');
    await t.voice.start();
    t.session.emit({ type: 'user-message', id: 'u0', text: 'x', via: 'voice' });
    t.session.emit({ type: 'question', id: 'q1', text: 'Which file?' });
    await until(() => t.tts.texts.includes('Which file?'));
    t.audio.finishPlayback();
    await until(() => t.voice.state === 'armed');
    t.audio.utter(700, 1);
    await until(() => t.session.answers.length === 1);
    expect(t.session.answers[0]).toEqual(['q1', 'the blue one']);
  });
});

describe('wake word', () => {
  it('idle until the phrase; phrase + command; phrase alone arms; quiet timeout; live phrase change', async () => {
    const t = setup({ trigger: 'wake-word', wakePhrase: 'hey dive' }, { wakeTimeoutMs: 150 });
    t.stt.texts.set(1, 'what time is it');
    t.stt.texts.set(2, 'Hey, Dive! Open my mail.');
    t.stt.texts.set(3, 'hé dive');
    t.stt.texts.set(4, 'close it');
    t.stt.texts.set(5, 'ok ordinateur, ouvre le terminal');
    await t.voice.start();
    expect(t.voice.state).toBe('idle');
    t.audio.utter(900, 1);
    await until(() => t.stt.calls === 1);
    expect(t.session.sends).toHaveLength(0);
    expect(t.events.some((e) => e.type === 'final')).toBe(false);
    expect(t.voice.state).toBe('idle');
    t.audio.utter(1500, 2);
    await until(() => t.session.sends.length === 1);
    expect(t.session.sends[0]!.text).toBe('Open my mail.');
    expect(t.events).toContainEqual({ type: 'wake', phrase: 'Hey, Dive' });
    t.session.reply('a1', 'Done.');
    await until(() => t.voice.state === 'armed'); // follow-up window after the answer
    await until(() => t.voice.state === 'idle');
    t.audio.utter(700, 3);
    await until(() => t.voice.state === 'armed');
    t.audio.utter(700, 4);
    await until(() => t.session.sends.length === 2);
    expect(t.session.sends[1]!.text).toBe('close it');
    t.session.setStatus('idle');
    await until(() => t.voice.state === 'idle');
    t.setVoice({ wakePhrase: 'OK ordinateur' });
    t.audio.utter(700, 2); // "Hey, Dive!" no longer wakes
    await until(() => t.stt.calls === 5);
    expect(t.session.sends).toHaveLength(2);
    t.audio.utter(900, 5);
    await until(() => t.session.sends.length === 3);
    expect(t.session.sends[2]!.text).toBe('ouvre le terminal');
  });
});

describe('speaking and barge-in', () => {
  it('speaks sentences in order with back-pressure', async () => {
    let clock = 0;
    const t = setup({}, { maxAheadMs: 300 }, () => clock);
    t.audio.playbackSpeed = 0;
    t.tts.delayMs = 1;
    await t.voice.start();
    t.session.emit({ type: 'user-message', id: 'u', text: 'q', via: 'voice' });
    t.session.reply('a', 'One. Two. Three. Four. Five.', 7);
    await until(() => t.audio.played.length === 2);
    await new Promise((r) => setTimeout(r, 150));
    expect(t.audio.played.length).toBe(2); // 400 ms queued > 300 ms ahead: waits
    // Playback "advances": synthesis resumes as the queued audio drains.
    await until(() => {
      clock += 50;
      return t.audio.played.length === 5;
    });
    expect(t.tts.texts).toEqual(['One.', 'Two.', 'Three.', 'Four.', 'Five.']);
    t.audio.finishPlayback();
    await until(() => t.voice.state === 'armed');
  });

  it('conversation mode answers every turn aloud, typed or not, unless spoken answers are off', async () => {
    const t = setup();
    await t.voice.start();
    await t.session.send('typed question');
    t.session.reply('a', 'A typed answer.');
    await until(() => t.tts.texts.length === 1);
    t.setVoice({ replyAloud: false });
    t.session.reply('b', 'Text only.');
    await new Promise((r) => setTimeout(r, 30));
    expect(t.tts.texts).toEqual(['A typed answer.']);
  });

  it('outside the conversation mode typed questions get text answers unless alwaysSpeak', async () => {
    const t = setup({ trigger: 'push-to-talk' });
    await t.voice.start();
    await t.session.send('typed question');
    t.session.reply('a', 'A typed answer.');
    await new Promise((r) => setTimeout(r, 30));
    expect(t.tts.texts).toEqual([]);
    t.setVoice({ alwaysSpeak: true });
    t.session.reply('b', 'Spoken anyway.');
    await until(() => t.tts.texts.length === 1);
  });

  it('barge-in: stops playback, cancels synthesis, mutes the rest, sends the steering utterance (steering opted in)', async () => {
    const t = setup({ duringTask: 'steer' });
    t.audio.playbackSpeed = 0;
    t.tts.delayMs = 30;
    t.stt.texts.set(4, 'actually use Chrome');
    await t.voice.start();
    t.session.emit({ type: 'user-message', id: 'u', text: 'q', via: 'voice' });
    t.session.setStatus('acting');
    t.session.emit({ type: 'assistant-delta', id: 'a', delta: 'I will open Firefox. Then I will search. And then more. ' });
    await until(() => t.voice.state === 'speaking');
    t.audio.emitSpeechStart();
    await until(() => t.events.some((e) => e.type === 'barge-in'));
    expect(t.audio.stopPlaybackCount).toBe(1);
    expect(t.voice.state).toBe('listening');
    t.session.emit({ type: 'assistant-delta', id: 'a', delta: 'Muted sentence. ' });
    await new Promise((r) => setTimeout(r, 80));
    expect(t.tts.texts).not.toContain('Muted sentence.');
    expect(t.tts.aborted).toBeGreaterThanOrEqual(1);
    const playedBefore = t.audio.played.length;
    t.audio.emitSpeechEnd({ audio: pcmChunkFromInt16(new Int16Array(16 * 1200).fill(4), 16000), durationMs: 1200 });
    await until(() => t.session.sends.length === 1);
    expect(t.session.sends[0]).toEqual({ text: 'actually use Chrome', opts: { via: 'voice' } });
    expect(t.session.stops).toBe(0); // the session decides how to steer
    expect(t.audio.played.length).toBe(playedBefore);
    // A new answer is spoken again.
    t.session.reply('b', 'Switching to Chrome.');
    await until(() => t.tts.texts.includes('Switching to Chrome.'));
  });

  it('a false start is dropped without resuming or sending', async () => {
    const t = setup();
    t.audio.playbackSpeed = 0;
    t.stt.texts.set(1, 'uh');
    await t.voice.start();
    void t.voice.say('Some long sentence.');
    await until(() => t.voice.state === 'speaking');
    t.audio.utter(200, 1);
    await until(() => t.events.some((e) => e.type === 'barge-in'));
    await until(() => t.voice.state === 'armed');
    expect(t.stt.calls).toBe(0);
    expect(t.session.sends).toHaveLength(0);
  });

  it('with bargeIn off, speech during playback is ignored', async () => {
    const t = setup({ bargeIn: false });
    t.audio.playbackSpeed = 0;
    t.stt.texts.set(1, 'echo of myself');
    await t.voice.start();
    void t.voice.say('I am talking.');
    await until(() => t.voice.state === 'speaking');
    t.audio.utter(1500, 1);
    await new Promise((r) => setTimeout(r, 30));
    expect(t.audio.stopPlaybackCount).toBe(0);
    expect(t.session.sends).toHaveLength(0);
    expect(t.voice.state).toBe('speaking');
  });

  it('say() resolves after playback; interrupt() stops at once', async () => {
    const t = setup();
    await t.voice.start();
    await t.voice.say('Hello there. Second.');
    expect(t.tts.texts).toEqual(['Hello there.', 'Second.']);
    t.audio.playbackSpeed = 0;
    const p = t.voice.say('Long. Longer. Longest.');
    await until(() => t.voice.state === 'speaking');
    await t.voice.interrupt();
    await p;
    expect(t.voice.state).toBe('armed');
    expect(t.events.some((e) => e.type === 'barge-in')).toBe(false);
  });
});

describe('lifecycle and settings', () => {
  it('runtime settings changes: end-of-speech restarts the VAD, trigger switch, disable → off', async () => {
    const t = setup({ trigger: 'hands-free', endOfSpeechMs: 700 });
    await t.voice.start();
    t.setVoice({ endOfSpeechMs: 1200 });
    await until(() => t.audio.captureOpts?.endOfSpeechMs === 1200);
    t.setVoice({ trigger: 'push-to-talk' });
    await until(() => !t.audio.capturing && t.voice.state === 'idle');
    t.setVoice({ enabled: false });
    await until(() => t.voice.state === 'off');
  });

  it('stop() is clean; realtime engine and disabled voice report clear errors', async () => {
    const t = setup();
    t.stt.texts.set(1, 'hello');
    await t.voice.start();
    await t.voice.stop();
    expect(t.voice.state).toBe('off');
    expect(t.audio.capturing).toBe(false);
    t.audio.utter(800, 1);
    await new Promise((r) => setTimeout(r, 20));
    expect(t.stt.calls).toBe(0);
    const r = setup({ engine: 'realtime' });
    await r.voice.start();
    expect(r.voice.state).toBe('off');
    expect(r.events).toContainEqual({ type: 'error', code: 'realtime-unavailable', message: expect.stringMatching(/realtime voice engine is not available/) });
    const d = setup({ enabled: false });
    await d.voice.start();
    expect(d.voice.state).toBe('off');
    expect(d.events).toContainEqual(expect.objectContaining({ type: 'error', code: 'voice-disabled' }));
    const f = setup();
    f.audio.startCaptureImpl = async () => {
      throw new Error('Audio device error: no default microphone found');
    };
    await f.voice.start();
    expect(f.voice.state).toBe('off');
    expect(f.events).toContainEqual({ type: 'error', code: 'no-device', message: 'Audio device error: no default microphone found' });
  });
});

const errors = (t: { events: VoiceEvent[] }) => t.events.filter((e): e is Extract<VoiceEvent, { type: 'error' }> => e.type === 'error');
const raw100 = (tag: number) => pcmChunkFromInt16(new Int16Array(1600).fill(tag), 16000);

describe('tap-to-talk (mic button) and error reporting', () => {
  it('first tap listens (VAD + raw), the end of speech ends the turn, the transcript is sent, the answer spoken', async () => {
    const t = setup({ trigger: 'push-to-talk', endOfSpeechMs: 800 });
    t.stt.texts.set(5, 'what is the weather');
    await t.voice.start();
    t.voice.toggleListen();
    expect(t.voice.state).toBe('listening');
    await until(() => t.audio.capturing);
    expect(t.audio.captureOpts).toEqual({ vad: true, raw: true, endOfSpeechMs: 800, isolation: 'strict' });
    t.audio.emitLevel(0.3);
    t.audio.emitRaw(raw100(5));
    t.audio.utter(900, 5);
    await until(() => t.session.sends.length === 1);
    expect(t.session.sends[0]).toEqual({ text: 'what is the weather', opts: { via: 'voice' } });
    expect(t.audio.capturing).toBe(false);
    t.session.reply('a1', 'It is sunny.');
    await until(() => t.tts.texts.length === 1);
    await until(() => t.voice.state === 'idle');
    expect(t.states()).toEqual(['idle', 'listening', 'transcribing', 'waiting-agent', 'speaking', 'idle']);
    expect(errors(t)).toEqual([]);
  });

  it('a tap that arrives while the controller is still starting is handled once, when ready (not dropped)', async () => {
    const t = setup({ trigger: 'push-to-talk' }, { noSpeechMs: 5000, noAudioMs: 5000 });
    // The panel's own start-up runs; an early `voiceToggle` / click does what micClick does.
    const panelStart = t.voice.start();
    expect(t.voice.state).toBe('off');
    const seen = await t.voice.start().then(() => t.voice.state);
    expect(seen).toBe('idle'); // the second caller waited for the start in flight
    t.voice.toggleListen();
    await panelStart;
    expect(t.voice.state).toBe('listening');
    await until(() => t.audio.capturing);
    // The release-regression failure: the turn ended by itself ~150 ms in (too-short). It must
    // keep listening until the end of speech, a second tap or the maximum duration.
    for (let i = 0; i < 3; i++) t.audio.emitRaw(raw100(7));
    await new Promise((r) => setTimeout(r, 300));
    expect(t.voice.state).toBe('listening');
    expect(t.audio.capturing).toBe(true);
    expect(errors(t)).toEqual([]);
    expect(t.states()).toEqual(['idle', 'listening']);
  });

  it('a second tap ends the turn with what was recorded', async () => {
    const t = setup({ trigger: 'push-to-talk' });
    t.stt.texts.set(6, 'open the terminal');
    await t.voice.start();
    t.voice.toggleListen();
    await until(() => t.audio.capturing);
    for (let i = 0; i < 5; i++) t.audio.emitRaw(raw100(6));
    t.voice.toggleListen();
    await until(() => t.session.sends.length === 1);
    expect(t.session.sends[0]!.text).toBe('open the terminal');
    expect(t.audio.capturing).toBe(false);
  });

  it('no speech before the timeout → no-speech error, mic closed, back to idle', async () => {
    const t = setup({ trigger: 'push-to-talk' }, { noSpeechMs: 60, noAudioMs: 1000 });
    await t.voice.start();
    t.voice.toggleListen();
    await until(() => t.audio.capturing);
    t.audio.emitLevel(0.05);
    await until(() => errors(t).some((e) => e.code === 'no-speech'));
    expect(t.audio.capturing).toBe(false);
    expect(t.voice.state).toBe('idle');
    expect(t.stt.calls).toBe(0);
  });

  it('a microphone that delivers nothing → no-audio error', async () => {
    const t = setup({ trigger: 'push-to-talk' }, { noAudioMs: 40, noSpeechMs: 1000 });
    await t.voice.start();
    t.voice.toggleListen();
    await until(() => errors(t).some((e) => e.code === 'no-audio'));
    expect(t.audio.capturing).toBe(false);
    expect(t.voice.state).toBe('idle');
  });

  it('hands-free: no frame after start → no-audio error (keeps listening)', async () => {
    const t = setup({ trigger: 'hands-free' }, { noAudioMs: 30 });
    await t.voice.start();
    await until(() => errors(t).some((e) => e.code === 'no-audio'));
    expect(t.audio.capturing).toBe(true);
    const u = setup({ trigger: 'hands-free' }, { noAudioMs: 30 });
    await u.voice.start();
    u.audio.emitLevel(0.1);
    await new Promise((r) => setTimeout(r, 60));
    expect(errors(u)).toEqual([]);
  });

  it('empty transcript of an explicit turn → empty-transcript error', async () => {
    const t = setup({ trigger: 'push-to-talk' });
    await t.voice.start();
    t.voice.toggleListen();
    await until(() => t.audio.capturing);
    t.audio.utter(700, 99); // FakeStt → ''
    await until(() => errors(t).some((e) => e.code === 'empty-transcript'));
    expect(t.session.sends).toHaveLength(0);
    expect(t.voice.state).toBe('idle');
  });

  it('microphone that cannot open → no-device / permission errors', async () => {
    const t = setup({ trigger: 'push-to-talk' });
    t.audio.startCaptureImpl = async () => {
      throw new Error('Permission denied by the system');
    };
    await t.voice.start();
    t.voice.toggleListen();
    await until(() => errors(t).some((e) => e.code === 'permission'));
    expect(t.voice.state).toBe('idle');
    t.voice.pttDown();
    await until(() => errors(t).length === 2);
    expect(t.voice.state).toBe('idle');
  });

  it('STT failure and STT timeout are reported with their code', async () => {
    const t = setup({ trigger: 'push-to-talk' }, { sttTimeoutMs: 50 });
    t.stt.fail = true;
    await t.voice.start();
    t.voice.toggleListen();
    await until(() => t.audio.capturing);
    t.audio.utter(700, 1);
    await until(() => errors(t).some((e) => e.code === 'stt' && e.message === 'STT service down'));
    await until(() => t.voice.state === 'idle');
    t.stt.fail = false;
    t.stt.transcribe = () => new Promise(() => {}); // never answers
    t.voice.toggleListen();
    await until(() => t.audio.capturing);
    t.audio.utter(700, 1);
    await until(() => errors(t).some((e) => e.code === 'stt-timeout'));
    await until(() => t.voice.state === 'idle');
  });

  it('push-to-talk released too early → too-short error (the click that "did nothing")', async () => {
    const t = setup({ trigger: 'push-to-talk' });
    await t.voice.start();
    t.voice.pttDown();
    await until(() => t.audio.capturing);
    t.audio.emitRaw(raw100(0));
    t.voice.pttUp();
    await until(() => errors(t).some((e) => e.code === 'too-short'));
    expect(t.voice.state).toBe('idle');
  });

  it('TTS and playback failures are distinguished and never leave the controller speaking', async () => {
    const t = setup();
    await t.voice.start();
    t.tts.fail = true;
    await t.voice.say('Hello.');
    expect(errors(t).at(-1)?.code).toBe('tts');
    t.tts.fail = false;
    const play = t.audio.play.bind(t.audio);
    t.audio.play = async () => {
      throw new Error('no output device');
    };
    await t.voice.say('Hello again.');
    expect(errors(t).at(-1)).toEqual({ type: 'error', code: 'playback', message: 'no output device' });
    expect(t.voice.state).toBe('armed');
    t.audio.play = play;
  });

  it('device error while listening aborts the turn with a device error', async () => {
    const t = setup({ trigger: 'push-to-talk' });
    await t.voice.start();
    t.voice.toggleListen();
    await until(() => t.audio.capturing);
    t.audio.emitError('stream lost');
    await until(() => errors(t).some((e) => e.code === 'device' && e.message === 'stream lost'));
    expect(t.audio.capturing).toBe(false);
    expect(t.voice.state).toBe('idle');
  });

  it('wake-word: a tap skips the wake phrase; hands-free (conversation): a tap mutes the microphone', async () => {
    const w = setup({ trigger: 'wake-word' });
    w.stt.texts.set(1, 'open mail');
    await w.voice.start();
    expect(w.voice.state).toBe('idle');
    w.voice.toggleListen();
    expect(w.voice.state).toBe('armed');
    w.audio.utter(700, 1);
    await until(() => w.session.sends.length === 1);
    const h = setup({ trigger: 'hands-free' });
    await h.voice.start();
    expect(h.voice.state).toBe('armed');
    h.voice.toggleListen();
    await until(() => h.voice.muted === true && !h.audio.capturing && h.voice.state === 'idle');
  });
});

describe('conversation mode ("Switch to voice")', () => {
  const tail = { echoTailMs: 20 };

  it('opens the mic at once whatever the trigger, loops hands-free, half-duplex while the answer plays, closes on leave', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    t.stt.texts.set(1, 'what time is it');
    t.stt.texts.set(2, 'and tomorrow');
    await t.voice.start();
    expect(t.audio.capturing).toBe(false);
    await t.voice.startConversation!();
    expect(t.voice.conversation).toBe(true);
    expect(t.audio.capturing).toBe(true);
    expect(t.audio.captureOpts).toMatchObject({ vad: true });
    expect(t.voice.state).toBe('armed');
    expect(t.events).toContainEqual({ type: 'conversation', active: true, muted: false });
    // turn 1
    t.audio.playbackSpeed = 0;
    t.audio.utter(900, 1);
    await until(() => t.session.sends.length === 1);
    expect(t.session.sends[0]).toMatchObject({ text: 'what time is it', opts: { via: 'voice' } });
    t.session.reply('a1', 'It is noon.');
    await until(() => t.voice.state === 'speaking' && t.audio.played.length > 0);
    // half-duplex: the microphone is closed while the answer plays (no echo can come in)
    expect(t.audio.capturing).toBe(false);
    t.audio.finishPlayback();
    await until(() => t.audio.capturing && t.voice.state === 'armed');
    // turn 2: the loop goes on without any click
    t.audio.utter(700, 2);
    await until(() => t.session.sends.length === 2);
    t.session.reply('a2', 'Rain.');
    await until(() => t.audio.played.length > 1);
    expect(t.audio.capturing).toBe(false);
    t.audio.finishPlayback();
    await until(() => t.audio.capturing && t.voice.state === 'armed');
    // leave: mic released, playback stopped, back to tap-to-talk
    await t.voice.stopConversation!();
    expect(t.voice.conversation).toBe(false);
    expect(t.audio.capturing).toBe(false);
    expect(t.voice.state).toBe('idle');
    expect(t.events.filter((e) => e.type === 'conversation').at(-1)).toEqual({ type: 'conversation', active: false, muted: false, reason: 'user' });
    expect(t.events.filter((e) => e.type === 'error')).toEqual([]);
  });

  it('leaving while the answer plays stops it at once and does not speak the rest of the task', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    t.stt.texts.set(1, 'long task');
    t.audio.playbackSpeed = 0;
    await t.voice.startConversation!();
    t.audio.utter(700, 1);
    await until(() => t.session.sends.length === 1);
    t.session.emit({ type: 'assistant-delta', id: 'a', delta: 'I will open the first window now. Then I will' });
    await until(() => t.audio.played.length === 1);
    await t.voice.stopConversation!();
    expect(t.audio.stopPlaybackCount).toBeGreaterThanOrEqual(1);
    expect(t.audio.capturing).toBe(false);
    const n = t.tts.texts.length;
    t.session.reply('b', 'A later answer of the same task.');
    await new Promise((r) => setTimeout(r, 40));
    expect(t.tts.texts.length).toBe(n);
  });

  it('with barge-in on (headset), the microphone stays open while the answer plays', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: true }, tail);
    t.stt.texts.set(1, 'hello');
    t.audio.playbackSpeed = 0;
    await t.voice.startConversation!();
    t.audio.utter(700, 1);
    await until(() => t.session.sends.length === 1);
    t.session.reply('a', 'Hi there.');
    await until(() => t.voice.state === 'speaking');
    expect(t.audio.capturing).toBe(true);
  });

  it('the mic button: mutes / unmutes while listening, interrupts the answer while it plays', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    t.stt.texts.set(1, 'tell me a story');
    t.audio.playbackSpeed = 0;
    await t.voice.startConversation!();
    t.voice.toggleListen!();
    await until(() => t.voice.muted && !t.audio.capturing && t.voice.state === 'idle');
    expect(t.events).toContainEqual({ type: 'conversation', active: true, muted: true });
    t.voice.toggleListen!();
    await until(() => !t.voice.muted && t.audio.capturing && t.voice.state === 'armed');
    t.audio.utter(700, 1);
    await until(() => t.session.sends.length === 1);
    t.session.reply('a', 'Once upon a time. There was a fox.');
    await until(() => t.voice.state === 'speaking' && t.audio.played.length > 0);
    t.voice.toggleListen!();
    await until(() => t.events.some((e) => e.type === 'barge-in'));
    expect(t.audio.stopPlaybackCount).toBeGreaterThanOrEqual(1);
    await until(() => t.audio.capturing && t.voice.state === 'armed');
  });

  it('a question from the agent is spoken and the next utterance answers it', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    t.stt.texts.set(1, 'send the mail');
    t.stt.texts.set(2, 'to Paul');
    await t.voice.startConversation!();
    t.audio.utter(700, 1);
    await until(() => t.session.sends.length === 1);
    t.session.emit({ type: 'question', id: 'q1', text: 'To whom?' });
    t.session.setStatus('awaiting-user');
    await until(() => t.tts.texts.includes('To whom?'));
    await until(() => t.audio.capturing && t.voice.state === 'armed');
    t.audio.utter(600, 2);
    await until(() => t.session.answers.length === 1);
    expect(t.session.answers[0]).toEqual(['q1', 'to Paul']);
    expect(t.session.sends.length).toBe(1);
  });

  it('a task paused by a takeover resumes on "reprends"', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    t.stt.texts.set(1, 'reprends');
    const resume = vi.spyOn(t.session, 'resume');
    await t.voice.startConversation!();
    t.session.setStatus('paused');
    t.audio.utter(600, 1);
    await until(() => resume.mock.calls.length === 1);
    expect(t.session.sends.length).toBe(0);
  });

  it('noise and long silences never produce an error; failures recover, three in a row end the mode clearly', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    await t.voice.startConversation!();
    for (let i = 0; i < 4; i++) t.audio.utter(500, 9); // transcribes to '' (noise)
    await until(() => t.stt.calls === 4);
    expect(t.events.filter((e) => e.type === 'error')).toEqual([]);
    expect(t.voice.state).toBe('armed');
    t.stt.fail = true;
    t.audio.utter(600, 1);
    await until(() => t.events.filter((e) => e.type === 'error').length === 1);
    await until(() => t.voice.state === 'armed' && t.voice.conversation);
    t.audio.utter(600, 1);
    t.audio.utter(600, 1);
    await until(() => !t.voice.conversation);
    expect(t.events.some((e) => e.type === 'error' && e.code === 'conversation-stopped')).toBe(true);
    expect(t.events.filter((e) => e.type === 'conversation').at(-1)).toMatchObject({ active: false, reason: 'errors' });
    expect(t.audio.capturing).toBe(false);
  });

  it('the hands-free trigger enters the mode on start; leaving it falls back to tap-to-talk', async () => {
    const t = setup({ trigger: 'hands-free', bargeIn: false }, tail);
    t.stt.texts.set(1, 'open mail');
    await t.voice.start();
    expect(t.voice.conversation).toBe(true);
    expect(t.audio.capturing).toBe(true);
    await t.voice.stopConversation!();
    expect(t.audio.capturing).toBe(false);
    t.voice.toggleListen!();
    await until(() => t.audio.capturing && t.voice.state === 'listening');
    // settings change that is not the trigger: stays out of the mode
    t.setVoice({ endOfSpeechMs: 800 });
    await new Promise((r) => setTimeout(r, 10));
    expect(t.voice.conversation).toBe(false);
  });

  it('choosing / leaving the hands-free trigger in Settings enters / leaves the mode', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    await t.voice.start();
    t.setVoice({ trigger: 'hands-free' });
    await until(() => t.voice.conversation && t.audio.capturing);
    t.setVoice({ trigger: 'push-to-talk' });
    await until(() => !t.voice.conversation && !t.audio.capturing);
  });

  it('a microphone that fails ends the mode with an error', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    await t.voice.startConversation!();
    t.audio.emitError('device unplugged');
    await until(() => !t.voice.conversation);
    expect(t.events).toContainEqual({ type: 'error', code: 'device', message: 'device unplugged' });
  });
});

describe('conversation mode: an unfinished request waits for its continuation', () => {
  const tail = { echoTailMs: 20 };
  const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('"… lancer Firefox et..." then "Fais la recherche…" within the window: ONE request, both parts', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    t.stt.texts.set(1, 'Est-ce que tu peux lancer Firefox et...');
    t.stt.texts.set(2, 'Fais la recherche sur les horaires du musée.');
    await t.voice.startConversation!();
    t.audio.utter(900, 1);
    await until(() => t.stt.calls === 1);
    await sleepMs(300); // the user's pause
    expect(t.session.sends).toHaveLength(0); // held, not sent
    expect(t.events.some((e) => e.type === 'final')).toBe(false); // nor shown as sent
    t.audio.utter(1200, 2);
    await until(() => t.session.sends.length === 1);
    await sleepMs(1700); // nothing else goes out afterwards
    expect(t.session.sends.map((s) => s.text)).toEqual(['Est-ce que tu peux lancer Firefox et fais la recherche sur les horaires du musée.']);
    expect(t.events.filter((e) => e.type === 'final')).toEqual([{ type: 'final', text: 'Est-ce que tu peux lancer Firefox et fais la recherche sur les horaires du musée.' }]);
  });

  it('the window ends while the user speaks again: waits for that utterance and joins it', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, { ...tail, continuationHoldMs: 200 });
    t.stt.texts.set(1, 'Open Firefox and');
    t.stt.texts.set(2, 'search for the museum opening hours.');
    await t.voice.startConversation!();
    t.audio.utter(800, 1);
    await until(() => t.stt.calls === 1);
    t.audio.emitSpeechStart(); // speaking again
    await sleepMs(400); // longer than the window
    expect(t.session.sends).toHaveLength(0);
    t.audio.utter(1500, 2);
    await until(() => t.session.sends.length === 1);
    expect(t.session.sends[0]!.text).toBe('Open Firefox and search for the museum opening hours.');
  });

  it('nothing follows: the first part goes out alone after the window, never later than 1.5 s', async () => {
    // even a configured window above the cap waits 1.5 s at most
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, { ...tail, continuationHoldMs: 5000 });
    t.stt.texts.set(1, 'Ouvre Firefox et euh');
    await t.voice.startConversation!();
    t.audio.utter(800, 1);
    await until(() => t.stt.calls === 1);
    const t0 = Date.now();
    await vi.waitFor(() => expect(t.session.sends).toHaveLength(1), { timeout: 2500, interval: 5 });
    const waited = Date.now() - t0;
    expect(waited).toBeGreaterThanOrEqual(1400);
    expect(waited).toBeLessThanOrEqual(1600);
    expect(t.session.sends[0]!.text).toBe('Ouvre Firefox et euh');
    expect(t.events).toContainEqual({ type: 'final', text: 'Ouvre Firefox et euh' });
  });

  it('the next utterance is not a continuation (noise, nothing transcribed): the held part goes out right after it', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, { ...tail, continuationHoldMs: 200 });
    t.stt.texts.set(1, 'Mach Firefox auf und');
    await t.voice.startConversation!();
    t.audio.utter(800, 1);
    await until(() => t.stt.calls === 1);
    t.audio.emitSpeechStart();
    await sleepMs(350);
    t.audio.utter(600, 9); // transcribes to nothing
    await until(() => t.session.sends.length === 1);
    expect(t.session.sends[0]!.text).toBe('Mach Firefox auf und');
  });

  it('a complete sentence is not delayed at all', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, tail);
    t.stt.texts.set(1, 'Est-ce que tu peux lancer Firefox ?');
    t.stt.texts.set(2, 'Open Firefox');
    await t.voice.startConversation!();
    t.audio.utter(900, 1);
    await until(() => t.stt.calls === 1);
    const t0 = Date.now();
    await until(() => t.session.sends.length === 1);
    expect(Date.now() - t0).toBeLessThan(100);
    t.session.setStatus('idle');
    t.audio.utter(700, 2); // no punctuation, no conjunction: complete too
    await until(() => t.stt.calls === 2);
    const t1 = Date.now();
    await until(() => t.session.sends.length === 2);
    expect(Date.now() - t1).toBeLessThan(100);
    expect(t.events.some((e) => e.type === 'notice' && e.code === 'continuation')).toBe(false);
  });

  it('"stop" after a held part drops it; leaving the mode drops a held part too', async () => {
    const t = setup({ trigger: 'push-to-talk', bargeIn: false }, { ...tail, continuationHoldMs: 300 });
    t.stt.texts.set(1, 'Open Firefox and');
    t.stt.texts.set(2, 'stop');
    await t.voice.startConversation!();
    t.audio.utter(800, 1);
    await until(() => t.stt.calls === 1);
    t.audio.utter(500, 2);
    await until(() => t.stt.calls === 2);
    await sleepMs(500);
    expect(t.session.sends).toHaveLength(0);
    t.audio.utter(800, 1);
    await until(() => t.stt.calls === 3);
    await t.voice.stopConversation!();
    await sleepMs(500);
    expect(t.session.sends).toHaveLength(0);
  });

  it('outside the conversation mode (tap to talk) nothing is held', async () => {
    const t = setup({ trigger: 'push-to-talk' });
    t.stt.texts.set(7, 'open firefox and');
    await t.voice.start();
    t.voice.pttDown();
    await until(() => t.audio.capturing);
    for (let i = 0; i < 4; i++) t.audio.emitRaw(pcmChunkFromInt16(new Int16Array(1600).fill(7), 16000));
    t.voice.pttUp();
    await until(() => t.stt.calls === 1);
    const t0 = Date.now();
    await until(() => t.session.sends.length === 1);
    expect(Date.now() - t0).toBeLessThan(100);
  });
});
