import type { TFunction } from 'i18next';
import { resolveVoiceLanguage } from '@opendive/core';

/** A language code in the reader's language ("fr" → "French" / "français"), the code itself when unknown. */
export function languageDisplayName(code: string | undefined, displayLanguage: string): string {
  if (!code) return '?';
  try {
    return new Intl.DisplayNames([displayLanguage], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Label of a `voice.language` value, naming what the pseudo-values resolve to right now:
 * "System language (French)", "Same as the interface (English)", "Automatic detection", "French".
 */
export function voiceLanguageLabel(t: TFunction<'settingsPages'>, value: string | undefined, uiLanguage: string, displayLanguage: string): string {
  const v = value?.trim().toLowerCase() || 'system';
  if (v === 'auto') return t('voice.langAuto');
  if (v === 'system' || v === 'ui') {
    const code = resolveVoiceLanguage({ general: { language: uiLanguage }, voice: { language: v } });
    return t(v === 'system' ? 'voice.langSystem' : 'voice.langUi', { language: languageDisplayName(code, displayLanguage) });
  }
  return languageDisplayName(v, displayLanguage);
}
