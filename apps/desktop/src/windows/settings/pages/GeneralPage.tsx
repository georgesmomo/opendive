import { useTranslation } from 'react-i18next';
import { LanguageLabel, LanguagePicker } from '@/components/LanguagePicker';
import { useSettings } from '@/settings/store';
import { SelectRow } from './components/fields';
import { Page, PageHeader, Row, Section } from './components/layout';

/** First settings page: interface language and theme. */
export function GeneralPage() {
  const { t } = useTranslation('settingsPages');
  const { t: ts } = useTranslation('settings');
  const theme = useSettings((s) => s.settings.general.theme);
  const update = useSettings((s) => s.update);
  return (
    <Page>
      <PageHeader title={t('general.title')} description={t('general.description')} />
      <Section>
        <Row label={<LanguageLabel />} hint={t('general.languageHint')} stacked>
          <LanguagePicker />
        </Row>
        <SelectRow
          label={ts('theme')}
          hint={t('general.themeHint')}
          value={theme}
          options={(['system', 'light', 'dark'] as const).map((v) => ({ value: v, label: ts(v) }))}
          onChange={(v) => update({ general: { theme: v } })}
        />
      </Section>
    </Page>
  );
}

export default GeneralPage;
