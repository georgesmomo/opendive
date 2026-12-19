/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { fmtNumber } from '@/i18n/format';
import { Row } from './layout';

export function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <Row label={label} hint={hint} htmlFor={id}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </Row>
  );
}

export interface Option<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export function SelectControl<T extends string>({
  value,
  options,
  onChange,
  id,
  className,
  placeholder,
  disabled,
  ariaLabel,
}: {
  value: T | '';
  options: Option<T>[];
  onChange: (v: T) => void;
  id?: string;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <Select value={value === '' ? undefined : value} onValueChange={(v) => onChange(v as T)} disabled={disabled}>
      <SelectTrigger id={id} aria-label={ariaLabel} className={cn('min-w-40', className)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function SelectRow<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
  disabled,
  placeholder,
}: {
  label: ReactNode;
  hint?: ReactNode;
  value: T | '';
  options: Option<T>[];
  onChange: (v: T) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <Row label={label} hint={hint} htmlFor={id}>
      <SelectControl id={id} value={value} options={options} onChange={onChange} disabled={disabled} placeholder={placeholder} />
    </Row>
  );
}

/** Numeric input that writes every valid value immediately and shows why an invalid one is not saved. */
export function NumberControl({
  value,
  onCommit,
  min,
  max,
  step = 1,
  integer = false,
  unit,
  id,
  className,
  onError,
  disabled,
}: {
  value: number;
  onCommit: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
  unit?: string;
  id?: string;
  className?: string;
  onError?: (msg: string | null) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation('settingsPages');
  const [text, setText] = useState(String(value));
  const [bad, setBad] = useState(false);

  useEffect(() => {
    setText((cur) => (Number(cur) === value && cur.trim() !== '' ? cur : String(value)));
    setBad(false);
  }, [value]);

  const validate = (raw: string): { ok: true; n: number } | { ok: false; msg: string } => {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) return { ok: false, msg: t('common.errors.number') };
    if (integer && !Number.isInteger(n)) return { ok: false, msg: t('common.errors.integer') };
    if (min !== undefined && n < min) return { ok: false, msg: t('common.errors.min', { min: fmtNumber(min) }) };
    if (max !== undefined && n > max) return { ok: false, msg: t('common.errors.max', { max: fmtNumber(max) }) };
    return { ok: true, n };
  };

  return (
    <div className="flex items-center gap-2">
      <Input
        id={id}
        type="number"
        inputMode="decimal"
        value={text}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        aria-invalid={bad || undefined}
        className={cn('w-28 text-end tabular-nums', className)}
        onChange={(e) => {
          setText(e.target.value);
          const r = validate(e.target.value);
          if (r.ok) {
            setBad(false);
            onError?.(null);
            if (r.n !== value) onCommit(r.n);
          } else {
            setBad(true);
            onError?.(r.msg);
          }
        }}
      />
      {unit && <span className="text-xs text-dim">{unit}</span>}
    </div>
  );
}

export function NumberRow(props: Omit<Parameters<typeof NumberControl>[0], 'id' | 'onError'> & { label: ReactNode; hint?: ReactNode }) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const { label, hint, ...rest } = props;
  return (
    <Row label={label} hint={hint} htmlFor={id} error={error}>
      <NumberControl {...rest} id={id} onError={setError} />
    </Row>
  );
}

export function SliderRow({
  label,
  hint,
  value,
  min,
  max,
  step = 1,
  onChange,
  format,
  disabled,
}: {
  label: ReactNode;
  hint?: ReactNode;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <Row label={label} hint={hint} htmlFor={id}>
      <Slider
        id={id}
        className="w-40"
        min={min}
        max={max}
        step={step}
        value={[value]}
        disabled={disabled}
        aria-label={typeof label === 'string' ? label : undefined}
        onValueChange={([v]) => v !== undefined && onChange(v)}
      />
      <span className="w-14 text-end text-xs tabular-nums text-dim">{format ? format(value) : value}</span>
    </Row>
  );
}

/** Text input that writes on every change when `validate` returns no error. */
export function TextControl({
  value,
  onCommit,
  validate,
  placeholder,
  id,
  className,
  mono,
  onError,
  type = 'text',
  disabled,
  ariaLabel,
}: {
  value: string;
  onCommit: (v: string) => void;
  validate?: (v: string) => string | null;
  placeholder?: string;
  id?: string;
  className?: string;
  mono?: boolean;
  onError?: (msg: string | null) => void;
  type?: string;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const [text, setText] = useState(value);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    setText(value);
    setBad(false);
  }, [value]);
  return (
    <Input
      id={id}
      type={type}
      value={text}
      disabled={disabled}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-invalid={bad || undefined}
      spellCheck={false}
      className={cn(mono && 'font-mono text-xs', className)}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        const err = validate?.(v) ?? null;
        setBad(!!err);
        onError?.(err);
        if (!err) onCommit(v);
      }}
    />
  );
}

export function TextRow(props: Omit<Parameters<typeof TextControl>[0], 'id' | 'onError'> & { label: ReactNode; hint?: ReactNode; stacked?: boolean }) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const { label, hint, stacked, ...rest } = props;
  return (
    <Row label={label} hint={hint} htmlFor={id} error={error} stacked={stacked}>
      <TextControl {...rest} id={id} onError={setError} className={cn('sm:w-72', stacked && 'w-full sm:w-full', rest.className)} />
    </Row>
  );
}

/** Editable list of strings (app names, triggers, choices ...). */
export function ChipList({
  values,
  onChange,
  placeholder,
  suggestions,
  addLabel,
  emptyLabel,
  ariaLabel,
}: {
  values: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  suggestions?: string[];
  addLabel?: string;
  emptyLabel?: string;
  ariaLabel?: string;
}) {
  const { t } = useTranslation('settingsPages');
  const [draft, setDraft] = useState('');
  const add = (raw: string) => {
    const v = raw.trim();
    if (!v) return;
    if (!values.some((x) => x.toLowerCase() === v.toLowerCase())) onChange([...values, v]);
    setDraft('');
  };
  const listId = useId();
  return (
    <div className="w-full space-y-2">
      {values.length === 0 && emptyLabel && <p className="text-xs text-dim">{emptyLabel}</p>}
      {values.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={ariaLabel}>
          {values.map((v) => (
            <li key={v} className="flex items-center gap-1 rounded-md border border-line bg-surface-2 py-0.5 ps-2 pe-0.5 text-xs">
              <span className="max-w-60 truncate">{v}</span>
              <button
                type="button"
                className="rounded p-0.5 text-dim hover:bg-surface-sunken hover:text-foreground"
                aria-label={t('common.removeItem', { item: v })}
                onClick={() => onChange(values.filter((x) => x !== v))}
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Input
          value={draft}
          list={suggestions ? listId : undefined}
          placeholder={placeholder}
          aria-label={ariaLabel ? `${ariaLabel} - ${t('common.add')}` : t('common.add')}
          className="h-8"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add(draft);
            }
          }}
        />
        {suggestions && (
          <datalist id={listId}>
            {suggestions.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        )}
        <Button type="button" variant="outline" size="sm" onClick={() => add(draft)} disabled={!draft.trim()}>
          <Plus /> {addLabel ?? t('common.add')}
        </Button>
      </div>
    </div>
  );
}
