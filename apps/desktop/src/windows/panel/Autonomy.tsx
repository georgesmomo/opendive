/**
 * The autonomy control of the panel: the pill next to Act / Guide / Ask (current level at a glance),
 * the chooser it opens above the composer (in the window's flow, so a collapsed panel grows to show
 * it), the deliberate "turn on full autopilot" confirmation, and the header badge while full
 * autopilot is on.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ShieldCheck, ShieldHalf, TriangleAlert, X, Zap, type LucideIcon } from 'lucide-react';
import { AUTONOMY_LEVELS, type AutonomyLevel, type AutopilotScope } from '@opendive/core';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useSettings } from '@/settings/store';
import { cn } from '@/lib/utils';
import { fmtInt } from '@/i18n/format';
import { usePanel, usePanelState } from './context';

export const AUTONOMY_ICON: Record<AutonomyLevel, LucideIcon> = { supervised: ShieldCheck, semi: ShieldHalf, full: Zap };

/** The user's level (Settings → Safety; the panel, tray, voice and CLI change it). */
export function useAutonomy(): AutonomyLevel {
  return useSettings((s) => s.settings.safety.autonomy ?? 'semi');
}

/** Compact pill: icon + short level name; opens the chooser. Always visible next to the mode switcher. */
export function AutonomyPill() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const level = useAutonomy();
  const open = usePanelState((s) => !!s.autonomySheet);
  const Icon = AUTONOMY_ICON[level];
  const label = t(`autonomy.short.${level}`);
  // Where the mode names are long (es, it, ru…) the short name does not fit at 440 px: rather than
  // an ellipsis, the pill then shows its icon and colour only (the tooltip and aria-label name the level).
  const textRef = useRef<HTMLSpanElement>(null);
  const [tooLong, setTooLong] = useState<string | null>(null);
  useLayoutEffect(() => {
    const el = textRef.current;
    // offsetParent is null while the window is hidden: nothing can be measured then.
    if (el && el.offsetParent !== null && el.scrollWidth > el.clientWidth + 1) setTooLong(label);
  }, [label]);
  const iconOnly = tooLong === label;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="autonomy-pill"
          data-level={level}
          data-compact={iconOnly || undefined}
          aria-label={t('autonomy.pill', { level: t(`autonomy.levels.${level}`) })}
          aria-expanded={open}
          onClick={() => panel.openAutonomy()}
          className={cn(
            'flex h-[30px] min-w-[30px] max-w-[140px] shrink items-center gap-1 rounded-[9px] px-1.5 text-2xs font-semibold ring-1 transition-colors',
            level === 'full' && 'bg-warn text-[oklch(0.22_0.03_60)] ring-warn hover:bg-warn/85',
            level === 'semi' && 'bg-surface-sunken text-foreground ring-line hover:ring-line-strong',
            level === 'supervised' && 'bg-brand-soft text-brand-text ring-brand/40 hover:ring-brand/70',
          )}
        >
          <Icon aria-hidden className="size-3.5 shrink-0" />
          {!iconOnly && (
            <span ref={textRef} className="truncate">
              {label}
            </span>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{t(`autonomy.hints.${level}`)}</TooltipContent>
    </Tooltip>
  );
}

/**
 * While full autopilot is on: an amber strip right under the header, the whole width of the panel
 * (unmistakable in every language, says for how long; a click opens the chooser).
 */
export function AutopilotBadge() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const level = useAutonomy();
  const scope = useSettings((s) => s.settings.safety.fullAutopilot?.scope ?? 'task');
  if (level !== 'full') return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="autopilot-badge"
          onClick={() => panel.openAutonomy()}
          aria-label={t(`autonomy.badgeScope.${scope}`)}
          className="od-enter mx-3 mb-1.5 flex h-[26px] shrink-0 items-center justify-center gap-1.5 rounded-lg bg-warn px-2.5 text-xs font-bold text-[oklch(0.22_0.03_60)] shadow-sm"
        >
          <Zap aria-hidden className="size-3.5 shrink-0 fill-current" />
          <span className="truncate">{t(`autonomy.badgeScope.${scope}`)}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-[300px]">
        {t('autonomy.badgeHint')}
      </TooltipContent>
    </Tooltip>
  );
}

const RETURN_CHOICES = [0, 15, 30, 60, 120];

function EnableFull() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const full = useSettings((s) => s.settings.safety.fullAutopilot);
  const maxSteps = useSettings((s) => s.settings.safety.maxStepsPerTask);
  const via = usePanelState((s) => s.autonomySheet?.via);
  const firstTime = !full?.acknowledged;
  const [scope, setScope] = useState<AutopilotScope>(full?.scope ?? 'task');
  const [minutes, setMinutes] = useState(full?.autoReturnMinutes ?? 0);
  const [understood, setUnderstood] = useState(false);
  const can = !firstTime || understood;
  const label = (m: number) => (m === 0 ? t('autonomy.enable.autoReturnNever') : m < 60 ? t('autonomy.enable.minutes', { n: fmtInt(m) }) : t('autonomy.enable.hours', { n: fmtInt(m / 60) }));
  return (
    <div data-testid="autopilot-enable" role="group" aria-label={t('autonomy.enable.title')}>
      <div className="flex items-center gap-2 font-semibold text-foreground">
        <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-warn/20 text-warn">
          <TriangleAlert className="size-4" />
        </span>
        {t('autonomy.enable.title')}
      </div>
      {firstTime ? (
        <div className="mt-2 space-y-1.5 rounded-xl bg-[var(--panel-bg)] px-3 py-2.5 text-xs leading-relaxed text-foreground ring-1 ring-warn/30" data-testid="autopilot-warning">
          <p className="font-semibold">{t('autonomy.enable.warningTitle')}</p>
          <p>{t('autonomy.enable.warning1')}</p>
          <p>{t('autonomy.enable.warning2')}</p>
          <p>{t('autonomy.enable.warning3')}</p>
        </div>
      ) : (
        <p className="mt-1.5 text-xs text-dim">{t('autonomy.enable.reminder')}</p>
      )}
      <fieldset className="mt-2.5">
        <legend className="mb-1 text-2xs font-semibold uppercase tracking-wider text-faint">{t('autonomy.enable.scope')}</legend>
        <div className="flex flex-wrap gap-1.5">
          {(['task', 'conversation', 'until-off'] as AutopilotScope[]).map((s) => (
            <label key={s} className={cn('flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs ring-1', scope === s ? 'bg-warn/15 font-semibold ring-warn' : 'ring-line hover:ring-line-strong')}>
              <input type="radio" name="autopilot-scope" value={s} checked={scope === s} onChange={() => setScope(s)} className="accent-[var(--warn)]" />
              {t(`autonomy.enable.scopes.${s}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <label className="mt-2 flex items-center gap-2 text-xs text-dim">
        {t('autonomy.enable.autoReturn')}
        <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} className="h-7 rounded-md border border-input bg-[var(--panel-bg)] px-1.5 text-xs text-foreground" data-testid="autopilot-return">
          {RETURN_CHOICES.map((m) => (
            <option key={m} value={m}>
              {label(m)}
            </option>
          ))}
        </select>
      </label>
      <p className="mt-1.5 text-2xs text-faint">{t('autonomy.limits', { steps: fmtInt(maxSteps) })}</p>
      {firstTime && (
        <label className="mt-2.5 flex items-start gap-2 text-sm font-medium text-foreground">
          <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-0.5 size-4 accent-[var(--warn)]" data-testid="autopilot-understand" />
          {t('autonomy.enable.understand')}
        </label>
      )}
      {via === 'voice' && <p className="mt-1.5 text-xs font-medium text-warn">{t('autonomy.enable.voiceWaiting')}</p>}
      <div className="mt-3 flex items-center justify-end gap-2">
        {/* Cancel is the default; turning it on is a deliberate click (never focused by default) */}
        <Button type="button" variant="ghost" className="h-8 px-3" autoFocus onClick={() => panel.closeAutonomy()} data-testid="autopilot-cancel">
          {t('autonomy.enable.cancel')}
        </Button>
        <Button
          type="button"
          disabled={!can}
          className="h-8 bg-warn px-3 font-semibold text-[oklch(0.22_0.03_60)] hover:bg-warn/85"
          onClick={() => panel.enableFullAutopilot({ scope, autoReturnMinutes: minutes })}
          data-testid="autopilot-confirm"
        >
          <Zap className="fill-current" /> {t('autonomy.enable.confirm')}
        </Button>
      </div>
    </div>
  );
}

/** The chooser (three levels) or the full-autopilot confirmation, above the composer. */
export function AutonomySheet() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const sheet = usePanelState((s) => s.autonomySheet);
  const level = useAutonomy();
  if (!sheet) return null;
  return (
    <div className="od-enter mx-3 mb-1 rounded-2xl border border-line-strong bg-surface-2 p-3 text-sm shadow-panel" data-testid="autonomy-sheet">
      {sheet.view === 'enable' ? (
        <EnableFull />
      ) : (
        <div role="radiogroup" aria-label={t('autonomy.label')}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <p className="font-semibold text-foreground">{t('autonomy.menuTitle')}</p>
            <button type="button" aria-label={t('dismiss')} className="grid size-6 place-items-center rounded-md text-dim hover:bg-surface-sunken" onClick={() => panel.closeAutonomy()}>
              <X className="size-3.5" />
            </button>
          </div>
          <div className="flex flex-col gap-1">
            {AUTONOMY_LEVELS.map((l) => {
              const Icon = AUTONOMY_ICON[l];
              const active = l === level;
              return (
                <button
                  key={l}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-level={l}
                  onClick={() => panel.setAutonomy(l)}
                  className={cn('flex items-start gap-2.5 rounded-xl px-2.5 py-2 text-start ring-1 transition-colors', active ? 'bg-[var(--panel-bg)] ring-line-strong' : 'ring-transparent hover:bg-surface-sunken', l === 'full' && active && 'ring-warn')}
                >
                  <span aria-hidden className={cn('mt-0.5 grid size-6 shrink-0 place-items-center rounded-md', l === 'full' ? 'bg-warn/20 text-warn' : l === 'supervised' ? 'bg-brand-soft text-brand-text' : 'bg-surface-sunken text-dim')}>
                    <Icon className="size-3.5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-foreground">{t(`autonomy.levels.${l}`)}</span>
                    <span className="block text-xs text-dim">{t(`autonomy.hints.${l}`)}</span>
                  </span>
                  {active && <Check aria-hidden className="mt-1 size-4 shrink-0 text-brand-text" />}
                </button>
              );
            })}
          </div>
          <button type="button" className="mt-2 text-xs text-dim underline" onClick={() => panel.openSettings('safety')}>
            {t('autonomy.openSettings')}
          </button>
        </div>
      )}
    </div>
  );
}
