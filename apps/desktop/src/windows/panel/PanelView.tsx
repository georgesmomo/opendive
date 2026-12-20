import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Minus, Pause, Pin, PinOff, Play, Settings as SettingsIcon, Sparkles, Square, SquarePen, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { BrandMark, Wordmark } from '@/components/brand';
import { cn } from '@/lib/utils';
import { hasConfiguredModel } from '@/app/model-status';
import type { AppShell } from '@/app/shell';
import { isTauri } from '@/app/window-kind';
import { isRunning, pendingInterruption, type TranscriptItem } from '@/app/transcript';
import { useSettings } from '@/settings/store';
import { hidePanelToTray, minimizePanel, setPanelAlwaysOnTop } from '@/platform/tauri/panel-window';
import { Composer, ModelChip } from './Composer';
import { activeSkill, isTaskStatus } from './controller';
import { usePanel, usePanelState } from './context';
import { ModelIssueBanner } from './ModelIssueBanner';
import { StatusIndicator } from './StatusIndicator';
import { UpdateNotice } from './UpdateNotice';
import { VersionLabel } from './VersionLabel';
import { formatCost } from './format';
import { fmtClock, fmtFraction, fmtInt, isolate } from '@/i18n/format';
import { Transcript } from './Transcript';
import { AutonomySheet, AutopilotBadge } from './Autonomy';

export const PANEL_WIDTH = 440;
export const PANEL_EXPANDED_HEIGHT = 660;
/** Transparent margin around the card (room for its shadow). */
const INSET = 12;
const SIZE_KEY = 'opendive.panel.size.v1';

const isEditable = (t: EventTarget | null): boolean => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
};

function readSize(): { w: number; h: number } | null {
  try {
    const v = JSON.parse(window.localStorage.getItem(SIZE_KEY) ?? 'null') as { w?: unknown; h?: unknown } | null;
    if (v && typeof v.w === 'number' && typeof v.h === 'number' && v.w >= 340 && v.h >= 420) return { w: v.w, h: v.h };
  } catch {
    /* no storage */
  }
  return null;
}

/** Native window calls only exist inside the app; in the browser demo / tests they are no-ops. */
const native = (fn: () => Promise<void>) => {
  if (!isTauri()) return;
  void fn().catch((e) => console.warn('[panel] window control failed', e));
};

/**
 * `tooltip`: text of the bubble when it differs from the accessible name (shortcut, reason).
 * `unavailable`: looks and reads as disabled but stays focusable, so the tooltip can say why.
 */
function IconButton({ label, onClick, children, active = false, testId, tooltip, unavailable = false }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean; testId?: string; tooltip?: string; unavailable?: boolean }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={label}
          aria-pressed={active || undefined}
          aria-disabled={unavailable || undefined}
          data-testid={testId}
          onClick={onClick}
          className={cn('size-[32px] rounded-lg text-dim hover:text-foreground [&_svg]:size-[17px]', active && 'text-brand-text', unavailable && 'opacity-45')}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{tooltip ?? label}</TooltipContent>
    </Tooltip>
  );
}

function usePinned(): [boolean, () => void] {
  // `general.window.alwaysOnTop` is added by the window lot: read it defensively, default true.
  const stored = useSettings((s) => (s.settings.general as { window?: { alwaysOnTop?: unknown } }).window?.alwaysOnTop);
  const fromSettings = typeof stored === 'boolean' ? stored : true;
  const [pinned, setPinned] = useState(fromSettings);
  const [seen, setSeen] = useState(fromSettings);
  if (seen !== fromSettings) {
    setSeen(fromSettings);
    setPinned(fromSettings);
  }
  return [
    pinned,
    () => {
      const next = !pinned;
      setPinned(next);
      native(() => setPanelAlwaysOnTop(next));
    },
  ];
}

/**
 * Move the panel by dragging its header. The move starts only once the pointer has moved with the
 * button held, not on the press: `data-tauri-drag-region` asked the window manager for a move on
 * every press, and a quick click then left it in its keyboard "move" mode, which ate the next key
 * (the first Escape of Escape Escape: scripts/focus-stress.sh `escheader`).
 */
function useHeaderDrag(onClick: () => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    'data-drag-area': true,
    onPointerDown: (e: React.PointerEvent) => {
      start.current = e.button === 0 && !(e.target as HTMLElement).closest('button, a, [role="button"]') ? { x: e.screenX, y: e.screenY } : null;
    },
    onPointerMove: (e: React.PointerEvent) => {
      const s = start.current;
      if (!s) return;
      if ((e.buttons & 1) === 0) {
        start.current = null;
        return;
      }
      if (Math.abs(e.screenX - s.x) + Math.abs(e.screenY - s.y) < 4) return;
      start.current = null;
      native(async () => {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        await getCurrentWindow().startDragging();
      });
    },
    onPointerUp: () => {
      // A click (no drag) on the header: the user wants the panel, give it the keyboard (Escape
      // Escape must reach it; GNOME keeps it non-focusable while the agent acts). A drag does not
      // take the keyboard from the app the agent works in.
      if (start.current) onClick();
      start.current = null;
    },
  };
}

function Header() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const expanded = usePanelState((s) => s.expanded);
  const [pinned, togglePin] = usePinned();
  const inVoice = usePanelState((s) => s.voice.conversation);
  const drag = useHeaderDrag(() => panel.claimKeyboard());
  return (
    <div {...drag} className="flex h-12 shrink-0 items-center gap-2 ps-3.5 pe-2">
      {/* pointer-events-none lets the header (the drag region) receive the press; only the version label takes clicks. */}
      <div className="pointer-events-none flex min-w-0 items-center gap-1.5">
        <div className="flex shrink-0 items-center gap-2">
          <BrandMark className="size-[26px]" />
          <Wordmark className="text-[15px]" />
        </div>
        <VersionLabel />
      </div>
      {/* Empty middle: drag area (the e2e scenarios click here to focus the panel). */}
      <div className="min-w-0 flex-1 self-stretch" />
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton
          label={t('newConversation.label')}
          tooltip={inVoice ? t('newConversation.voiceHint') : t('newConversation.tooltip', { keys: 'Ctrl+N' })}
          unavailable={inVoice}
          onClick={() => void panel.newConversation()}
          testId="new-conversation-button"
        >
          <SquarePen />
        </IconButton>
        <IconButton label={t(pinned ? 'header.unpin' : 'header.pin')} active={pinned} onClick={togglePin} testId="pin-button">
          {pinned ? <Pin /> : <PinOff />}
        </IconButton>
        <IconButton label={t('header.minimize')} onClick={() => native(minimizePanel)}>
          <Minus />
        </IconButton>
        <IconButton label={t('header.settings')} onClick={() => panel.openSettings()}>
          <SettingsIcon />
        </IconButton>
        <IconButton label={t(expanded ? 'header.collapse' : 'header.expand')} onClick={() => panel.setExpanded(!expanded)} testId="collapse-button">
          {expanded ? <ChevronUp /> : <ChevronDown />}
        </IconButton>
        <IconButton label={t('header.hide')} onClick={() => native(hidePanelToTray)}>
          <X />
        </IconButton>
      </div>
    </div>
  );
}

/** Steps of the task in flight: tool calls since the last user message that started it. */
function stepCount(items: readonly TranscriptItem[]): number {
  let n = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    // a stopped or failed task has no `done`: the message that started this task bounds the count too
    if (it.kind === 'done' || (it.kind === 'user' && it.startsTask !== false)) break;
    if (it.kind === 'tool') n++;
  }
  return n;
}

/** Milliseconds since the calling component mounted (it is mounted when a task starts), every second. */
function useElapsed(): number {
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const id = setInterval(() => setMs(Date.now() - start), 1000);
    return () => clearInterval(id);
  }, []);
  return ms;
}

/**
 * Step / cost / time of the running task, from the whole line to the shortest form: the time goes
 * first, then the cost, then "Step 3/50" becomes "3/50". The status pill and the Stop button never shrink.
 */
function RunProgress({ calls, steps, maxSteps, cost }: { calls: number; steps: number; maxSteps: number; cost: number | undefined }) {
  const { t } = useTranslation('panel');
  const elapsed = useElapsed();
  const step = calls > 0 ? t('run.stepOf', { n: calls, max: maxSteps }) : steps > 0 ? t('run.step', { n: steps }) : '';
  const short = calls > 0 ? fmtFraction(calls, maxSteps) : steps > 0 ? fmtInt(steps) : '';
  const money = cost !== undefined && cost > 0 ? (formatCost(cost) ?? '') : '';
  const clock = fmtClock(elapsed);
  const line = (...parts: string[]) =>
    parts
      .filter(Boolean)
      .map((p) => isolate(p))
      .join(' · ');
  const variants = [line(step, money, clock), line(step, money), line(step), line(short)].filter((v, i, a) => v && a.indexOf(v) === i);
  return <FitLine variants={variants} className="text-2xs tabular-nums text-faint" testId="run-progress" />;
}

/**
 * The longest of `variants` (longest first) that fits the room left in the row, without ever
 * pushing its neighbours; the first variant (the whole line) in a tooltip. When none fits, nothing
 * is shown. Measured on hidden copies, again whenever the row is resized or the texts change.
 */
function FitLine({ variants, className, testId }: { variants: string[]; className?: string; testId?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const copies = useRef<HTMLSpanElement>(null);
  const [pick, setPick] = useState(0);
  const key = variants.join('\u0001');
  useLayoutEffect(() => {
    const el = box.current;
    const m = copies.current;
    if (!el || !m) return;
    const measure = () => {
      const room = el.clientWidth;
      if (!room) return setPick(0); // not laid out (tests, hidden window): keep the whole line
      const widths = [...m.children].map((c) => (c as HTMLElement).getBoundingClientRect().width);
      const i = widths.findIndex((w) => w <= room + 0.5);
      setPick(i < 0 ? variants.length : i);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for the variants
  }, [key]);
  const shown = variants[pick] ?? '';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span ref={box} className={cn('relative min-w-0 flex-1 overflow-hidden whitespace-nowrap text-end', className)} data-testid={testId} aria-label={variants[0]}>
          <span ref={copies} aria-hidden className="pointer-events-none invisible absolute end-0 top-0 flex flex-col items-end">
            {variants.map((v, i) => (
              <span key={i} className="whitespace-nowrap">
                {v}
              </span>
            ))}
          </span>
          <span data-shown>{shown}</span>
        </span>
      </TooltipTrigger>
      {variants[0] && <TooltipContent side="bottom">{variants[0]}</TooltipContent>}
    </Tooltip>
  );
}

/** Live status line: the status pill, and while a task runs the step / time and Pause / Stop. */
function StatusRow() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const status = usePanelState((s) => s.transcript.status);
  const detail = usePanelState((s) => s.transcript.statusDetail);
  const skill = usePanelState((s) => activeSkill(s.transcript));
  const steps = usePanelState((s) => stepCount(s.transcript.items));
  // Model calls of the running task = the agent's steps, against the limit of Settings → Safety; and the cost so far.
  const calls = usePanelState((s) => s.transcript.usage.calls);
  const cost = usePanelState((s) => s.transcript.usage.costUsd);
  const maxSteps = useSettings((s) => s.settings.safety.maxStepsPerTask);
  const running = isRunning(status);
  const task = isTaskStatus(status);
  const working = status === 'thinking' || status === 'acting';
  return (
    <div className="relative shrink-0 px-3 pb-2">
      <div className="flex h-[34px] items-center gap-2">
        <StatusIndicator status={status} detail={detail} />
        {skill && (
          // Compact: the skill is also written out in the timeline ("Skill: …").
          <Tooltip>
            <TooltipTrigger asChild>
              <span data-testid="skill-chip" className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-soft text-brand-text">
                <Sparkles aria-hidden className="size-3.5" />
                <span className="sr-only">{skill.name}</span>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('skill.activated', { name: skill.name })}</TooltipContent>
          </Tooltip>
        )}
        {task ? <RunProgress calls={calls} steps={steps} maxSteps={maxSteps} cost={cost} /> : <div className="flex-1" />}
        {!running && <ModelChip className="max-w-[170px]" />}
        {task && (
          <IconButton label={t(status === 'paused' ? 'header.resume' : 'header.pause')} onClick={() => (status === 'paused' ? panel.resume() : panel.pause())} testId="pause-button">
            {status === 'paused' ? <Play /> : <Pause />}
          </IconButton>
        )}
        {running && (
          <Button
            type="button"
            data-testid="stop-button"
            onClick={() => void panel.stop()}
            aria-label={t('header.stop')}
            className="od-enter h-[32px] shrink-0 gap-1.5 rounded-lg bg-danger px-3.5 text-sm font-semibold text-white shadow-sm hover:bg-danger/85"
          >
            <Square className="size-3 fill-current" />
            {t('header.stop')}
          </Button>
        )}
      </div>
      <div aria-hidden className={cn('absolute inset-x-0 bottom-0 h-px bg-line', working && 'od-progress h-[2px] bg-brand-soft')} />
    </div>
  );
}

function SetupBanner() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  return (
    <div className="od-enter mx-3 mb-1 flex items-center gap-3 rounded-2xl border border-brand/35 bg-brand-soft px-3 py-2.5 text-sm" data-testid="setup-banner">
      <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-full bg-brand text-brand-fg">
        <Sparkles className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-foreground">{t('setup.title')}</p>
        <p className="text-xs text-dim">{t('setup.hint')}</p>
      </div>
      <Button className="h-8 px-3" onClick={() => panel.openSettings('get-started')}>
        {t('setup.action')}
      </Button>
    </div>
  );
}

function Notice() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const notice = usePanelState((s) => s.notice);
  const action = usePanelState((s) => s.noticeAction);
  if (!notice) return null;
  return (
    <div role="alert" className="od-enter mx-3 mb-1 flex items-start gap-2 rounded-xl border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-foreground" data-testid="notice">
      <span className="min-w-0 flex-1 break-words">
        {notice}
        {action && (
          <>
            {' '}
            <button type="button" className="underline" data-testid="notice-action" onClick={() => panel.openSettings(action.page)}>
              {action.label}
            </button>
          </>
        )}
      </span>
      <button type="button" aria-label={t('dismiss')} className="grid size-6 place-items-center rounded-md text-dim hover:bg-warn/15 hover:text-foreground" onClick={() => panel.dismissNotice()}>
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** Global shortcuts the OS refused (taken by another app, unsupported...): tell the user, once. */
function ShortcutFailures() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const failures = usePanelState((s) => s.shortcutFailures);
  const [dismissed, setDismissed] = useState('');
  const key = failures.join(',');
  if (!failures.length || dismissed === key) return null;
  return (
    <div role="status" className="od-enter mx-3 mb-1 flex items-start gap-2 rounded-xl border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-foreground" data-testid="shortcut-failures">
      <span className="min-w-0 flex-1 break-words">
        {t('shortcutFailures.text', { ids: failures.map((f) => f.replace(/^skill:/, '')).join(', ') })}{' '}
        <button type="button" className="font-medium underline" onClick={() => panel.openSettings('shortcuts')}>
          {t('shortcutFailures.action')}
        </button>
      </span>
      <button type="button" aria-label={t('dismiss')} className="grid size-6 place-items-center rounded-md text-dim hover:bg-warn/15 hover:text-foreground" onClick={() => setDismissed(key)}>
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** "New conversation" asked while a task runs: nothing is stopped until the user agrees. */
function NewConversationConfirm() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const asking = usePanelState((s) => s.confirmNew);
  if (!asking) return null;
  return (
    <div role="group" aria-label={t('newConversation.confirmTitle')} className="od-enter mx-3 mb-1 rounded-2xl border border-warn/40 bg-warn-soft px-3 py-2.5 text-sm" data-testid="new-conversation-confirm">
      <p className="font-semibold text-foreground">{t('newConversation.confirmTitle')}</p>
      <p className="mt-0.5 text-xs text-dim">{t('newConversation.confirmText')}</p>
      <div className="mt-2 flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" className="h-8 px-3" autoFocus onClick={() => panel.cancelNewConversation()}>
          {t('newConversation.confirmCancel')}
        </Button>
        <Button type="button" className="h-8 bg-danger px-3 font-semibold text-white hover:bg-danger/85" onClick={() => void panel.confirmNewConversation()}>
          {t('newConversation.confirmStart')}
        </Button>
      </div>
    </div>
  );
}

/** The whole panel window: draggable header, live status, transcript (expanded), composer. */
export function PanelView({ shell }: { shell: AppShell }) {
  const panel = usePanel();
  const expanded = usePanelState((s) => s.expanded);
  const status = usePanelState((s) => s.transcript.status);
  const configured = useSettings((s) => hasConfiguredModel(s.settings));
  const autonomy = useSettings((s) => s.settings.safety.autonomy ?? 'semi');
  const cardRef = useRef<HTMLDivElement>(null);
  const showSetup = !configured && !panel.runtime.demo;
  // Collapsed and idle: a compact bar (header + composer). Anything going on: the status line shows.
  const showStatus = expanded || status !== 'idle';

  // Window size: the user's size (or the default) when expanded, as tall as the content when collapsed.
  useEffect(() => {
    const saved = readSize();
    const width = saved?.w ?? PANEL_WIDTH;
    if (expanded) {
      void shell.panel.resize(width, saved?.h ?? PANEL_EXPANDED_HEIGHT, 'top');
      // Remember a size the user picks by dragging the window edges.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onResize = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const w = window.innerWidth;
          const h = window.innerHeight;
          if (w < 340 || h < 420) return;
          try {
            window.localStorage.setItem(SIZE_KEY, JSON.stringify({ w, h }));
          } catch {
            /* no storage */
          }
        }, 400);
      };
      window.addEventListener('resize', onResize);
      return () => {
        clearTimeout(timer);
        window.removeEventListener('resize', onResize);
      };
    }
    const el = cardRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const fit = () => void shell.panel.resize(width, Math.ceil(el.getBoundingClientRect().height) + INSET, 'top');
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, [expanded, shell]);

  // Keyboard: double Escape stops; Y / N answer a pending confirmation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+N: new conversation (the composer does not use it, so it works while typing too).
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        void panel.newConversation();
        return;
      }
      if (e.key === 'Escape' && !e.defaultPrevented) {
        // Escape answers "Stop and start / Cancel" with Cancel, and does not count as a stop press.
        if (panel.store.getState().confirmNew) {
          panel.cancelNewConversation();
          return;
        }
        panel.escape();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || isEditable(e.target)) return;
      const k = e.key.toLowerCase();
      if (k !== 'y' && k !== 'n') return;
      const pending = pendingInterruption(panel.store.getState().transcript.items);
      if (pending?.kind === 'confirmation') {
        e.preventDefault();
        panel.confirm(pending.id, k === 'y');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel]);

  return (
    <div className={cn('box-border flex w-screen p-1.5', expanded ? 'h-screen' : 'items-start')}>
      <div
        ref={cardRef}
        data-testid="panel-card"
        onPointerDownCapture={(e) => {
          const el = e.target as HTMLElement;
          // the message box and the header (not its buttons) ask for the keyboard
          panel.pointerDownOnPanel(!el.closest('button') && !!el.closest('textarea, [data-drag-area], [data-keyboard]'));
        }}
        data-expanded={expanded}
        data-status={status}
        data-autonomy={autonomy}
        className={cn(
          'flex min-h-0 w-full flex-col overflow-hidden rounded-[18px] border border-[var(--panel-border)] bg-[var(--panel-bg)] text-foreground shadow-panel-window',
          // full autopilot: the whole panel is framed in amber
          autonomy === 'full' && 'border-2 border-warn',
          expanded && 'h-full',
        )}
      >
        <Header />
        <AutopilotBadge />
        {showStatus && <StatusRow />}
        {expanded && <Transcript />}
        {showSetup && <SetupBanner />}
        {!showSetup && <ModelIssueBanner />}
        <Notice />
        <UpdateNotice />
        <NewConversationConfirm />
        <ShortcutFailures />
        <AutonomySheet />
        <Composer />
      </div>
    </div>
  );
}
