import { Languages } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { languageInfo } from '@opendive/core';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { availableLanguages, resolveLanguage } from '@/i18n';
import { useSettings } from '@/settings/store';

/**
 * The label of the language control in two languages at once, so that someone who does not read
 * the current interface language still recognises it ("Language · Langue").
 */
export const LANGUAGE_LABEL = 'Language · Langue';

/**
 * Interface language: a list of every registered language in its own name ("Deutsch", "日本語",
 * "العربية"), scrollable and with type-ahead, plus "Follow the system". A pick switches every window
 * live and is saved with `languageSet` (an explicit choice the settings migration never overrides).
 * A language whose translation is incomplete is listed only when previewing, marked.
 */
export function LanguagePicker({ className, size = 'default', includeSystem = true, id }: { className?: string; size?: 'sm' | 'default'; includeSystem?: boolean; id?: string }) {
  const { t } = useTranslation('settingsPages');
  const language = useSettings((s) => s.settings.general.language);
  const update = useSettings((s) => s.update);
  const languages = availableLanguages(language);
  const systemCode = resolveLanguage('system');
  const systemName = languageInfo(systemCode)?.nativeName ?? systemCode;
  const pick = (value: string) => update({ general: { language: value, languageSet: true } });

  return (
    <Select value={language} onValueChange={pick}>
      <SelectTrigger id={id} size={size} aria-label={LANGUAGE_LABEL} data-testid="language-picker" className={cn('min-w-44', className)}>
        <SelectValue />
      </SelectTrigger>
      {/* below the control, tall enough for the twelve languages and "Follow the system" at once */}
      <SelectContent position="popper" className="max-h-[min(32rem,var(--radix-select-content-available-height))]">
        {languages.map((l) => (
          <SelectItem key={l.code} value={l.code} data-language={l.code}>
            {/* each name in its own language and direction, isolated inside the list's direction */}
            <span lang={l.pseudo ? 'en' : l.code} dir="auto">
              {l.nativeName}
            </span>
            {!l.complete || l.pseudo ? <span className="text-xs text-faint"> · {t(l.pseudo ? 'general.pseudo' : 'general.incomplete')}</span> : null}
          </SelectItem>
        ))}
        {(includeSystem || language === 'system') && (
          <>
            <SelectSeparator />
            <SelectItem value="system" data-language="system">
              {t('general.followSystem', { language: systemName })}
            </SelectItem>
          </>
        )}
      </SelectContent>
    </Select>
  );
}

/** "Language · Langue" with an icon, for the label side of a row. */
export function LanguageLabel() {
  return (
    <span className="inline-flex items-center gap-1.5">
      <Languages aria-hidden className="size-4 text-dim" />
      {/* left-to-right text in any interface: isolated so "·" stays between the two words in RTL */}
      <bdi dir="ltr">{LANGUAGE_LABEL}</bdi>
    </span>
  );
}
