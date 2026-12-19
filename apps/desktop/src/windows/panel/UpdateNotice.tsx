import { Sparkles, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUpdateNotice } from '@/lib/update-notice';
import { usePanel } from './context';

/**
 * Shown once after an update: "OpenDive was updated to 0.2.0. See what's new". A quiet green strip above the
 * composer; closing it or following the link marks the version as seen (`lastSeenVersion` in the settings).
 */
export function UpdateNotice() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const { version, acknowledge } = useUpdateNotice();
  if (!version) return null;
  return (
    // Named, so the sentence is in the accessibility tree (a plain status region exposes no text there).
    <div role="status" aria-label={t('updateNotice.text', { version })} data-testid="update-notice" className="od-enter mx-3 mb-1 flex items-center gap-2 rounded-xl border border-brand/35 bg-brand-soft py-1.5 ps-3 pe-1.5 text-sm text-foreground">
      <Sparkles aria-hidden className="size-4 shrink-0 text-brand-text" />
      <span className="min-w-0 flex-1">
        {t('updateNotice.text', { version })}{' '}
        <button
          type="button"
          data-testid="update-notice-action"
          className="font-medium text-brand-text underline underline-offset-2"
          onClick={() => {
            acknowledge();
            panel.openSettings('about');
          }}
        >
          {t('updateNotice.action')}
        </button>
      </span>
      <button type="button" aria-label={t('dismiss')} className="grid size-6 shrink-0 place-items-center rounded-md text-dim hover:bg-brand/15 hover:text-foreground" onClick={acknowledge}>
        <X className="size-3.5" />
      </button>
    </div>
  );
}
