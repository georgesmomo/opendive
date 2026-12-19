import { useTranslation } from 'react-i18next';
import { ChannelBadge } from '@/components/version';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useBuildInfo } from '@/lib/build-info';
import { usePanel } from './context';

/**
 * The version, always visible next to the wordmark: a small muted `v0.2.0` (and a `dev` badge on development
 * builds). The tooltip gives the full build line; a click opens Settings > About. It gives way to the
 * wordmark and the icon buttons when the panel is narrow (it shrinks and is cut, never wraps).
 */
export function VersionLabel() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const info = useBuildInfo();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="version-label"
          aria-label={t('version.aria', { version: info.version })}
          onClick={() => panel.openSettings('about')}
          className="pointer-events-auto -ms-0.5 inline-flex max-[399px]:hidden h-6 min-w-0 shrink items-center gap-1.5 overflow-hidden rounded-md px-1.5 font-mono text-2xs leading-none text-faint transition-colors hover:bg-surface-sunken hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand"
        >
          <span className="truncate">v{info.version}</span>
          <ChannelBadge channel={info.channel} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-[380px]">
        <span className="block">
          <span className="block font-medium">{info.line}</span>
          <span className="mt-0.5 block opacity-75">{t('version.hint')}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
