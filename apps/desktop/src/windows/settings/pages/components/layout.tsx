import { useId, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Scrollable content column shared by every page. */
export function Page({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return <div className={cn('mx-auto w-full space-y-6 px-8 py-7', wide ? 'max-w-4xl' : 'max-w-3xl')}>{children}</div>;
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 text-sm text-dim">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

export function Section({
  title,
  description,
  actions,
  children,
  className,
  id,
}: {
  title?: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={cn('rounded-xl border border-line bg-surface shadow-[0_1px_2px_oklch(0.2_0.02_245/0.05)]', className)}>
      {(title || actions) && (
        <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold">{title}</h2>}
            {description && <p className="mt-0.5 text-xs text-dim">{description}</p>}
          </div>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className="divide-y divide-line">{children}</div>
    </section>
  );
}

/** One setting: label + hint on the left, control on the right (stacked on narrow widths). */
export function Row({
  label,
  hint,
  htmlFor,
  children,
  error,
  stacked = false,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  error?: string | null;
  /** Control under the label instead of beside it (long inputs, lists). */
  stacked?: boolean;
}) {
  return (
    <div className={cn('px-4 py-3', stacked ? 'space-y-2' : 'flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-6')}>
      <div className={cn('min-w-0', !stacked && 'sm:max-w-[55%]')}>
        <label htmlFor={htmlFor} className="text-sm font-medium">
          {label}
        </label>
        {hint && <div className="mt-0.5 text-xs text-dim">{hint}</div>}
        {error && (
          <div role="alert" className="mt-1 text-xs text-danger">
            {error}
          </div>
        )}
      </div>
      <div className={cn('flex items-center gap-2', stacked ? 'w-full' : 'sm:shrink-0')}>{children}</div>
    </div>
  );
}

const TONES = {
  info: { cls: 'border-line bg-surface-2 text-foreground', icon: Info, iconCls: 'text-dim' },
  warn: { cls: 'border-warn/40 bg-warn-soft', icon: AlertTriangle, iconCls: 'text-warn' },
  danger: { cls: 'border-danger/40 bg-danger-soft', icon: XCircle, iconCls: 'text-danger' },
  good: { cls: 'border-good/40 bg-good-soft', icon: CheckCircle2, iconCls: 'text-good' },
} as const;

export type Tone = keyof typeof TONES;

export function Notice({
  tone = 'info',
  title,
  children,
  className,
  role,
}: {
  tone?: Tone;
  title?: string;
  children?: ReactNode;
  className?: string;
  role?: 'alert' | 'status';
}) {
  const T = TONES[tone];
  const Icon = T.icon;
  const titleId = useId();
  return (
    // Named by its title so assistive technologies (and the accessibility-tree e2e tests) read the outcome.
    <div role={role ?? (tone === 'danger' ? 'alert' : undefined)} aria-labelledby={title ? titleId : undefined} className={cn('flex gap-2.5 rounded-lg border px-3 py-2.5 text-sm', T.cls, className)}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', T.iconCls)} aria-hidden />
      <div className="min-w-0 space-y-0.5">
        {title && <div id={titleId} className="font-medium">{title}</div>}
        {children && <div className="text-xs text-dim [&_a]:underline">{children}</div>}
      </div>
    </div>
  );
}

export function LoadingLine({ label }: { label: string }) {
  return <p className="px-4 py-3 text-sm text-dim">{label}</p>;
}
