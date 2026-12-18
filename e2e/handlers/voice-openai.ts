/**
 * Scenario 10 (real OpenAI voice): STT and TTS go to the real OpenAI API through the local relay
 * (e2e/lib/openai-relay.ts, `$RELAY`); the chat part is the mock server.
 * Env: E2E_VOICE_TRIGGER (push-to-talk | hands-free), E2E_STT_MODEL, E2E_TTS_MODEL.
 */
import type { Scenario } from '../lib/util';

const trigger = process.env.E2E_VOICE_TRIGGER ?? 'push-to-talk';
const scenario: Scenario = {
  settings: {
    providers: [
      { id: 'mock', kind: 'openai-compatible', label: 'Mock server', enabled: true, baseUrl: '$MOCK', apiKeyRef: 'mock-api-key' },
      // A real OpenAI provider, but reached through the relay (the relay holds the real key; the
      // app sends the dummy e2e key, which the relay replaces).
      { id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, baseUrl: '$RELAY/v1', apiKeyRef: 'mock-api-key' },
    ],
    voice: { enabled: true, engine: 'pipeline', trigger, speakResponses: true, bargeIn: true, language: 'auto', endOfSpeechMs: 700 },
    roles: {
      stt: { providerId: 'openai', model: process.env.E2E_STT_MODEL ?? 'whisper-1' },
      tts: { providerId: 'openai', model: process.env.E2E_TTS_MODEL ?? 'tts-1', voice: 'alloy' },
    },
  },
  handler: () => ({ text: 'Twelve plus thirty is forty-two.' }),
};
export default scenario;
