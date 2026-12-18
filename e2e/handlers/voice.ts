/** Scenario 8: voice. STT and TTS are bound to the mock server (/audio/transcriptions, /audio/speech). */
import type { Scenario } from '../lib/util';

const scenario: Scenario = {
  transcriptionText: 'compute twelve plus thirty',
  settings: {
    voice: { enabled: true, trigger: 'push-to-talk', speakResponses: true, alwaysSpeak: true, language: 'en' },
    roles: {
      stt: { providerId: 'mock', model: 'whisper-1', language: 'en' },
      tts: { providerId: 'mock', model: 'tts-1', voice: 'alloy' },
    },
  },
  handler: () => ({ text: 'Twelve plus thirty is forty-two.' }),
};
export default scenario;
