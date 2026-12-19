/**
 * Scenario 13 (real audio path): STT/TTS on the real OpenAI API through the relay
 * (e2e/lib/openai-relay.ts, `$RELAY`); the microphone and the speaker are the PipeWire rig.
 * Env:
 *   E2E_VOICE_TRIGGER   push-to-talk (mic button = tap to talk, default) | hands-free
 *   E2E_VOICE_LANGUAGE  voice.language to seed; unset = not seeded (the app default applies);
 *                       E2E_VOICE_LANGUAGE_SET=1 also seeds languageSet (an explicit user choice)
 *   E2E_UI_LANGUAGE     general.language, seeded as the user's choice; unset = English (the app default)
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
    // Unset: the app default (English) as on a fresh profile; set: an explicit choice of the user.
    general: process.env.E2E_UI_LANGUAGE ? { language: process.env.E2E_UI_LANGUAGE, languageSet: true } : { language: 'en' },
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
      ...(process.env.E2E_DURING_TASK ? { duringTask: process.env.E2E_DURING_TASK, duringTaskSet: true } : {}),
      // E2E_REPLY_ALOUD=0: spoken answers off (the strip's speaker button), seeded.
      ...(process.env.E2E_REPLY_ALOUD === '0' ? { replyAloud: false } : {}),
      // E2E_VOICE_LANGUAGE_SET=1: the user chose it (an unchosen "auto" or "ui" is migrated to "system").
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
    const delayMs = Number(process.env.E2E_ANSWER_DELAY_MS ?? 0);
    // Lot V3, task-steer: the user's second request said while the meteo task runs ("Non, cherche
    // plutôt les horaires du musée") arrives as a steering message: the task switches to it.
    if (/mus[ée]e/.test(t)) {
      if (task.results >= 1) return { delayMs: 300, toolCalls: [call('done', { summary: 'Le musée est ouvert de neuf heures à dix-huit heures, tous les jours sauf le lundi.' })] };
      return { delayMs: 500, toolCalls: [call('wait', { seconds: 1 })] };
    }
    // a long spoken answer (the speaker button must stop it at once)
    // (E2E_LONG_ANSWER=1: any other request gets it — Whisper mishears the "mairie" fixture now and then)
    if (/mairie/.test(t) || (process.env.E2E_LONG_ANSWER === '1' && !/m[ée]t[ée]o|navigateur|погод|天気/.test(t))) {
      return {
        delayMs,
        text: 'Le site de la mairie propose les démarches en ligne, les horaires des services, les actualités de la ville et les menus des cantines. On y trouve aussi les comptes rendus des conseils municipaux, les offres d’emploi, et le formulaire pour signaler un problème sur la voie publique.',
      };
    }
    // Noisy cases of scenario 13: "Ouvre le navigateur et cherche la météo…" = a ~30 s task of
    // steps (waits and scrolls) during which noise, other voices and commands are played.
    // (also the weather request in Russian / Japanese: the non-Latin task-stop runs, E2E_TASK_REQUEST)
    if (/m[ée]t[ée]o|navigateur|погод|天気/.test(t)) {
      const steps = Number(process.env.E2E_TASK_STEPS ?? 12);
      if (task.results >= steps) return { delayMs: 300, text: 'Demain à Lyon : nuageux, quinze degrés.', toolCalls: [call('done', { summary: 'Demain à Lyon : nuageux, quinze degrés.' })] };
      // waits only: a click / scroll / key would hit the OpenDive panel in the sandbox (blocked)
      return { delayMs: 600, toolCalls: [call('wait', { seconds: 1.5 + (task.results % 3) * 0.5 })] };
    }
    if (/italie|italy/.test(t)) return { delayMs, text: "La capitale de l'Italie est Rome." };
    if (/douze|trente|12|30/.test(t)) return { delayMs, text: 'Douze plus trente font quarante-deux.' };
    // anything else (the human-variation set): a short answer
    return { delayMs, text: 'Bien reçu.' };
  },
};
export default scenario;
