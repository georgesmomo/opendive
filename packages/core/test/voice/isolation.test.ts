import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, AgentSession, AgentStatus, SendOptions } from '../../src/contracts/agent';
import type { PcmChunk, SegmentStats } from '../../src/contracts/platform';
import type { Settings, VoiceSettings } from '../../src/contracts/settings';
import type { SttEngine, TtsEngine, VoiceEvent } from '../../src/contracts/voice';
import { ScriptableFakeAudio, silentPcm } from '../../src/testing/fake-audio';
import { makeTestSettings } from '../../src/testing/settings-fixture';
import {
  base64ToBytes,
  busyIsolation,
  createVoiceController,
  focusNearVoice,
  pcmChunkFromInt16,
  gateUtterance,
  isClearSentence,
  isLikelyHallucination,
  isNoiseTranscript,
  NearVoiceTracker,
  resolveIsolation,
  taskCommand,
  taskCommandIn,
} from '../../src/voice/index';

const near = (o: Partial<SegmentStats> = {}): SegmentStats => ({
  isolation: 'standard',
  voicedMs: 900,
  voiceDbfs: -22,
  noiseDbfs: -40,
  snrDb: 25,
  voiceProb: 0.92,
  denoised: false,
  ...o,
});

describe('noise transcripts', () => {
  it("drops the user's first take of 18/12 and other spelled-out / filler junk", () => {
    for (const t of ['L.O.U.T.E.S.T.E.S.', 'L. O. U. T. E.', 'A B C D', 'Merci.', 'Merci beaucoup !', '[Musique]', '(applaudissements)', '♪♪', '...', 'Hmm.', 'Sous-titrage ST’ 501', 'DESU DESU DESU DESU', '대쓰 대쓰 대쓰', 'Thank you for watching.']) {
      expect(isNoiseTranscript(t), t).toBe(true);
    }
    expect(isNoiseTranscript('감사합니다', 'fr')).toBe(true);
    expect(isLikelyHallucination('L.O.U.T.E.S.T.E.S.')).toBe(true);
  });
  it('keeps real requests and short answers', () => {
    for (const t of ['Lance Firefox.', 'Combien font 12 plus 30 ?', 'oui', 'non', 'Arrête !', 'E.T.', 'Ouvre la calculatrice', 'ok']) {
      expect(isNoiseTranscript(t, 'fr'), t).toBe(false);
    }
  });
});

describe('spoken task commands', () => {
  it('recognises stop / pause / resume in French and English, with fillers and repeats', () => {
    expect(taskCommand('Arrête !')).toBe('stop');
    expect(taskCommand('Arrête, arrête.')).toBe('stop');
    expect(taskCommand('Stop.')).toBe('stop');
    expect(taskCommand('Annule.')).toBe('stop');
    expect(taskCommand('Attends.')).toBe('pause');
    expect(taskCommand('Pause')).toBe('pause');
    expect(taskCommand('Wait a second')).toBe('pause');
    expect(taskCommand('Reprends.')).toBe('resume');
    expect(taskCommand('Continue !')).toBe('resume');
    expect(taskCommand('ok arrête maintenant')).toBe('stop');
  });
  it('a command cut together with another voice still counts when it ends or starts the utterance', () => {
    expect(taskCommandIn('… et du soleil dans le sud. Arrête !')).toBe('stop');
    expect(taskCommandIn('Attends, les marchés financiers ont terminé')).toBe('pause');
    expect(taskCommandIn('il faut arrêter de chercher sur ce site')).toBeNull();
    expect(taskCommandIn('Oui.', ['stop'])).toBeNull();
  });
  it('a sentence that merely contains a command word is not a command', () => {
    expect(taskCommand("arrête-toi sur la page d'accueil et cherche les prix")).toBeNull();
    expect(taskCommand('je voudrais une pause café')).toBeNull();
    expect(taskCommand('Merci.')).toBeNull();
  });
  it('yes / no only when asked for', () => {
    expect(taskCommand('Oui, vas-y', ['yes', 'no'])).toBe('yes');
    expect(taskCommand('Non.', ['yes', 'no'])).toBe('no');
    expect(taskCommand('Oui')).toBeNull();
  });
  it('clear sentences (steering, opt-in)', () => {
    expect(isClearSentence('utilise plutôt Chrome')).toBe(true);
    expect(isClearSentence('euh')).toBe(false);
    expect(isClearSentence('oui ok')).toBe(false);
  });
});

describe('near-voice focus', () => {
  const tone = (ms: number, amp: number) => Array.from({ length: 16 * ms }, (_, i) => Math.round(amp * 32767 * Math.sin((2 * Math.PI * 200 * i) / 16000)));
  const rmsDb = (s: Int16Array, a: number, b: number) => {
    let e = 0;
    for (let i = a; i < b; i++) e += (s[i]! / 32768) ** 2;
    return 10 * Math.log10(e / (b - a));
  };
  it('turns a far voice before / after the near one down by 30 dB, keeps the near one', () => {
    const s = Int16Array.from([...tone(1000, 0.14), ...tone(1000, 0.008)]); // -20 dBFS then -45 dBFS
    const { chunk, attenuatedMs } = focusNearVoice(pcmChunkFromInt16(s, 16000), 'standard');
    const out = new Int16Array(base64ToBytes(chunk.dataBase64).buffer.slice(0));
    expect(attenuatedMs).toBeGreaterThan(700);
    expect(rmsDb(out, 0, 15000)).toBeCloseTo(rmsDb(s, 0, 15000), 1);
    expect(rmsDb(out, 20000, 32000)).toBeLessThan(rmsDb(s, 20000, 32000) - 25);
  });
  it('changes nothing when it is all one voice, or at light / off', () => {
    const s = Int16Array.from(tone(2000, 0.1));
    expect(focusNearVoice(pcmChunkFromInt16(s, 16000), 'max').attenuatedMs).toBe(0);
    const mixed = Int16Array.from([...tone(1000, 0.14), ...tone(1000, 0.008)]);
    expect(focusNearVoice(pcmChunkFromInt16(mixed, 16000), 'light').attenuatedMs).toBe(0);
  });
});

describe('near-voice gate', () => {
  it('rejects short, unsure, low-snr, quiet and far utterances by level', () => {
    expect(gateUtterance(near(), 'standard', null)).toEqual({ ok: true });
    expect(gateUtterance(undefined, 'max', -20)).toEqual({ ok: true });
    expect(gateUtterance(near({ voicedMs: 120 }), 'standard', null)).toMatchObject({ ok: false, why: 'short' });
    expect(gateUtterance(near({ voiceProb: 0.5 }), 'standard', null)).toMatchObject({ ok: false, why: 'unsure' });
    expect(gateUtterance(near({ snrDb: 7 }), 'standard', null)).toMatchObject({ ok: false, why: 'snr' });
    expect(gateUtterance(near({ snrDb: 7 }), 'light', null)).toEqual({ ok: true });
    expect(gateUtterance(near({ voiceDbfs: -58 }), 'standard', null)).toMatchObject({ ok: false, why: 'quiet' });
    // a TV across the room, 11+ dB below the user's voice
    expect(gateUtterance(near({ voiceDbfs: -32.5 }), 'standard', -22)).toEqual({ ok: true });
    expect(gateUtterance(near({ voiceDbfs: -33.5 }), 'standard', -22)).toMatchObject({ ok: false, why: 'far' });
    expect(gateUtterance(near({ voiceDbfs: -30 }), 'max', -22)).toMatchObject({ ok: false, why: 'far' });
    expect(gateUtterance(near({ voiceDbfs: -36 }), 'off', -22)).toEqual({ ok: true });
  });
  it('a running task uses at least the strict level', () => {
    expect(busyIsolation('light')).toBe('strict');
    expect(busyIsolation('standard')).toBe('strict');
    expect(busyIsolation('max')).toBe('max');
    expect(busyIsolation('off')).toBe('off');
    expect(resolveIsolation({})).toBe('strict');
    expect(resolveIsolation({ isolation: 'max' })).toBe('max');
  });
  it("learns the user's voice level, up fast, down slowly, relaxing over time", () => {
    let t = 0;
    const tr = new NearVoiceTracker(() => t);
    expect(tr.level()).toBeNull();
    tr.learn({ voiceDbfs: -30, voicedMs: 800 });
    expect(tr.level()).toBe(-30);
    tr.learn({ voiceDbfs: -20, voicedMs: 800 });
    expect(tr.level()).toBe(-25);
    tr.learn({ voiceDbfs: -35, voicedMs: 800 });
    expect(tr.level()).toBeCloseTo(-26.5, 1);
    tr.learn({ voiceDbfs: -10, voicedMs: 100 }); // too short: ignored
    expect(tr.level()).toBeCloseTo(-26.5, 1);
    t = 5 * 60_000;
    expect(tr.level()).toBeCloseTo(-31.5, 1);
    t = 60 * 60_000;
    expect(tr.level()).toBeCloseTo(-36.5, 1);
  });
});

// ───────────── controller: what speech does while a task runs ─────────────

class TaskSession implements AgentSession {
  readonly id = 's1';
  status: AgentStatus = 'idle';
  mode = 'act' as const;
  sends: string[] = [];
  answers: Array<[string, string]> = [];
  confirms: Array<[string, boolean]> = [];
  stops = 0;
  pauses = 0;
  resumes = 0;
  private l = new Set<(e: AgentEvent) => void>();
  async send(text: string, _opts?: SendOptions) {
    this.sends.push(text);
    this.emit({ type: 'user-message', id: `u${this.sends.length}`, text, via: 'voice' });
    this.setStatus('acting');
  }
  async stop() {
    this.stops++;
    this.setStatus('idle');
  }
  pause() {
    this.pauses++;
    this.setStatus('paused');
  }
  resume() {
    this.resumes++;
    this.setStatus('thinking');
  }
  confirm(id: string, ok: boolean) {
    this.confirms.push([id, ok]);
    this.emit({ type: 'confirmation-resolved', id, approved: ok });
    this.setStatus('acting');
  }
  answer(id: string, text: string) {
    this.answers.push([id, text]);
    this.setStatus('thinking');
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
}

class Stt implements SttEngine {
  id = 'fake-stt';
  texts = new Map<number, string>();
  calls = 0;
  async transcribe(audio: PcmChunk) {
    this.calls++;
    const b = base64ToBytes(audio.dataBase64);
    return { text: this.texts.get(b.length >= 2 ? b[0]! | (b[1]! << 8) : 0) ?? '', language: 'fr' };
  }
}
class Tts implements TtsEngine {
  id = 'fake-tts';
  texts: string[] = [];
  async *synthesize(text: string) {
    this.texts.push(text);
    yield silentPcm(100, 24000);
  }
}

function setup(voice: Partial<VoiceSettings> = {}) {
  let settings: Settings = makeTestSettings({ voice: { enabled: true, trigger: 'hands-free', speakResponses: true, bargeIn: false, ...voice } as VoiceSettings });
  const audio = new ScriptableFakeAudio();
  const session = new TaskSession();
  const stt = new Stt();
  const events: VoiceEvent[] = [];
  const cbs = new Set<() => void>();
  const voiceCtl = createVoiceController({
    platform: { audio, secrets: { get: async () => null, set: async () => {}, delete: async () => {}, backend: async () => 'file' }, fetch: globalThis.fetch },
    session,
    getSettings: () => settings,
    stt,
    tts: new Tts(),
    onSettingsChange: (cb) => {
      cbs.add(cb);
      return () => cbs.delete(cb);
    },
    options: { pttTailMs: 0, speechCheck: false, echoTailMs: 0 },
  });
  voiceCtl.on((e) => events.push(e));
  const setVoice = (p: Partial<VoiceSettings>) => {
    settings = { ...settings, voice: { ...settings.voice, ...p } };
    for (const cb of cbs) cb();
  };
  return { voice: voiceCtl, audio, session, stt, events, setVoice, ignored: () => events.filter((e) => e.type === 'ignored') };
}

const until = (f: () => unknown) => vi.waitFor(() => expect(f()).toBeTruthy(), { timeout: 2000, interval: 5 });
const settle = () => new Promise((r) => setTimeout(r, 30));

describe('conversation mode while a task runs', () => {
  it('noise, other voices and follow-up speech never steer, pause or stop it (default rule)', async () => {
    const t = setup();
    await t.voice.start();
    expect(t.voice.conversation).toBe(true);
    t.session.setStatus('acting');
    t.stt.texts.set(1, 'L.O.U.T.E.S.T.E.S.');
    t.stt.texts.set(2, 'Merci.');
    t.stt.texts.set(3, 'et ensuite cherche le prix');
    t.stt.texts.set(4, 'continue'); // "continue" while NOT paused: nothing to resume
    t.audio.utter(900, 1, near()); // noise transcript
    t.audio.utter(600, 2, near());
    t.audio.utter(1500, 3, near()); // the user's own follow-up sentence
    t.audio.utter(7000, 9, near()); // long speech: not even transcribed
    t.audio.utter(900, 8, near({ voiceProb: 0.4 })); // keyboard-like: rejected before the STT
    t.audio.utter(700, 4, near());
    await until(() => t.ignored().length >= 6);
    await settle();
    expect(t.session.sends).toEqual([]);
    expect(t.session.stops + t.session.pauses + t.session.resumes).toBe(0);
    expect(t.stt.calls).toBe(4); // the long one and the keyboard never reached the STT
    expect(t.ignored().map((e) => (e as { reason: string }).reason).sort()).toEqual(['busy', 'busy', 'busy', 'far-voice', 'noise-transcript', 'noise-transcript'].sort());
    expect(t.events.some((e) => e.type === 'error')).toBe(false);
  });

  it('a task started by voice does not hold later utterances until it ends (send resolves at the end)', async () => {
    const t = setup();
    let finish = () => {};
    t.session.send = async (text: string) => {
      t.session.sends.push(text);
      t.session.setStatus('acting');
      await new Promise<void>((r) => (finish = r)); // the whole task
    };
    await t.voice.start();
    t.stt.texts.set(1, 'Ouvre le navigateur et cherche la météo');
    t.stt.texts.set(2, 'Arrête !');
    t.audio.utter(2000, 1, near());
    await until(() => t.session.sends.length === 1);
    t.audio.utter(700, 2, near());
    await until(() => t.session.stops === 1); // while send() is still pending
    finish();
  });

  it('a spoken "arrête" stops it; "attends" pauses, "reprends" resumes', async () => {
    const t = setup();
    await t.voice.start();
    t.session.setStatus('acting');
    t.stt.texts.set(1, 'Attends.');
    t.stt.texts.set(2, 'Reprends.');
    t.stt.texts.set(3, 'Arrête !');
    t.audio.utter(700, 1, near());
    await until(() => t.session.pauses === 1);
    expect(t.session.status).toBe('paused');
    t.audio.utter(700, 2, near());
    await until(() => t.session.resumes === 1);
    t.session.setStatus('acting');
    t.audio.utter(700, 3, near());
    await until(() => t.session.stops === 1);
    expect(t.session.sends).toEqual([]);
    expect(t.events.filter((e) => e.type === 'task-command').map((e) => (e as { command: string }).command)).toEqual(['pause', 'resume', 'stop']);
  });

  it('a far voice cannot stop it once the user voice level is known', async () => {
    const t = setup({ isolation: 'standard' });
    await t.voice.start();
    t.stt.texts.set(1, 'Ouvre la calculatrice');
    t.audio.utter(1200, 1, near({ voiceDbfs: -22 })); // the user: starts a task, level learnt
    await until(() => t.session.sends.length === 1);
    expect(t.session.status).toBe('acting');
    t.stt.texts.set(2, 'Stop.');
    t.audio.utter(700, 2, near({ voiceDbfs: -36 })); // a TV saying "stop" 14 dB lower: strict while busy
    await until(() => t.ignored().length === 1);
    expect(t.session.stops).toBe(0);
    expect(t.stt.calls).toBe(1);
    t.audio.utter(700, 2, near({ voiceDbfs: -24 })); // the user
    await until(() => t.session.stops === 1);
  });

  it('a question is answered by the next utterance; a confirmation by yes / no', async () => {
    const t = setup();
    await t.voice.start();
    t.session.setStatus('acting');
    t.session.emit({ type: 'question', id: 'q1', text: 'Quel site ?' });
    t.session.setStatus('awaiting-user');
    t.stt.texts.set(1, 'le site de la mairie');
    t.audio.utter(1500, 1, near());
    await until(() => t.session.answers.length === 1);
    expect(t.session.answers[0]).toEqual(['q1', 'le site de la mairie']);
    t.session.setStatus('acting');
    t.session.emit({ type: 'confirmation-request', id: 'c1', call: { id: 'x', name: 'click', input: {} } as never });
    t.session.setStatus('awaiting-confirmation');
    t.stt.texts.set(2, 'Merci de bien vouloir');
    t.stt.texts.set(3, 'Oui, vas-y.');
    t.audio.utter(900, 2, near()); // not a yes / no: the confirmation stays pending
    await until(() => t.ignored().length === 1);
    expect(t.session.confirms).toEqual([]);
    t.audio.utter(700, 3, near());
    await until(() => t.session.confirms.length === 1);
    expect(t.session.confirms[0]).toEqual(['c1', true]);
  });

  it('steering is an explicit option and needs a clear sentence', async () => {
    const t = setup({ duringTask: 'steer' });
    await t.voice.start();
    t.session.setStatus('acting');
    t.stt.texts.set(1, 'bon ben');
    t.stt.texts.set(2, 'utilise plutôt Chrome');
    t.audio.utter(700, 1, near());
    await until(() => t.ignored().length === 1);
    expect((t.ignored()[0] as { reason: string }).reason).toBe('unclear');
    t.audio.utter(1400, 2, near());
    await until(() => t.session.sends.length === 1);
    expect(t.session.sends).toEqual(['utilise plutôt Chrome']);
  });

  it('outside a task, a far voice or a short burst never starts one', async () => {
    const t = setup({ isolation: 'strict' });
    await t.voice.start();
    t.stt.texts.set(1, 'Ouvre Firefox');
    t.audio.utter(1000, 1, near({ voicedMs: 300 })); // strict wants 360 ms of near voice
    t.audio.utter(1000, 1, near({ snrDb: 10 }));
    await until(() => t.ignored().length === 2);
    expect(t.stt.calls).toBe(0);
    expect(t.session.sends).toEqual([]);
    t.audio.utter(1000, 1, near());
    await until(() => t.session.sends.length === 1);
  });

  it('strict, before the user spoke: a TV voice talking first is far; a quiet user gets a hint', async () => {
    const t = setup({ isolation: 'strict' });
    await t.voice.start();
    t.stt.texts.set(1, 'Et maintenant la météo de demain');
    t.audio.utter(3000, 1, near({ voiceDbfs: -36 })); // the TV, nobody spoke yet
    t.audio.utter(3000, 1, near({ voiceDbfs: -37 }));
    await until(() => t.ignored().length === 2);
    expect(t.stt.calls).toBe(0);
    expect(t.events.some((e) => e.type === 'notice' && e.code === 'quiet-voice')).toBe(true);
    t.audio.utter(3000, 1, near({ voiceDbfs: -25 })); // a normal near voice
    await until(() => t.session.sends.length === 1);
  });

  it('applies a new isolation level live and forwards the meter', async () => {
    const t = setup();
    await t.voice.start();
    expect(t.audio.captureOpts?.isolation).toBe('strict');
    const starts = t.audio.callsOf('startCapture').length;
    t.setVoice({ isolation: 'max' });
    await until(() => t.audio.isolation === 'max');
    expect(t.audio.callsOf('startCapture').length).toBe(starts); // no capture restart
    t.audio.emitActivity({ level: 0.5, voice: 0.9, speech: true, levelDbfs: -22, noiseDbfs: -40, isolation: 'max' });
    expect(t.events).toContainEqual({ type: 'activity', activity: { level: 0.5, voice: 0.9, speech: true, levelDbfs: -22, noiseDbfs: -40, isolation: 'max' } });
  });
});
