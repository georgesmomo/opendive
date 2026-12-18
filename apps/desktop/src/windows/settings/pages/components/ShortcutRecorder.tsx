import { useState } from 'react';
import { Keyboard, RotateCcw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { acceleratorFromEvent, isAcceptableAccelerator } from '../lib/accelerator';

/** Click, press a combination, done. Escape alone cancels; Clear unbinds; Reset restores the default. */
export function ShortcutRecorder({
  value,
  onChange,
  defaultValue,
  ariaLabel,
  invalid,
}: {
  value: string;
  onChange: (acc: string) => void;
  defaultValue?: string;
  ariaLabel: string;
  invalid?: boolean;
}) {
  const { t } = useTranslation('settingsPages');
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState<string | null>(null);

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label={ariaLabel}
          aria-pressed={recording}
          data-recording={recording || undefined}
          className={cn(
            'inline-flex h-8 min-w-44 items-center justify-between gap-2 rounded-lg border px-2.5 font-mono text-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
            recording ? 'border-brand bg-brand-soft text-brand-text' : 'border-input bg-transparent hover:bg-surface-2',
            invalid && !recording && 'border-danger',
          )}
          onClick={() => {
            setHint(null);
            setRecording(true);
          }}
          onBlur={() => setRecording(false)}
          onKeyDown={(e) => {
            if (!recording) return;
            e.preventDefault();
            e.stopPropagation();
            const bare = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
            if (e.code === 'Escape' && bare) {
              setRecording(false);
              return;
            }
            const acc = acceleratorFromEvent(e.nativeEvent);
            if (!acc) return; // only modifiers so far
            if (!isAcceptableAccelerator(acc)) {
              setHint(t('shortcuts.needsModifier'));
              return;
            }
            setRecording(false);
            setHint(null);
            onChange(acc);
          }}
        >
          <span>{recording ? t('shortcuts.recording') : value || <span className="text-dim">{t('shortcuts.unbound')}</span>}</span>
          <Keyboard className="size-3.5 text-dim" aria-hidden />
        </button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`${ariaLabel} - ${t('shortcuts.clear')}`} title={t('shortcuts.clear')} disabled={!value} onClick={() => onChange('')}>
          <X />
        </Button>
        {defaultValue !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${ariaLabel} - ${t('shortcuts.reset')}`}
            title={t('shortcuts.resetTo', { value: defaultValue || t('shortcuts.unbound') })}
            disabled={value === defaultValue}
            onClick={() => onChange(defaultValue)}
          >
            <RotateCcw />
          </Button>
        )}
      </div>
      {hint && <p className="text-xs text-warn">{hint}</p>}
    </div>
  );
}
