/// <reference types="node" />
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderConfig } from '../../src/contracts/settings';
import { LlmError } from '../../src/llm/errors';
import { ScriptableFakeAudio, silentPcm } from '../../src/testing/fake-audio';
import { base64ToBytes, createSttEngine, createTtsEngine, pcmChunkFromInt16, type VoiceEngineDeps } from '../../src/voice/index';
import { startMockLlm, type MockLlm } from '../support/mock-llm-server';

let mock: MockLlm;
let eleven: Server;
let elevenUrl = '';
const elevenReqs: Array<{ url: string; headers: Record<string, unknown>; body: string }> = [];

beforeAll(async () => {
  mock = await startMockLlm({ apiKey: 'sk-test', transcriptionText: 'bonjour le monde' });
  // ElevenLabs-like server streaming raw PCM in 3 delayed pieces (odd sizes).
  eleven = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', async () => {
      elevenReqs.push({ url: req.url ?? '', headers: req.headers, body });
      if (req.headers['xi-api-key'] !== 'el-key') {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ detail: { message: 'Invalid API key' } }));
      }
      res.writeHead(200, { 'content-type': 'audio/pcm' });
      const pcm = Buffer.alloc(4801, 1);
      for (const [a, b] of [[0, 1001], [1001, 3000], [3000, 4801]] as const) {
        res.write(pcm.subarray(a, b));
        await new Promise((r) => setTimeout(r, 20));
      }
      res.end();
    });
  });
  await new Promise<void>((r) => eleven.listen(0, '127.0.0.1', r));
  elevenUrl = `http://127.0.0.1:${(eleven.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await mock.stop();
  eleven.close();
});
beforeEach(() => mock.reset());

function deps(providers: ProviderConfig[], keys: Record<string, string> = {}, audio?: ScriptableFakeAudio): VoiceEngineDeps {
  return { getProviders: () => providers, secrets: { get: async (n) => keys[n] ?? null }, fetch: globalThis.fetch, ...(audio ? { audio } : {}) };
}
const prov = (id: string, kind: ProviderConfig['kind'], baseUrl: string, extra: Partial<ProviderConfig> = {}): ProviderConfig => ({ id, kind, label: id, enabled: true, baseUrl, apiKeyRef: `key-${id}`, ...extra });
const speech = pcmChunkFromInt16(new Int16Array(16000).fill(100), 16000);
async function all<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

describe('cloud STT', () => {
  it('OpenAI-compatible: multipart WAV, model, language, bearer auth', async () => {
    const d = deps([prov('groq', 'groq', mock.baseUrl)], { 'key-groq': 'sk-test' });
    const stt = createSttEngine({ providerId: 'groq', model: 'whisper-large-v3-turbo' }, d);
    const r = await stt.transcribe(speech, { language: 'fr-FR' });
    expect(r).toEqual({ text: 'bonjour le monde', language: 'fr' });
    const req = mock.requests.at(-1)!;
    expect(req.path).toBe('/v1/audio/transcriptions');
    expect(req.headers.authorization).toBe('Bearer sk-test');
    expect(req.headers['content-type']).toMatch(/^multipart\/form-data; boundary=/);
    expect(req.form).toMatchObject({ model: 'whisper-large-v3-turbo', language: 'fr', response_format: 'verbose_json' });
    expect(req.form?.file).toBe('file:speech.wav:32044'); // 44-byte WAV header + 1 s of 16 kHz PCM
  });

  it('gpt-4o(-mini)-transcribe get response_format=json (verbose_json is Whisper-only)', async () => {
    const d = deps([prov('openai', 'openai', mock.baseUrl)], { 'key-openai': 'sk-test' });
    for (const model of ['gpt-4o-mini-transcribe', 'gpt-4o-transcribe']) {
      const r = await createSttEngine({ providerId: 'openai', model }, d).transcribe(speech);
      expect(r.text).toBe('bonjour le monde');
      expect(mock.requests.at(-1)!.form).toMatchObject({ model, response_format: 'json' });
    }
    await createSttEngine({ providerId: 'openai', model: 'whisper-1' }, d).transcribe(speech);
    expect(mock.requests.at(-1)!.form).toMatchObject({ model: 'whisper-1', response_format: 'verbose_json' });
  });

  it('invalid key → user-presentable LlmError', async () => {
    const d = deps([prov('openai', 'openai', mock.baseUrl, { label: 'OpenAI' })], { 'key-openai': 'wrong' });
    const err = await createSttEngine({ providerId: 'openai', model: 'whisper-1' }, d).transcribe(speech).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err.code).toBe('invalid-key');
    expect(err.message).toMatch(/OpenAI rejected the API key \(HTTP 401\)/);
  });

  it('missing key, unknown provider, unreachable', async () => {
    const official = prov('openai', 'openai', 'https://api.openai.com/v1', { label: 'OpenAI' });
    await expect(createSttEngine({ providerId: 'openai', model: 'whisper-1' }, deps([official])).transcribe(speech)).rejects.toThrow(/needs an API key/);
    await expect(createSttEngine({ providerId: 'gone', model: 'x' }, deps([])).transcribe(speech)).rejects.toThrow(/not configured any more/);
    const down = prov('local-srv', 'openai-compatible', 'http://127.0.0.1:9/v1', { apiKeyRef: undefined });
    const e = await createSttEngine({ providerId: 'local-srv', model: 'x' }, deps([down])).transcribe(speech).catch((x) => x);
    expect(e.code).toBe('unreachable');
  });

  it('Deepgram: WAV body, Token auth, detect_language, parses transcript', async () => {
    mock.setApiKey(undefined);
    mock.setRoute('POST /v1/listen', (req) => ({
      json: req.headers.authorization === 'Token dg-key' ? { results: { channels: [{ detected_language: 'en', alternatives: [{ transcript: 'open the door' }] }] } } : { err: 'no' },
      status: req.headers.authorization === 'Token dg-key' ? 200 : 401,
    }));
    const d = deps([prov('dg', 'deepgram', mock.origin)], { 'key-dg': 'dg-key' });
    const r = await createSttEngine({ providerId: 'dg', model: 'nova-3' }, d).transcribe(speech);
    expect(r).toEqual({ text: 'open the door', language: 'en' });
    const req = mock.requests.at(-1)!;
    expect(req.query).toMatchObject({ model: 'nova-3', detect_language: 'true' });
    expect(req.headers['content-type']).toBe('audio/wav');
    mock.setApiKey('sk-test');
  });
});

describe('cloud TTS', () => {
  it('OpenAI /audio/speech: JSON request, WAV response decoded to PCM', async () => {
    const d = deps([prov('openai', 'openai', mock.baseUrl)], { 'key-openai': 'sk-test' });
    const chunks = await all(createTtsEngine({ providerId: 'openai', model: 'gpt-4o-mini-tts', voice: 'nova', speed: 1.1 }, d).synthesize('Hello.'));
    const req = mock.requests.at(-1)!;
    expect(req.path).toBe('/v1/audio/speech');
    expect(req.json).toMatchObject({ model: 'gpt-4o-mini-tts', input: 'Hello.', voice: 'nova', response_format: 'pcm', speed: 1.1 });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.sampleRate === 24000)).toBe(true);
    const bytes = chunks.reduce((n, c) => n + base64ToBytes(c.dataBase64).length, 0);
    expect(bytes).toBe(Math.floor(24000 * 0.12) * 2); // the mock's 120 ms WAV, header stripped
  });

  it('ElevenLabs streaming PCM: chunks arrive progressively, sample-aligned', async () => {
    const d = deps([prov('el', 'elevenlabs', elevenUrl)], { 'key-el': 'el-key' });
    const tts = createTtsEngine({ providerId: 'el', model: 'eleven_flash_v2_5', voice: 'v123' }, d);
    const chunks = await all(tts.synthesize('Bonjour.', { language: 'fr' }));
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks.every((c) => base64ToBytes(c.dataBase64).length % 2 === 0)).toBe(true);
    expect(chunks.reduce((n, c) => n + base64ToBytes(c.dataBase64).length, 0)).toBe(4800);
    const r = elevenReqs.at(-1)!;
    expect(r.url).toBe('/v1/text-to-speech/v123/stream?output_format=pcm_24000');
    expect(JSON.parse(r.body)).toEqual({ text: 'Bonjour.', model_id: 'eleven_flash_v2_5', language_code: 'fr' });
    const bad = deps([prov('el', 'elevenlabs', elevenUrl)], { 'key-el': 'nope' });
    await expect(all(createTtsEngine({ providerId: 'el', model: 'm' }, bad).synthesize('x'))).rejects.toMatchObject({ code: 'invalid-key' });
  });

  it('abort stops a stream', async () => {
    const d = deps([prov('el', 'elevenlabs', elevenUrl)], { 'key-el': 'el-key' });
    const ac = new AbortController();
    const got = [];
    for await (const c of createTtsEngine({ providerId: 'el', model: 'm' }, d).synthesize('x', { signal: ac.signal })) {
      got.push(c);
      ac.abort();
    }
    expect(got.length).toBe(1);
  });
});

describe('local engines', () => {
  it('STT and sentence-by-sentence TTS go through the native audio API', async () => {
    const audio = new ScriptableFakeAudio();
    audio.transcribeImpl = async (_a, o) => ({ text: ' salut ', language: o?.language ?? 'fr' });
    const d = deps([], {}, audio);
    expect(await createSttEngine(null, d).transcribe(speech, { language: 'fr' })).toEqual({ text: 'salut', language: 'fr' });
    expect(audio.callsOf('localTranscribe')[0]!.args[1]).toEqual({ model: 'whisper-base', language: 'fr' });
    const chunks = await all(createTtsEngine({ providerId: 'local', model: 'supertonic-3', voice: 'F2' }, d).synthesize('One. Two! Three?', { language: 'en-US' }));
    expect(chunks).toHaveLength(3);
    expect(audio.callsOf('localSynthesize').map((c) => c.args)).toEqual([
      ['One.', { model: 'supertonic-3', voice: 'F2', language: 'en' }],
      ['Two!', { model: 'supertonic-3', voice: 'F2', language: 'en' }],
      ['Three?', { model: 'supertonic-3', voice: 'F2', language: 'en' }],
    ]);
    audio.synthesizeImpl = async () => {
      throw new Error('The local voice model "supertonic-3" is not installed. Download it in Settings → Voice.');
    };
    await expect(all(createTtsEngine(null, d).synthesize('Hi.'))).rejects.toThrow(/not installed/);
    expect(silentPcm(10).sampleRate).toBe(16000);
  });
});
