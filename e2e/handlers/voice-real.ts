/**
 * Scenario 13 (real audio path): STT/TTS on the real OpenAI API through the relay
 * (e2e/lib/openai-relay.ts, `$RELAY`); the microphone and the speaker are the PipeWire rig.
 * Env:
 *   E2E_VOICE_TRIGGER   push-to-talk (mic button = tap to talk, default) | hands-free
 *   E2E_VOICE_LANGUAGE  voice.language to seed; unset = not seeded (the app default applies);
 *                       E2E_VOICE_LANGUAGE_SET=1 also seeds languageSet (an explicit user choice)
 *   E2E_UI_LANGUAGE     general.language (default fr)
 *   E2E_STT_MODEL       whisper-1 | gpt-4o-mini-transcribe …   E2E_TTS_MODEL tts-1 …
 *   E2E_AGENT           mock (default: scripted French answer) | openai (real model through the relay)
 *   E2E_AGENT_MODEL     gpt-5.4-mini
 */
import { call, currentTask, type Scenario } from '../lib/util';

const trigger = process.env.E2E_VOICE_TRIGGER ?? 'push-to-talk';
const lang = process.env.E2E_VOICE_LANGUAGE;
const realAgent = process.env.E2E_AGENT === 'openai';
const scenario: Scenario = {
  settings: {
    general: { language: process.env.E2E_UI_LANGUAGE ?? 'fr' },
    providers: [
      { id: 'mock', kind: 'openai-compatible', label: 'Mock server', enabled: true, baseUrl: '$MOCK', apiKeyRef: 'mock-api-key' },
      { id: 'openai', kind: 'openai', label: 'OpenAI', enabled: true, baseUrl: '$RELAY/v1', apiKeyRef: 'mock-api-key' },
    ],
    voice: {
      enabled: true,
      engine: 'pipeline',
      trigger,
      speakResponses: true,
      // Saved "on" without bargeInSet = the old default: migrated to off (half-duplex), as on the
      // user's machine. E2E_BARGE_IN=1 seeds an explicit "on" (headset).
      bargeIn: true,
      ...(process.env.E2E_BARGE_IN === '1' ? { bargeInSet: true } : {}),
      endOfSpeechMs: 700,
      // E2E_ISOLATION (off|light|standard|strict|max) / E2E_DURING_TASK (commands|steer); unset = app defaults.
      // "Before this change" = E2E_ISOLATION=off E2E_DURING_TASK=steer.
      ...(process.env.E2E_ISOLATION ? { isolation: process.env.E2E_ISOLATION } : {}),
      ...(process.env.E2E_DURING_TASK ? { duringTask: process.env.E2E_DURING_TASK } : {}),
      // E2E_VOICE_LANGUAGE_SET=1: the user chose it (an unchosen "auto" is migrated to "ui").
      ...(lang !== undefined ? { language: lang, ...(process.env.E2E_VOICE_LANGUAGE_SET ? { languageSet: true } : {}) } : {}),
    },
    roles: {
      ...(realAgent ? { orchestrator: { providerId: 'openai', model: process.env.E2E_AGENT_MODEL ?? 'gpt-5.4-mini' } } : {}),
      // E2E_STT_ROLE_LANGUAGE: the old per-role "language hint" (must be migrated away, never sent)
      stt: {
        providerId: 'openai',
        model: process.env.E2E_STT_MODEL ?? 'whisper-1',
        ...(process.env.E2E_STT_ROLE_LANGUAGE ? { language: process.env.E2E_STT_ROLE_LANGUAGE } : {}),
      },
      tts: { providerId: 'openai', model: process.env.E2E_TTS_MODEL ?? 'tts-1', voice: 'alloy' },
    },
  },
  handler: (req) => {
    const task = currentTask(req);
    const t = task.text.toLowerCase();
    // Noisy cases of scenario 13: "Ouvre le navigateur et cherche la météo…" = a ~30 s task of
    // steps (waits and scrolls) during which noise, other voices and commands are played.
    if (/m[ée]t[ée]o|navigateur/.test(t)) {
      const steps = Number(process.env.E2E_TASK_STEPS ?? 12);
      if (task.results >= steps) return { delayMs: 300, text: 'Demain à Lyon : nuageux, quinze degrés.', toolCalls: [call('done', { summary: 'Demain à Lyon : nuageux, quinze degrés.' })] };
      // waits only: a click / scroll / key would hit the OpenDive panel in the sandbox (blocked)
      return { delayMs: 600, toolCalls: [call('wait', { seconds: 1.5 + (task.results % 3) * 0.5 })] };
    }
    if (/italie|italy/.test(t)) return { text: "La capitale de l'Italie est Rome." };    return { text: 'Douze plus trente font quarante-deux.' };
  },
};
export default scenario;
