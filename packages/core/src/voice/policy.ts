/** Small, testable voice policies. */
import type { VoiceSettings } from '../contracts/settings';
import { languageInfo, matchLocale } from '../i18n/languages';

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

/** `voice.language` value: the desktop's language when speech recognition supports it (default since 0.4.2). */
export const VOICE_LANGUAGE_SYSTEM = 'system';
/** `voice.language` value: the language the interface uses (explicit choice; default until 0.4.1). */
export const VOICE_LANGUAGE_UI = 'ui';
/** `voice.language` value: let the recogniser detect the language (explicit choice only). */
export const VOICE_LANGUAGE_AUTO = 'auto';

/**
 * Languages the speech recognisers accept as a language hint (the ISO 639-1 list documented for
 * Whisper / gpt-4o-transcribe). The "system" voice language uses the desktop locale only when it
 * is one of these.
 */
export const SPEECH_LANGUAGES: readonly string[] = [
  'af', 'ar', 'az', 'be', 'bg', 'bs', 'ca', 'cs', 'cy', 'da', 'de', 'el', 'en', 'es', 'et', 'fa', 'fi', 'fr', 'gl', 'he',
  'hi', 'hr', 'hu', 'hy', 'id', 'is', 'it', 'ja', 'kk', 'kn', 'ko', 'lt', 'lv', 'mi', 'mk', 'mr', 'ms', 'ne', 'nl', 'no',
  'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sr', 'sv', 'sw', 'ta', 'th', 'tl', 'tr', 'uk', 'ur', 'vi', 'zh',
];

const PSEUDO_LANGUAGES = new Set([VOICE_LANGUAGE_AUTO, VOICE_LANGUAGE_UI, VOICE_LANGUAGE_SYSTEM]);

/** `voice.language` → STT/TTS language option ("auto"/"ui"/"system"/"" → undefined, "fr-FR" kept). */
export function languageOption(lang: string | undefined): string | undefined {
  const l = lang?.trim();
  return !l || PSEUDO_LANGUAGES.has(l.toLowerCase()) ? undefined : l;
}

/** "fr-FR" / "fr_FR.UTF-8" → "fr"; anything that is not a language code → undefined. */
function baseCode(locale: string | undefined): string | undefined {
  const code = locale?.split(/[-_.@]/)[0]?.toLowerCase();
  return code && /^[a-z]{2,3}$/.test(code) ? code : undefined;
}

/**
 * The desktop locale's language when speech recognition supports it: a registered language
 * (`i18n/languages.json`, translated or not: speech does not need the interface translation) gives
 * its speech code ("pt-BR" → "pt"), else any language the recognisers take ("nb" counts as "no").
 */
export function systemSpeechLanguage(locale: string | undefined = systemLocale()): string | undefined {
  const registered = locale ? matchLocale([locale]) : undefined;
  if (registered) return registered.speech;
  let code = baseCode(locale);
  if (code === 'nb' || code === 'nn') code = 'no';
  return code && SPEECH_LANGUAGES.includes(code) ? code : undefined;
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
 * detection. A fixed language means a French user is transcribed as French even when the audio is
 * poor, instead of Whisper guessing Korean or Japanese.
 * - `system` (the default): the desktop locale's language when speech recognition supports it,
 *   whatever the interface language (English by default); otherwise the interface language;
 * - `ui`: the interface language (`general.language`, or the desktop locale when that is `system`);
 * - `auto`: undefined (detection); anything else is passed as is.
 */
export function resolveVoiceLanguage(
  s: { general: { language: string }; voice: Pick<VoiceSettings, 'language'> },
  locale: string | undefined = systemLocale(),
): string | undefined {
  const v = s.voice.language?.trim().toLowerCase();
  const ui = () => {
    const lang = s.general.language === 'system' ? locale : s.general.language;
    return languageInfo(lang)?.speech ?? (lang ? matchLocale([lang])?.speech : undefined) ?? baseCode(lang);
  };
  if (v === VOICE_LANGUAGE_SYSTEM || !v) return systemSpeechLanguage(locale) ?? ui();
  if (v === VOICE_LANGUAGE_UI) return ui();
  return languageOption(s.voice.language);
}
