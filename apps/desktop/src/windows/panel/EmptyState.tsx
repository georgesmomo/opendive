import { useTranslation } from 'react-i18next';
import { ArrowUpRight } from 'lucide-react';
import type { AgentMode } from '@opendive/core';
import { BrandMark } from '@/components/brand';
import { useSettings } from '@/settings/store';
import { cn } from '@/lib/utils';
import { usePanel, usePanelState } from './context';

const EXAMPLE_COUNT: Record<AgentMode, number> = { act: 4, guide: 3, ask: 3 };

/** "Ctrl+Shift+Space" -> keycaps. */
export function Keys({ accel, className }: { accel: string; className?: string }) {
  const parts = accel.split('+').map((p) => p.trim()).filter(Boolean);
  return (
    // a key combination reads left to right in every language (Ctrl, then Space), also in Arabic
    <span dir="ltr" className={cn('inline-flex items-center gap-0.5', className)}>
      {parts.map((p, i) => (
        <kbd key={i} className="min-w-5 rounded-md border border-line-strong bg-surface px-1.5 py-px text-center font-sans text-2xs font-medium text-dim shadow-[0_1px_0_var(--line-strong)]">
          {p}
        </kbd>
      ))}
    </span>
  );
}

/** First-look screen: what OpenDive does, examples for the current mode, the main shortcuts. */
export function EmptyState() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const mode = usePanelState((s) => s.mode);
  const toggle = useSettings((s) => s.settings.shortcuts.togglePanel);
  const ptt = useSettings((s) => s.settings.shortcuts.pushToTalk);
  const stopKey = useSettings((s) => s.settings.shortcuts.stop);
  const doubleEsc = useSettings((s) => s.settings.shortcuts.doubleEscapeStops);
  const examples = Array.from({ length: EXAMPLE_COUNT[mode] }, (_, i) => t(`empty.examples.${mode}.${i}`));

  const use = (text: string) =>
    panel.store.setState((s) => ({ prefill: { text, nonce: (s.prefill?.nonce ?? 0) + 1 }, focusNonce: s.focusNonce + 1 }));

  const shortcuts: Array<{ keys: string; label: string }> = [
    ...(toggle ? [{ keys: toggle, label: t('empty.shortcuts.toggle') }] : []),
    ...(ptt ? [{ keys: ptt, label: t('empty.shortcuts.talk') }] : []),
    // what really stops: double Escape (when on) or the stop shortcut
    ...(doubleEsc ? [{ keys: 'Esc+Esc', label: t('empty.shortcuts.stop') }] : stopKey ? [{ keys: stopKey, label: t('empty.shortcuts.stop') }] : []),
  ];

  return (
    <div className="od-enter flex flex-1 flex-col justify-center py-2" data-testid="transcript-empty">
      <div className="flex flex-col items-center text-center">
        <span className="relative">
          <span aria-hidden className="absolute -inset-3 rounded-full bg-brand/15 blur-xl" />
          <BrandMark className="relative size-14" />
        </span>
        <p className="mt-3 text-xl font-semibold tracking-tight text-foreground">{t('empty.title')}</p>
        <p className="mt-1 max-w-[34ch] text-sm text-dim">{t(`empty.lead.${mode}`)}</p>
      </div>

      <div className="mt-5">
        <p className="mb-2 px-1 text-2xs font-semibold uppercase tracking-wider text-faint">{t('empty.try')}</p>
        <div className="flex flex-col gap-1.5">
          {examples.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => use(ex)}
              className="group flex min-h-10 items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-start text-sm text-foreground transition-all hover:-translate-y-px hover:border-brand/50 hover:bg-brand-soft hover:shadow-sm"
            >
              <span className="min-w-0 flex-1">{ex}</span>
              <ArrowUpRight aria-hidden className="size-4 shrink-0 text-faint transition-colors group-hover:text-brand-text" />
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 flex flex-col gap-1.5 px-1 text-xs text-dim">
        {shortcuts.map((s) => (
          <div key={s.label} className="flex min-w-0 items-center justify-between gap-3">
            <span className="truncate">{s.label}</span>
            <Keys accel={s.keys} className="shrink-0" />
          </div>
        ))}
      </div>
    </div>
  );
}
