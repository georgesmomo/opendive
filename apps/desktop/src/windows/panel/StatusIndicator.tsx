import { useTranslation } from 'react-i18next';
import type { AgentStatus } from '@opendive/core';
import { cn } from '@/lib/utils';

export type StatusTone = 'idle' | 'brand' | 'warn' | 'danger';
export const STATUS_TONE: Record<AgentStatus, StatusTone> = {
  idle: 'idle',
  listening: 'brand',
  transcribing: 'brand',
  thinking: 'brand',
  acting: 'brand',
  speaking: 'brand',
  'awaiting-confirmation': 'warn',
  'awaiting-user': 'warn',
  paused: 'warn',
  error: 'danger',
};
/** Statuses where something is happening right now: the dot breathes and sends out a halo. */
const LIVE: ReadonlySet<AgentStatus> = new Set(['listening', 'transcribing', 'thinking', 'acting', 'speaking']);
/** Statuses that wait for the human: the dot blinks slowly. */
const WAITING: ReadonlySet<AgentStatus> = new Set(['awaiting-confirmation', 'awaiting-user']);

const PILL: Record<StatusTone, string> = {
  idle: 'bg-surface-sunken text-dim',
  brand: 'bg-brand-soft text-brand-text',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
};
const DOT: Record<StatusTone, string> = {
  idle: 'bg-good',
  brand: 'bg-brand',
  warn: 'bg-warn',
  danger: 'bg-danger',
};

/**
 * Live status pill: colour per state, a breathing dot with a halo while the agent works. The label is
 * always shown whole (it never shrinks: the neighbours of the status row give way first); a detail
 * after it is cut with an ellipsis.
 */
export function StatusIndicator({ status, detail, className }: { status: AgentStatus; detail?: string; className?: string }) {
  const { t } = useTranslation('panel');
  const tone = STATUS_TONE[status];
  // A task stopped by the user: its own label (one translatable string), not "Ready" + a detail word.
  const stopped = status === 'idle' && detail === 'stopped';
  const label = stopped ? t('status.stopped') : t(`status.${status}`);
  if (stopped) detail = undefined;
  const full = detail ? `${label}: ${detail}` : label;
  const live = LIVE.has(status);
  return (
    <div
      className={cn('flex h-7 shrink-0 items-center gap-2 rounded-full ps-2.5 pe-3 transition-colors duration-300', PILL[tone], className)}
      role="status"
      aria-live="polite"
      data-status={status}
      data-tone={tone}
      title={full}
    >
      <span aria-hidden className="relative flex size-2 shrink-0">
        {live && <span className={cn('absolute inset-0 rounded-full', DOT[tone])} style={{ animation: 'od-halo 1.3s ease-out infinite' }} />}
        <span
          className={cn('relative size-2 rounded-full', DOT[tone])}
          style={live ? { animation: 'od-pulse-dot 1.3s ease-in-out infinite' } : WAITING.has(status) ? { animation: 'od-pulse-dot 2.2s ease-in-out infinite' } : undefined}
        />
      </span>
      <span className="shrink-0 whitespace-nowrap text-xs font-semibold leading-none" data-testid="status-label">
        {label}
      </span>
      {detail && <span className="-ms-1 min-w-0 max-w-[10rem] truncate text-xs font-normal leading-none opacity-80">{` · ${detail}`}</span>}
    </div>
  );
}
