/// <reference types="node" />
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderConfig } from '../../src/contracts/settings';
import { ScriptableFakeAudio } from '../../src/testing/fake-audio';
import { chunkDurationMs, matchesSttSample, sttTestSample, testSpeechRole, TTS_TEST_PHRASE, type VoiceEngineDeps } from '../../src/voice/index';
import { startMockLlm, type MockLlm } from '../support/mock-llm-server';

let mock: MockLlm;
beforeAll(async () => {
  mock = await startMockLlm({ apiKey: 'sk-test', transcriptionText: 'Hello world.' });
});
afterAll(async () => {
  await mock.stop();
});
beforeEach(() => mock.reset());

const prov = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({ id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, baseUrl: mock.baseUrl, apiKeyRef: 'key-openai', ...over });
function deps(providers: ProviderConfig[], keys: Record<string, string> = { 'key-openai': 'sk-test' }, audio?: ScriptableFakeAudio): VoiceEngineDeps {
  return { getProviders: () => providers, secrets: { get: async (n) => keys[n] ?? null }, fetch: globalThis.fetch, ...(audio ? { audio } : {}) };
}

describe('bundled STT sample', () => {
  it('is a short mono 16 kHz PCM clip', () => {
    const s = sttTestSample();
    expect(s.sampleRate).toBe(16000);
    const ms = chunkDurationMs(s);
    expect(ms).toBeGreaterThan(300);
    expect(ms).toBeLessThan(3000);
    expect(matchesSttSample('Hello, world!')).toBe(true);
    expect(matchesSttSample('Goodbye')).toBe(false);
  });
});

describe('testSpeechRole: tts', () => {
  it('synthesises the two-word sentence with the configured model and voice, and reports bytes and duration', async () => {
    const r = await testSpeechRole('tts', { providerId: 'openai', model: 'tts-1-hd', voice: 'nova' }, deps([prov()]));
    expect(r.ok).toBe(true);
    expect(r.audioBytes).toBeGreaterThan(0);
    expect(r.audioMs).toBeGreaterThan(0);
    expect(r.latencyMs).toBeGreaterThanOrEqual(0);
    const req = mock.requests.at(-1)!;
    expect(req.path).toBe('/v1/audio/speech');
    expect(req.json).toMatchObject({ model: 'tts-1-hd', voice: 'nova', input: TTS_TEST_PHRASE });
  });

  it('uses the phrase given by the UI', async () => {
    await testSpeechRole('tts', { providerId: 'openai', model: 'tts-1' }, deps([prov()]), { phrase: 'Ça marche' });
    expect(mock.requests.at(-1)!.json).toMatchObject({ input: 'Ça marche' });
  });

  it('reports the provider error readably (rejected key)', async () => {
    const r = await testSpeechRole('tts', { providerId: 'openai', model: 'tts-1' }, deps([prov()], { 'key-openai': 'wrong' }));
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('invalid-key');
    expect(r.error?.message).toMatch(/OpenAI rejected the API key \(HTTP 401\)/);
  });

  it('reports a missing provider and an unreachable server', async () => {
    const gone = await testSpeechRole('tts', { providerId: 'gone', model: 'x' }, deps([]));
    expect(gone).toMatchObject({ ok: false, error: { code: 'unknown-provider' } });
    const down = await testSpeechRole('tts', { providerId: 'srv', model: 'x' }, deps([prov({ id: 'srv', kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1', apiKeyRef: undefined })]));
    expect(down).toMatchObject({ ok: false, error: { code: 'unreachable' } });
  });

  it('local engine goes through the native audio module', async () => {
    const audio = new ScriptableFakeAudio();
    const r = await testSpeechRole('tts', { providerId: 'local', model: 'supertonic-3' }, deps([], {}, audio));
    expect(r.ok).toBe(true);
    expect(r.audioBytes).toBeGreaterThan(0);
  });
});

describe('testSpeechRole: stt', () => {
  it('transcribes the bundled sample with the configured model, forcing English', async () => {
    const r = await testSpeechRole('stt', { providerId: 'openai', model: 'gpt-4o-mini-transcribe', language: 'fr' }, deps([prov()]));
    expect(r).toMatchObject({ ok: true, transcript: 'Hello world.' });
    const req = mock.requests.at(-1)!;
    expect(req.path).toBe('/v1/audio/transcriptions');
    expect(req.form).toMatchObject({ model: 'gpt-4o-mini-transcribe', language: 'en', response_format: 'json' });
    expect(String(req.form?.file)).toMatch(/^file:speech\.wav:\d+$/);
  });

  it('fails readably on an empty transcript and on a rejected key', async () => {
    mock.setRoute('POST /v1/audio/transcriptions', () => ({ json: { text: '  ' } }));
    const empty = await testSpeechRole('stt', { providerId: 'openai', model: 'whisper-1' }, deps([prov()]));
    expect(empty).toMatchObject({ ok: false, error: { code: 'empty-transcript' } });
    mock.reset();
    const bad = await testSpeechRole('stt', { providerId: 'openai', model: 'whisper-1' }, deps([prov()], { 'key-openai': 'nope' }));
    expect(bad).toMatchObject({ ok: false, error: { code: 'invalid-key' } });
  });

  it('realtime is not tested here', async () => {
    expect(await testSpeechRole('realtime', { providerId: 'openai', model: 'gpt-realtime-mini' }, deps([prov()]))).toEqual({ ok: false, deferred: 'voice' });
  });
});
