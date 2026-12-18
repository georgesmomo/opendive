/**
 * OpenDive brand pieces (generated from assets/brand/ by apps/desktop/scripts/brand-web-assets.py).
 * The round mark is half near-black: on dark surfaces it sits on its white tile instead.
 */
import { cn } from '@/lib/utils';
import markUrl from '@/assets/brand/mark-128.png';
import tileUrl from '@/assets/brand/tile-128.png';
import logoUrl from '@/assets/brand/logo-480.png';

export function BrandMark({ className, alt = '' }: { className?: string; alt?: string }) {
  return (
    <span className={cn('relative inline-flex size-7 shrink-0', className)}>
      <img src={markUrl} alt={alt} draggable={false} className="size-full select-none object-contain dark:hidden" />
      <img src={tileUrl} alt={alt} draggable={false} className="hidden size-full select-none rounded-[28%] object-contain dark:block" />
    </span>
  );
}

/** "Open" in the foreground colour, "Dive" in the brand green. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn('select-none font-semibold tracking-tight', className)} aria-label="OpenDive">
      <span aria-hidden className="text-foreground">Open</span>
      <span aria-hidden className="text-brand-text">Dive</span>
    </span>
  );
}

export function BrandLockup({ className, markClassName, wordClassName }: { className?: string; markClassName?: string; wordClassName?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <BrandMark className={markClassName} />
      <Wordmark className={wordClassName} />
    </span>
  );
}

/** Full artwork (mark + wordmark) on its white card, for About and onboarding. */
export function FullLogo({ className, alt = 'OpenDive' }: { className?: string; alt?: string }) {
  return (
    <span className={cn('inline-flex items-center justify-center rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5', className)}>
      <img src={logoUrl} alt={alt} draggable={false} className="h-full w-auto select-none object-contain" />
    </span>
  );
}
