/** Small, testable voice policies. */
import type { VoiceSettings } from '../contracts/settings';

/**
 * Should an assistant answer be spoken?
 * - never when voice is disabled or `speakResponses` is off;
 * - always when the user's message came by voice;
 * - for typed messages only when the user turned `alwaysSpeak` on (text in → text out).
 */
export function shouldSpeakResponse(voice: Pick<VoiceSettings, 'enabled' | 'speakResponses' | 'alwaysSpeak'>, via: 'voice' | 'text' | undefined): boolean {
  if (!voice.enabled || !voice.speakResponses) return false;
  if (via === 'voice') return true;
  return voice.alwaysSpeak === true;
}

/** `voice.language` value: the language the interface uses (default of new installs). */
export const VOICE_LANGUAGE_UI = 'ui';
/** `voice.language` value: let the recogniser detect the language (explicit choice only). */
export const VOICE_LANGUAGE_AUTO = 'auto';

/** `voice.language` → STT/TTS language option ("auto"/"ui"/"" → undefined, "fr-FR" kept). */
export function languageOption(lang: string | undefined): string | undefined {
  const l = lang?.trim();
  return !l || l.toLowerCase() === VOICE_LANGUAGE_AUTO || l.toLowerCase() === VOICE_LANGUAGE_UI ? undefined : l;
}

function systemLocale(): string | undefined {
  const nav = (globalThis as { navigator?: { language?: string } }).navigator;
  if (nav?.language) return nav.language;
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

/**
 * The language to ask the speech recogniser / synthesiser for, or undefined for automatic
 * detection. `ui` (the default) follows the interface language (`general.language`, or the system
 * locale when that is `system`): a French user is transcribed as French even when the audio is
 * poor, instead of Whisper guessing Korean or Japanese.
 */
export function resolveVoiceLanguage(
  s: { general: { language: string }; voice: Pick<VoiceSettings, 'language'> },
  locale: string | undefined = systemLocale(),
): string | undefined {
  const v = s.voice.language?.trim().toLowerCase();
  if (v === VOICE_LANGUAGE_UI || !v) {
    const ui = s.general.language === 'system' ? locale : s.general.language;
    const code = ui?.split(/[-_]/)[0]?.toLowerCase();
    return code && /^[a-z]{2,3}$/.test(code) ? code : undefined;
  }
  return languageOption(s.voice.language);
}
