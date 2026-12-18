/** Small, quiet version marks shared by the panel, the settings sidebar and the onboarding. */
import { cn } from '@/lib/utils';
import { useBuildInfo } from '@/lib/build-info';

/**
 * "dev" on development builds (warm, so it is never mistaken for a release), "beta"/"nightly"… in a
 * neutral tone. Nothing for the stable channel: a release does not need a badge.
 */
export function ChannelBadge({ channel, className }: { channel: string; className?: string }) {
  if (channel === 'stable') return null;
  const dev = channel === 'dev';
  return (
    <span
      data-testid="channel-badge"
      className={cn(
        'inline-flex h-4 shrink-0 items-center rounded px-1 text-[10px] font-semibold uppercase leading-none tracking-wide',
        dev ? 'bg-warn-soft text-warn' : 'bg-surface-sunken text-dim',
        className,
      )}
    >
      {channel}
    </span>
  );
}

/** `v0.2.0` in the mono face, with the channel badge. Not interactive. */
export function VersionTag({ className, testId }: { className?: string; testId?: string }) {
  const info = useBuildInfo();
  return (
    <span data-testid={testId} className={cn('inline-flex items-center gap-1.5 font-mono text-2xs text-faint', className)}>
      <span>v{info.version}</span>
      <ChannelBadge channel={info.channel} />
    </span>
  );
}
