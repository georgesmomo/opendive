/** Renderers of the transcript items (one component per `TranscriptItem['kind']`). */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AppWindow, Camera, Check, ChevronRight, CircleAlert, CircleCheck, Coins, Footprints, Hand, Highlighter, Keyboard, LoaderCircle, Mic,
  MessageCircleQuestion, MousePointerClick, MoveVertical, RotateCcw, Settings as SettingsIcon, ShieldAlert, Sparkles, TriangleAlert, Wrench, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BrandMark } from '@/components/brand';
import { cn } from '@/lib/utils';
import type { TranscriptItem } from '@/app/transcript';
import { buildStepSentence } from '@/app/step-sentence';
import { fmtSeconds, fmtSize } from '@/i18n/format';
import { formatBytes, formatDuration, usageParts } from './format';
import { usePanel } from './context';
import { Markdown } from './markdown';

type Item<K extends TranscriptItem['kind']> = Extract<TranscriptItem, { kind: K }>;

type Tone = 'warn' | 'danger' | 'brand' | 'neutral' | 'good';
const TONE_CARD: Record<Tone, string> = {
  warn: 'border-warn/35 bg-warn-soft',
  danger: 'border-danger/35 bg-danger-soft',
  brand: 'border-brand/35 bg-brand-soft',
  neutral: 'border-line bg-surface-2',
  good: 'border-good/30 bg-good-soft',
};
const TONE_ICON: Record<Tone, string> = {
  warn: 'bg-warn/15 text-warn',
  danger: 'bg-danger/15 text-danger',
  brand: 'bg-brand/15 text-brand-text',
  neutral: 'bg-surface-sunken text-dim',
  good: 'bg-good/15 text-good',
};

function Card({ tone, icon, title, children, testId, className }: { tone: Tone; icon: ReactNode; title: ReactNode; children?: ReactNode; testId?: string; className?: string }) {
  return (
    // A named group: screen readers (and the accessibility-tree e2e tests) see the card by its title.
    <div
      className={cn('od-enter rounded-2xl border p-3.5 text-sm', TONE_CARD[tone], className)}
      data-testid={testId}
      role="group"
      aria-label={typeof title === 'string' ? title : undefined}
    >
      <div className="flex items-center gap-2.5 font-semibold text-foreground">
        <span aria-hidden className={cn('grid size-7 shrink-0 place-items-center rounded-full [&_svg]:size-4', TONE_ICON[tone])}>
          {icon}
        </span>
        <span className="min-w-0">{title}</span>
      </div>
      {children && <div className="mt-2.5">{children}</div>}
    </div>
  );
}

// ───────────── messages ─────────────

export function UserMessage({ item }: { item: Item<'user'> }) {
  const { t } = useTranslation('panel');
  return (
    <div className="od-enter flex justify-end ps-10" data-testid="user-message">
      <div dir="auto" className="max-w-full select-text whitespace-pre-wrap break-words rounded-2xl rounded-ee-md bg-ink px-3.5 py-2 text-base text-white shadow-sm dark:bg-surface-2 dark:text-foreground dark:ring-1 dark:ring-line">
        {item.via === 'voice' && <Mic aria-label={t('transcript.viaVoice')} className="me-1.5 inline size-3.5 -translate-y-px text-brand" />}
        {item.text}
      </div>
    </div>
  );
}

export function AssistantAvatar({ busy = false }: { busy?: boolean }) {
  return (
    <span aria-hidden className="relative mt-0.5 grid size-7 shrink-0 place-items-center">
      {busy && <span className="absolute inset-0 animate-spin rounded-full border-2 border-brand/20 border-t-brand" />}
      <BrandMark className={busy ? 'size-5' : 'size-6'} />
    </span>
  );
}

export function AssistantMessage({ item }: { item: Item<'assistant'> }) {
  return (
    <div className="od-enter flex gap-2.5" data-testid="assistant-message">
      <AssistantAvatar />
      <div dir="auto" className="min-w-0 flex-1 select-text break-words pt-0.5 text-base leading-relaxed text-foreground">
        <Markdown text={item.text} />
        {item.streaming && <span aria-hidden className="ms-0.5 inline-block h-4 w-[3px] translate-y-0.5 rounded-full bg-brand [animation:od-pulse-dot_0.9s_ease-in-out_infinite]" />}
      </div>
    </div>
  );
}

// ───────────── timeline steps ─────────────

const TOOL_ICON: Record<string, typeof Wrench> = {
  click: MousePointerClick,
  double_click: MousePointerClick,
  right_click: MousePointerClick,
  type_text: Keyboard,
  press_key: Keyboard,
  scroll: MoveVertical,
  open_app: AppWindow,
  screenshot: Camera,
  annotate: Highlighter,
  ask_user: MessageCircleQuestion,
  done: Check,
};

function StepIcon({ Icon, state }: { Icon: typeof Wrench; state: Item<'tool'>['state'] }) {
  const { t } = useTranslation('panel');
  return (
    <span
      className={cn(
        'relative z-[1] grid size-7 shrink-0 place-items-center rounded-full border bg-[var(--panel-bg)] transition-colors duration-300',
        state === 'running' && 'border-brand/50 text-brand-text',
        state === 'ok' && 'border-line text-dim',
        state === 'failed' && 'border-danger/45 text-danger',
      )}
    >
      <Icon aria-hidden className="size-3.5" />
      <span className="absolute -bottom-0.5 -end-0.5 grid size-3.5 place-items-center rounded-full bg-[var(--panel-bg)]">
        {state === 'running' && <LoaderCircle aria-label={t('tool.running')} className="size-3 animate-spin text-brand" />}
        {state === 'ok' && <CircleCheck aria-label={t('tool.ok')} className="size-3 text-good [animation:od-pop_0.35s_ease-out]" />}
        {state === 'failed' && <CircleAlert aria-label={t('tool.failed')} className="size-3 text-danger" />}
      </span>
    </span>
  );
}

export function ToolChip({ item }: { item: Item<'tool'> }) {
  const { t, i18n } = useTranslation('panel');
  const [open, setOpen] = useState(false);
  const Icon = TOOL_ICON[item.call.name] ?? Wrench;
  const hasInput = item.call.input !== undefined && item.call.input !== null && JSON.stringify(item.call.input) !== '{}';
  const ms = item.startedAt !== undefined && item.endedAt !== undefined ? item.endedAt - item.startedAt : undefined;
  const sentence = buildStepSentence(t, item.call, item.state, i18n.language || 'en');
  return (
    <div className="od-enter" data-testid="tool-chip" data-state={item.state}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="group flex w-full items-center gap-2.5 rounded-xl py-1 ps-0.5 pe-1.5 text-start transition-colors hover:bg-surface-2"
      >
        <StepIcon Icon={Icon} state={item.state} />
        <span className={cn('min-w-0 flex-1 truncate text-sm', item.state === 'failed' ? 'text-danger' : item.state === 'running' ? 'font-medium text-foreground' : 'text-foreground/90')}>
          {sentence}
        </span>
        {ms !== undefined && ms >= 100 && <span className="shrink-0 text-2xs tabular-nums text-faint">{fmtSeconds(ms / 1000, ms < 10_000 ? 1 : 0)}</span>}
        <ChevronRight aria-hidden className={cn('size-3.5 shrink-0 text-faint opacity-0 transition group-hover:opacity-100 rtl:-scale-x-100', open && 'rotate-90 opacity-100')} />
      </button>
      {open && (
        <div className="od-enter mb-1 ms-[38px] mt-0.5 space-y-1 rounded-lg border border-line bg-surface-sunken p-2.5 font-mono text-2xs text-dim">
          <div className="text-faint">{item.call.name}</div>
          {hasInput && <pre className="od-scroll max-h-32 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(item.call.input, null, 2)}</pre>}
          {item.result && <div className={item.state === 'failed' ? 'text-danger' : 'text-foreground'}>{item.result}</div>}
        </div>
      )}
    </div>
  );
}

/** One or more consecutive screenshots, folded into one quiet line. */
export function FrameNote({ item, count = 1 }: { item: Item<'frame'>; count?: number }) {
  const { t } = useTranslation('panel');
  return (
    <div className="od-enter flex items-center gap-2.5 py-0.5 ps-0.5 text-xs text-faint" data-testid="frame-note">
      <span aria-hidden className="relative z-[1] grid size-7 shrink-0 place-items-center">
        <span className="grid size-5 place-items-center rounded-full bg-surface-sunken">
          <Camera className="size-3" />
        </span>
      </span>
      <span className="min-w-0 truncate" title={t('frame.note', { reason: t(`frame.reason.${item.reason}`), size: fmtSize(item.width, item.height), bytes: formatBytes(item.bytes) })}>
        {t(count > 1 ? 'frame.lookedMany' : 'frame.looked', { count })}
        <span className="text-faint/80"> · {fmtSize(item.width, item.height)}</span>
      </span>
    </div>
  );
}

export function SkillNote({ item }: { item: Item<'skill'> }) {
  const { t } = useTranslation('panel');
  return (
    <div className="od-enter flex items-center gap-2.5 py-0.5 ps-0.5 text-sm text-brand-text" data-testid="skill-note">
      <span aria-hidden className="relative z-[1] grid size-7 shrink-0 place-items-center rounded-full bg-brand-soft ring-4 ring-[var(--panel-bg)]">
        <Sparkles className="size-3.5" />
      </span>
      <span className="truncate font-medium">{t('skill.activated', { name: item.name })}</span>
    </div>
  );
}

/** Vertical rail that ties consecutive steps together. */
export function Timeline({ children }: { children: ReactNode }) {
  return (
    <div className="relative flex flex-col gap-0.5 before:absolute before:bottom-3.5 before:start-[14.5px] before:top-3.5 before:w-px before:bg-line" data-testid="timeline">
      {children}
    </div>
  );
}

// ───────────── interruptions ─────────────

function Countdown({ expiresAt }: { expiresAt: number }) {
  // Remaining time at mount drives a pure CSS animation (no timers, no re-renders).
  const [total] = useState(() => Math.max(0, expiresAt - Date.now()));
  if (total <= 0) return null;
  return (
    <div aria-hidden className="mt-3 h-1 overflow-hidden rounded-full bg-warn/15">
      <div className="h-full origin-left rounded-full bg-warn rtl:origin-right" style={{ animation: `od-countdown ${total}ms linear forwards` }} />
    </div>
  );
}

function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd dir="ltr" className={cn('ms-1 rounded-md px-1.5 py-px font-mono text-2xs font-medium', className)}>{children}</kbd>;
}

export function ConfirmationCard({ item }: { item: Item<'confirmation'> }) {
  const { t, i18n } = useTranslation('panel');
  const panel = usePanel();
  const approve = useRef<HTMLButtonElement>(null);
  const pending = item.state === 'pending';
  const action = buildStepSentence(t, item.call, 'running', i18n.language || 'en');
  useEffect(() => {
    if (pending) approve.current?.focus();
  }, [pending]);
  if (!pending) {
    const done = item.state === 'approved' && item.scope === 'task' ? 'approvedTask' : item.state === 'approved' && item.scope === 'always' ? 'approvedAlways' : item.state;
    return (
      <div className="od-enter flex items-center gap-2.5 py-0.5 ps-0.5 text-sm text-dim" data-testid="confirmation-done" data-scope={item.scope}>
        <span aria-hidden className="grid size-7 shrink-0 place-items-center">
          {item.state === 'approved' ? <CircleCheck className="size-4 text-good" /> : <X className="size-4 text-danger" />}
        </span>
        <span className="truncate">{t(`confirmation.${done}`, { action })}</span>
      </div>
    );
  }
  const cmd = item.call.commandLine;
  return (
    <Card tone="warn" icon={<ShieldAlert />} title={t('confirmation.title')} testId="confirmation-card" className="shadow-[0_6px_20px_-8px_var(--warn)]">
      <div className="rounded-xl bg-[var(--panel-bg)] px-3 py-2.5 ring-1 ring-warn/25">
        {/* what: the whole command when there is one (typing it and pressing Enter are one decision) */}
        {cmd ? (
          <>
            <p className="text-sm font-medium text-foreground">{t(item.call.name === 'type_text' ? 'confirmation.typeAndRun' : 'confirmation.runCommand')}</p>
            <pre dir="ltr" data-testid="confirmation-command" className="od-scroll mt-1 max-h-24 select-text overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-sunken px-2 py-1.5 font-mono text-sm text-foreground">{cmd}</pre>
          </>
        ) : (
          <p className="select-text text-base font-medium text-foreground">{action}</p>
        )}
        {/* where */}
        {item.call.app && <p className="mt-1 text-xs text-faint">{t('confirmation.inApp', { app: item.call.app })}</p>}
        {/* why: the core's reason is English ("declared by the model"): show the kind in the user's language */}
        {item.call.sensitive ? (
          <p className="mt-1 select-text text-sm text-dim">{t(`confirmation.kinds.${item.call.sensitive.kind}`, { defaultValue: item.call.sensitive.reason })}</p>
        ) : (
          item.autonomy === 'supervised' && <p className="mt-1 text-sm text-dim">{t('confirmation.supervised')}</p>
        )}
      </div>
      {item.expiresAt !== undefined && <Countdown expiresAt={item.expiresAt} />}
      <div className="mt-3 flex items-center gap-2">
        <Button ref={approve} className="h-9 flex-1 text-sm" onClick={() => panel.confirm(item.id, true)} data-testid="confirm-allow">
          <Check /> {t('confirmation.approve')} <Kbd className="bg-black/10">Y</Kbd>
        </Button>
        <Button className="h-9 flex-1 text-sm" variant="outline" onClick={() => panel.confirm(item.id, false)} data-testid="confirm-deny">
          <X /> {t('confirmation.deny')} <Kbd className="bg-surface-sunken text-dim">N</Kbd>
        </Button>
      </div>
      {item.key && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-1 gap-y-1">
          <Button variant="ghost" className="h-8 px-2.5 text-xs" onClick={() => panel.confirm(item.id, true, 'task')} data-testid="confirm-allow-task">
            {t('confirmation.allowTask')}
          </Button>
          {item.canAlwaysAllow !== false && (
            <Button variant="ghost" className="h-8 px-2.5 text-xs" onClick={() => panel.confirm(item.id, true, 'always')} data-testid="confirm-allow-always">
              {t('confirmation.allowAlways')}
            </Button>
          )}
        </div>
      )}
    </Card>
  );
}

export function QuestionCard({ item }: { item: Item<'question'> }) {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const [text, setText] = useState('');
  if (item.state === 'answered') {
    return (
      <div className="od-enter flex items-start gap-2.5 py-0.5 ps-0.5 text-sm text-dim" data-testid="question-done">
        <span aria-hidden className="grid size-7 shrink-0 place-items-center">
          <MessageCircleQuestion className="size-4" />
        </span>
        <span dir="auto" className="select-text pt-1">
          {item.text}
          {item.answer && (
            <span className="font-medium text-foreground">
              {' '}
              <span aria-hidden className="inline-block rtl:-scale-x-100">
                {'→'}
              </span>{' '}
              <bdi>{item.answer}</bdi>
            </span>
          )}
        </span>
      </div>
    );
  }
  return (
    <Card tone="brand" icon={<MessageCircleQuestion />} title={t('question.title')} testId="question-card">
      <p dir="auto" className="select-text text-base text-foreground">{item.text}</p>
      {item.choices && item.choices.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={t('question.choices')}>
          {item.choices.map((c) => (
            <Button key={c} variant="outline" className="h-8 rounded-full px-3.5 text-sm hover:border-brand/60 hover:bg-brand-soft" onClick={() => panel.answer(item.id, c)}>
              {c}
            </Button>
          ))}
        </div>
      )}
      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          panel.answer(item.id, text);
          setText('');
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={t('question.answerLabel')}
          placeholder={t('question.placeholder')}
          className="h-9 min-w-0 flex-1 select-text rounded-lg border border-input bg-[var(--panel-bg)] px-3 text-sm outline-none placeholder:text-faint focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
        />
        <Button className="h-9" type="submit" disabled={!text.trim()}>
          {t('question.send')}
        </Button>
      </form>
    </Card>
  );
}

/** "Resuming in 3 s… · Stay paused": the countdown of the automatic resume after a takeover. */
function AutoResume({ at, onStay }: { at: number; onStay: () => void }) {
  const { t } = useTranslation('panel');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.ceil((at - now) / 1000));
  const label = t('takeover.autoResume', { s });
  return (
    <div className="mt-2 flex items-center justify-between gap-2 text-sm" data-testid="takeover-countdown">
      {/* named element: screen readers (and the e2e accessibility checks) read the countdown */}
      <span className="tabular-nums" role="status" aria-label={label}>{label}</span>
      <Button variant="ghost" className="h-8 px-2" onClick={onStay} data-testid="takeover-stay">
        {t('takeover.stayPaused')}
      </Button>
    </div>
  );
}

export function TakeoverCard({ item }: { item: Item<'takeover'> }) {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  if (item.state !== 'active') {
    return (
      <div className="od-enter flex items-center gap-2.5 py-0.5 ps-0.5 text-sm text-dim" data-testid="takeover-done" data-state={item.state} role="note" aria-label={t(`takeover.${item.state}`)}>
        <span aria-hidden className="grid size-7 shrink-0 place-items-center">
          <Hand className="size-4" />
        </span>
        <span>{t(`takeover.${item.state}`)}</span>
      </div>
    );
  }
  return (
    <Card tone="warn" icon={<Hand />} title={t('takeover.title')} testId="takeover-card">
      <p className="text-sm text-dim">{t(item.by === 'mouse' ? 'takeover.byMouse' : 'takeover.byKeyboard')}</p>
      {typeof item.resumeAt === 'number' && <AutoResume at={item.resumeAt} onStay={() => panel.stayPaused()} />}
      <div className="mt-3 flex gap-2">
        <Button className="h-9 flex-1" onClick={() => panel.resume()}>
          {t('takeover.resume')}
        </Button>
        <Button className="h-9 flex-1" variant="destructive" onClick={() => void panel.stop()}>
          {t('takeover.stop')}
        </Button>
      </div>
    </Card>
  );
}

export function BlockedCard({ item }: { item: Item<'blocked'> }) {
  const { t } = useTranslation('panel');
  return (
    <Card tone="warn" icon={<TriangleAlert />} title={t('blocked.title')} testId="blocked-card">
      <p className="select-text text-sm text-dim">{item.reason}</p>
    </Card>
  );
}

export function ErrorCard({ item }: { item: Item<'error'> }) {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  return (
    <Card tone="danger" icon={<CircleAlert />} title={t('error.title')} testId="error-card">
      <p dir="auto" className="select-text break-words text-sm text-dim">{item.message}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {item.recoverable && (
          <Button className="h-8" onClick={() => panel.retry()}>
            <RotateCcw /> {t('error.retry')}
          </Button>
        )}
        <Button className="h-8" variant="outline" onClick={() => panel.openSettings()}>
          <SettingsIcon /> {t('error.openSettings')}
        </Button>
      </div>
    </Card>
  );
}

// ───────────── closing lines ─────────────

function UsageLine({ usage }: { usage: Item<'usage'>['usage'] }) {
  const { t } = useTranslation('panel');
  const p = usageParts(usage);
  return (
    <span data-testid="usage-line">
      {t('usage.line', { count: p.calls, input: p.input, output: p.output })}
      {p.cost && ` · ${p.cost}`}
    </span>
  );
}

export function UsageNote({ item }: { item: Item<'usage'> }) {
  return (
    <div className="od-enter flex items-center gap-1.5 ps-[38px] text-2xs text-faint">
      <Coins aria-hidden className="size-3" />
      <UsageLine usage={item.usage} />
    </div>
  );
}

export function DoneNote({ item }: { item: Item<'done'> }) {
  const { t } = useTranslation('panel');
  return (
    <div
      className="od-enter rounded-2xl border border-good/25 bg-good-soft p-3.5"
      data-testid="done-note"
      role="group"
      aria-label={`${item.summary} · ${t('done.stats', { count: item.steps, duration: formatDuration(item.durationMs) })}`}
    >
      <div className="flex items-center gap-2.5">
        <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-good text-white dark:text-surface [animation:od-pop_0.4s_ease-out]">
          <Check className="size-4" strokeWidth={3} />
        </span>
        <span dir="auto" className="min-w-0 flex-1 select-text text-base font-semibold text-foreground">{item.summary}</span>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 ps-[38px] text-xs text-dim">
        <span className="inline-flex items-center gap-1">
          <Footprints aria-hidden className="size-3.5 text-faint" />
          {t('done.stats', { count: item.steps, duration: formatDuration(item.durationMs) })}
        </span>
        {item.usage.calls > 0 && (
          <span className="inline-flex items-center gap-1 text-faint">
            <Coins aria-hidden className="size-3.5" />
            <UsageLine usage={item.usage} />
          </span>
        )}
        {item.autonomy && (
          <span className={cn('inline-flex items-center gap-1', item.autonomy === 'full' ? 'font-semibold text-warn' : 'text-faint')} data-testid="done-autonomy" data-level={item.autonomy}>
            <ShieldAlert aria-hidden className="size-3.5" />
            {t('done.autonomy', { level: t(`autonomy.levels.${item.autonomy}`) })}
          </span>
        )}
      </div>
    </div>
  );
}

export function TranscriptRow({ item }: { item: TranscriptItem }) {
  switch (item.kind) {
    case 'user':
      return <UserMessage item={item} />;
    case 'assistant':
      return <AssistantMessage item={item} />;
    case 'tool':
      return <ToolChip item={item} />;
    case 'frame':
      return <FrameNote item={item} />;
    case 'skill':
      return <SkillNote item={item} />;
    case 'confirmation':
      return <ConfirmationCard item={item} />;
    case 'question':
      return <QuestionCard item={item} />;
    case 'takeover':
      return <TakeoverCard item={item} />;
    case 'blocked':
      return <BlockedCard item={item} />;
    case 'error':
      return <ErrorCard item={item} />;
    case 'usage':
      return <UsageNote item={item} />;
    case 'done':
      return <DoneNote item={item} />;
  }
}
