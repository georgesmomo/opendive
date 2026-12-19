import { Trans, useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import type { ShortcutRegistration } from '../lib/shortcutRegistration';
import { Notice } from './layout';

/** A shell command inside a sentence: monospace, always left to right. */
const COMMAND = <code dir="ltr" className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-foreground" />;

/** Wayland explanation, registration failures and native errors. */
export function ShortcutStatus({ reg }: { reg: ShortcutRegistration }) {
  const { t } = useTranslation('settingsPages');
  const wayland = reg.sessionType === 'wayland' || reg.status?.grabsLimitedToXwayland;
  return (
    <div className="space-y-2">
      {reg.failed.length > 0 && (
        <Notice tone="danger" title={t('shortcuts.failedTitle')}>
          {t('shortcuts.failed', { ids: reg.failed.map((id) => (id.startsWith('skill:') ? id.slice(6) : t(`shortcuts.fields.${id}.label`, { defaultValue: id }))).join(', ') })}
        </Notice>
      )}
      {reg.error && <Notice tone="danger">{reg.error}</Notice>}
      {wayland && (
        <Notice tone="warn" title={t('shortcuts.waylandTitle')}>
          <p>{t('shortcuts.wayland')}</p>
          {/* whole sentences with the command as a placeholder: the translation decides where it goes */}
          <p className="mt-1">
            <Trans t={t} i18nKey="shortcuts.waylandCommand" values={{ command: 'opendive --toggle' }} components={[COMMAND]} />
          </p>
          <p className="mt-1">
            <Trans t={t} i18nKey="shortcuts.waylandStop" values={{ command: 'opendive --stop' }} components={[COMMAND]} />
          </p>
          <p className="mt-1">{t('shortcuts.waylandPtt')}</p>
          {reg.gnome && (
            <div className="mt-2 space-y-1.5" data-testid="gnome-shortcut">
              <p>{reg.gnome.installed ? t('shortcuts.gnomeInstalled', { binding: reg.gnome.binding ?? '?' }) : t('shortcuts.gnomeNone')}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" size="sm" disabled={reg.gnome.busy} onClick={() => void reg.gnome?.install()}>
                  {reg.gnome.installed ? t('shortcuts.gnomeUpdate', { accel: reg.gnome.accelerator }) : t('shortcuts.gnomeAdd', { accel: reg.gnome.accelerator })}
                </Button>
                {reg.gnome.installed && (
                  <Button type="button" variant="ghost" size="sm" disabled={reg.gnome.busy} onClick={() => void reg.gnome?.remove()}>
                    {t('shortcuts.gnomeRemove')}
                  </Button>
                )}
              </div>
              <p className="text-xs">{t('shortcuts.gnomeHint')}</p>
              {reg.gnome.error && <p role="alert">{t('shortcuts.gnomeFailed', { error: reg.gnome.error })}</p>}
            </div>
          )}
          {reg.status?.portalAvailable && (
            <div className="mt-2 flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => void reg.bindPortal()}>
                {t('shortcuts.bindPortal')}
              </Button>
              {reg.status.portalBound.length > 0 && <span>{t('shortcuts.portalBound', { count: reg.status.portalBound.length })}</span>}
            </div>
          )}
        </Notice>
      )}
    </div>
  );
}
