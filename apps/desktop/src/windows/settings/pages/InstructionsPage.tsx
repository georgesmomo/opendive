/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useSettings } from '@/settings/store';
import { Page, PageHeader, Section } from './components/layout';

const EXAMPLES = ['replyLanguage', 'confirmBeforeSending', 'preferredApps', 'tone', 'workContext'] as const;

export function InstructionsPage() {
  const { t } = useTranslation('settingsPages');
  const instructions = useSettings((s) => s.settings.instructions);
  const update = useSettings((s) => s.update);
  const [text, setText] = useState(instructions);

  // Another window (or an import) may change the setting.
  useEffect(() => {
    setText((cur) => (cur === instructions ? cur : instructions));
  }, [instructions]);

  const set = (v: string) => {
    setText(v);
    update({ instructions: v });
  };
  const addExample = (key: (typeof EXAMPLES)[number]) => {
    const line = t(`instructions.examples.${key}`);
    set(text.trim() ? `${text.replace(/\s+$/, '')}\n${line}` : line);
  };

  return (
    <Page>
      <PageHeader title={t('instructions.title')} description={t('instructions.description')} />
      <Section>
        <div className="space-y-2 p-4">
          <label htmlFor="custom-instructions" className="text-sm font-medium">
            {t('instructions.label')}
          </label>
          <Textarea id="custom-instructions" value={text} rows={10} placeholder={t('instructions.placeholder')} onChange={(e) => set(e.target.value)} className="font-mono text-xs" />
          <div className="flex items-center justify-between text-xs text-dim">
            <span>{t('instructions.hint')}</span>
            <span className="tabular-nums">{t('instructions.count', { chars: text.length, tokens: Math.ceil(text.length / 4) })}</span>
          </div>
          {text.length > 4000 && <p className="text-xs text-warn">{t('instructions.long')}</p>}
        </div>
      </Section>
      <Section title={t('instructions.examplesTitle')} description={t('instructions.examplesDescription')}>
        <ul className="divide-y divide-line">
          {EXAMPLES.map((k) => (
            <li key={k} className="flex items-center justify-between gap-3 px-4 py-2.5">
              <span className="text-sm">{t(`instructions.examples.${k}`)}</span>
              <Button type="button" variant="outline" size="sm" onClick={() => addExample(k)} aria-label={t('instructions.useExample', { text: t(`instructions.examples.${k}`) })}>
                <Plus /> {t('instructions.use')}
              </Button>
            </li>
          ))}
        </ul>
      </Section>
    </Page>
  );
}

export default InstructionsPage;
