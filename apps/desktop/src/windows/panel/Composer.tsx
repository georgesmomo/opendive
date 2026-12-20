import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUp, AudioLines, Camera, Compass, CornerDownLeft, Keyboard, LoaderCircle, Mic, MicOff, MessageCircleQuestion, MousePointer2, Sparkles, Video, Volume2, VolumeX, type LucideIcon } from 'lucide-react';
import type { AgentMode } from '@opendive/core';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useSettings } from '@/settings/store';
import { cn } from '@/lib/utils';
import { isTaskStatus, MODES, type VoiceUiState } from './controller';
import { usePanel, usePanelState } from './context';
import { Waveform, type WaveMode } from './LevelMeter';
import { applySuggestion, formatParam, historyStep, paramHint, suggestSkills, userHistory } from './slash';
import { insertIntoField, registerTypeAheadSink } from './typeahead';
import { useWindowFocused } from './window-focus';
import { pendingInterruption } from '@/app/transcript';
import { AutonomyPill } from './Autonomy';

const MODE_ICON: Record<AgentMode, LucideIcon> = { act: MousePointer2, guide: Compass, ask: MessageCircleQuestion };

/** Labelled segmented control: Act / Guide / Ask. */
export function ModeSwitcher() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const mode = usePanelState((s) => s.mode);
  return (
    <div role="radiogroup" aria-label={t('mode.label')} className="flex h-[36px] items-center gap-0.5 rounded-xl bg-surface-sunken p-[3px] ring-1 ring-line">
      {MODES.map((m) => {
        const Icon = MODE_ICON[m];
        const active = m === mode;
        return (
          <Tooltip key={m}>
            <TooltipTrigger asChild>
              <button
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={t(`mode.${m}`)}
                data-mode={m}
                onClick={() => panel.setMode(m)}
                className={cn(
                  'flex h-[30px] items-center gap-1.5 rounded-[9px] px-2 text-xs font-medium transition-all duration-200',
                  active ? 'bg-[var(--panel-bg)] text-foreground shadow-sm ring-1 ring-line-strong' : 'text-dim hover:text-foreground',
                )}
              >
                <Icon aria-hidden className={cn('size-3.5', active && 'text-brand-text')} />
                <span>{t(`mode.${m}`)}</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">{t(`mode.${m}Hint`)}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}

export function CaptureBadge() {
  const { t } = useTranslation('panel');
  const video = useSettings((s) => s.settings.capture.mode === 'video');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid="capture-badge"
          data-capture={video ? 'video' : 'capture'}
          className={cn(
            'flex h-[30px] shrink-0 items-center gap-1.5 rounded-full text-2xs font-medium ring-1',
            video ? 'bg-warn-soft px-2.5 text-warn ring-warn/30' : 'w-[30px] justify-center text-dim ring-line',
          )}
        >
          {video ? <Video aria-hidden className="size-3.5" style={{ animation: 'od-pulse-dot 1.6s ease-in-out infinite' }} /> : <Camera aria-hidden className="size-3.5" />}
          {/* the usual capture mode is a quiet icon (room for the autonomy pill); video mode, which costs more, says so */}
          <span className={video ? undefined : 'sr-only'}>{t(video ? 'capture.video' : 'capture.capture')}</span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{t(video ? 'capture.videoHint' : 'capture.captureHint')}</TooltipContent>
    </Tooltip>
  );
}

const LISTENING = new Set(['listening', 'armed']);

function MicButton() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const voice = usePanelState((s) => s.voice);
  const trigger = useSettings((s) => s.settings.voice.trigger);
  const enabled = useSettings((s) => s.settings.voice.enabled);
  const holdMode = trigger === 'push-to-talk';
  const conv = voice.conversation;
  const active = LISTENING.has(voice.state) && !voice.muted;
  const busy = !conv && (voice.state === 'transcribing' || voice.state === 'waiting-agent');
  // Outside the conversation mode: click = tap to talk (holding is for the push-to-talk shortcut).
  // In it: click = mute / unmute, or interrupt the answer while it plays (see controller.micClick).
  const label = !voice.available || !enabled
    ? t('voice.unavailable')
    : conv
      ? voice.muted
        ? t('voice.conversation.unmute')
        : voice.state === 'speaking'
          ? t('voice.conversation.interrupt')
          : t('voice.conversation.mute')
      : active
        ? t('voice.stopListening')
        : holdMode
          ? t('voice.tapToTalk')
          : t('voice.startListening');
  const level = active ? Math.min(1, Math.max(0, voice.level)) : 0;
  const MicIcon = conv && voice.muted ? MicOff : Mic;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={conv ? !voice.muted : active}
          data-testid="mic-button"
          data-voice={voice.state}
          data-muted={conv && voice.muted ? 'true' : undefined}
          disabled={!voice.available}
          onClick={() => void panel.micClick()}
          className={cn(
            'relative grid size-[36px] shrink-0 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40',
            conv && voice.muted
              ? 'bg-danger-soft text-danger ring-1 ring-danger/40'
              : active
                ? 'bg-brand text-brand-fg'
                : busy || conv
                  ? 'bg-brand-soft text-brand-text'
                  : 'text-dim hover:bg-surface-sunken hover:text-foreground',
          )}
        >
          {active && (
            <>
              <span aria-hidden className="absolute inset-0 rounded-full bg-brand/35 transition-transform duration-100" style={{ transform: `scale(${1 + level * 0.55})` }} />
              <span aria-hidden className="absolute inset-0 rounded-full bg-brand/40" style={{ animation: 'od-halo 1.4s ease-out infinite' }} />
            </>
          )}
          {busy ? <LoaderCircle aria-hidden className="relative size-4 animate-spin" /> : <MicIcon aria-hidden className="relative size-[18px]" />}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Conversation mode: spoken answers on / off (a setting). Off: the agent answers in text only and
 * the microphone stays open (nothing to echo), so the user keeps talking.
 */
function SpeakerButton() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const on = useSettings((s) => s.settings.voice.replyAloud !== false);
  const label = t(on ? 'voice.conversation.replyAloudOff' : 'voice.conversation.replyAloudOn');
  const Icon = on ? Volume2 : VolumeX;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={on}
          data-testid="speaker-button"
          data-reply-aloud={on ? 'on' : 'off'}
          onClick={() => panel.setReplyAloud(!on)}
          className={cn(
            'grid size-[36px] shrink-0 place-items-center rounded-full outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
            on ? 'text-dim hover:bg-surface-sunken hover:text-foreground' : 'bg-surface-sunken text-faint ring-1 ring-line-strong',
          )}
        >
          <Icon aria-hidden className="size-[18px]" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function waveMode(v: VoiceUiState): WaveMode {
  if (v.conversation && v.muted) return 'still';
  if (LISTENING.has(v.state)) return 'level';
  if (v.state === 'transcribing' || v.state === 'waiting-agent') return 'busy';
  if (v.state === 'speaking') return 'speaking';
  return 'still';
}

/** What the conversation mode is doing, in words ("J'écoute…", "Micro coupé"…). */
function conversationLabel(v: VoiceUiState, t: (k: string) => string): string {
  if (v.muted) return t(v.autoMuted ? 'voice.conversation.autoMuted' : 'voice.conversation.muted');
  switch (v.state) {
    case 'transcribing':
      return t('voice.state.transcribing');
    case 'waiting-agent':
      return t('voice.conversation.working');
    case 'speaking':
      return t('voice.conversation.speaking');
    case 'off':
      return t('voice.state.off');
    default:
      return t('voice.conversation.listening');
  }
}

/**
 * The second line of the conversation strip: a spoken command or a new instruction that just
 * acted, something just ignored (discreet, never an error), a soft take recognised, or — while a
 * task runs — what speaking does now ("talk any time" / "say stop or wait" with the commands-only option).
 */
function conversationHint(v: VoiceUiState, taskRunning: boolean, commandsOnly: boolean, t: (k: string) => string, fallback?: string): { text?: string; tone?: 'ignored' | 'command' } {
  if (!v.conversation || v.muted) return { ...(fallback ? { text: fallback } : {}) };
  if (v.command) return { text: t(`voice.isolation.command.${v.command.command}`), tone: 'command' };
  if (v.ignored) return { text: t(`voice.isolation.ignored.${v.ignored.reason}`), tone: 'ignored' };
  if (v.adapted) return { text: t('voice.isolation.adapted'), tone: 'command' };
  if (taskRunning && v.state !== 'speaking') return { text: t(commandsOnly ? 'voice.isolation.duringTaskCommands' : 'voice.isolation.duringTask') };
  return { ...(fallback ? { text: fallback } : {}) };
}

/** Live voice strip: waveform driven by the microphone level, transcribing / speaking states. */
function VoiceStrip({ voice, hint, testId, className }: { voice: VoiceUiState; hint?: string; testId?: string; className?: string }) {
  const { t } = useTranslation('panel');
  const status = usePanelState((s) => s.transcript.status);
  const commandsOnly = useSettings((s) => s.settings.voice.duringTask === 'commands');
  const label = voice.conversation ? conversationLabel(voice, t) : voice.state === 'off' || voice.state === 'idle' ? t('voice.idleHint') : t(`voice.state.${voice.state}`);
  const h = conversationHint(voice, isTaskStatus(status) && status !== 'awaiting-user', commandsOnly, t, hint);
  const listening = LISTENING.has(voice.state) && !voice.muted;
  return (
    <div
      className={cn('flex min-h-10 items-center gap-3 rounded-xl px-3 py-1.5', className)}
      data-testid={testId}
      data-voice={voice.state}
      data-conversation={voice.conversation ? (voice.muted ? 'muted' : 'on') : undefined}
      data-heard={listening && voice.voiced !== undefined ? (voice.voiced ? 'voice' : 'noise') : undefined}
      role={voice.conversation ? 'status' : undefined}
      aria-live={voice.conversation ? 'polite' : undefined}
    >
      <Waveform level={voice.level} mode={waveMode(voice)} bars={16} {...(voice.voiced !== undefined ? { voiced: voice.voiced } : {})} className="h-7 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className={cn('truncate text-sm font-medium', voice.state === 'transcribing' ? 'od-shimmer-text' : 'text-foreground')}>{label}</p>
        {/* the hint may take two lines (longer in most languages than in English): never cut */}
        {h.text && (
          <p className={cn('line-clamp-2 text-2xs leading-tight', h.tone === 'command' ? 'font-medium text-brand-text' : h.tone === 'ignored' ? 'italic text-faint' : 'text-faint')} data-testid={h.tone ? `voice-${h.tone}` : undefined}>
            {h.text}
          </p>
        )}
      </div>
      {voice.conversation && listening && voice.voiced !== undefined && (
        <span
          className={cn('shrink-0 rounded-full px-1.5 py-0.5 text-2xs font-medium ring-1', voice.voiced ? 'bg-brand-soft text-brand-text ring-brand/30' : 'text-faint ring-line')}
          title={t('voice.isolation.meterHint')}
        >
          {t(voice.voiced ? 'voice.isolation.voice' : 'voice.isolation.noise')}
        </span>
      )}
    </div>
  );
}

export function ModelChip({ className }: { className?: string }) {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  const model = useSettings((s) => s.settings.roles.orchestrator?.model);
  if (!model) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="model-chip"
          onClick={() => panel.openSettings('models')}
          aria-label={t('header.model', { model })}
          className={cn(
            'flex h-[26px] min-w-0 items-center gap-1.5 rounded-full bg-surface-sunken px-2 text-2xs font-medium text-dim ring-1 ring-line transition-colors hover:text-foreground hover:ring-brand/50',
            className,
          )}
        >
          <Sparkles aria-hidden className="size-3 shrink-0 text-brand-text" />
          <span className="truncate font-mono">{model}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{t('header.modelHint')}</TooltipContent>
    </Tooltip>
  );
}

export function Composer() {
  const { t } = useTranslation('panel');
  const panel = usePanel();
  // A task in flight (not a voice-only status such as listening): new text steers it.
  const running = usePanelState((s) => isTaskStatus(s.transcript.status));
  const items = usePanelState((s) => s.transcript.items);
  const focusNonce = usePanelState((s) => s.focusNonce);
  const prefill = usePanelState((s) => s.prefill);
  const inputMode = usePanelState((s) => s.inputMode);
  const voice = usePanelState((s) => s.voice);
  const hasVoice = usePanelState((s) => s.voice.available);
  const mode = usePanelState((s) => s.mode);
  const holdMode = useSettings((s) => s.settings.voice.trigger === 'push-to-talk');
  const replyAloud = useSettings((s) => s.settings.voice.replyAloud !== false);

  const [text, setText] = useState('');
  const [selRaw, setSel] = useState(0);
  const [menuOff, setMenuOff] = useState(false);
  const browsing = useRef<number | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  const skills = panel.runtime.skills.all();
  const suggestions = useMemo(() => (menuOff ? [] : suggestSkills(text, skills)), [text, skills, menuOff]);
  const hint = useMemo(() => (suggestions.length ? null : paramHint(text, skills)), [text, skills, suggestions.length]);
  const history = useMemo(() => userHistory(items), [items]);

  useEffect(() => {
    if (inputMode === 'text') ref.current?.focus();
  }, [focusNonce, inputMode]);
  // Keys typed in the panel outside a text field (a header button just clicked, the page right after
  // the panel was shown or while it boots) go to the composer instead of being lost.
  useEffect(() => {
    if (inputMode !== 'text') return;
    return registerTypeAheadSink((s) => {
      const el = ref.current;
      if (!el) return false;
      // Y / N answer a pending confirmation card (PanelView).
      if (/^[yn]$/i.test(s) && pendingInterruption(panel.store.getState().transcript.items)?.kind === 'confirmation') return false;
      // Keys buffered while the panel booted may end with Enter (`\n`): send what came before it.
      const [first = '', ...more] = s.split('\n');
      const before = el.value;
      if (more.length) {
        // what was typed after that Enter stays in the composer
        const v = (before + first).trim();
        if (v && panel.send(v)) {
          setText(more.join(' ').trim());
          return true;
        }
      }
      if (first) insertIntoField(el, first);
      return true;
    });
  }, [inputMode, panel]);
  // The keyboard really is here only when the window has it too: never show a focused composer that
  // would not receive the keys (another app has the keyboard focus).
  const windowFocused = useWindowFocused();
  // A skill hotkey fills the composer: adjust state while rendering (no effect needed).
  const [seenPrefill, setSeenPrefill] = useState(prefill?.nonce);
  if (prefill && prefill.nonce !== seenPrefill) {
    setSeenPrefill(prefill.nonce);
    setText(prefill.text);
    setSel(0);
    setMenuOff(false);
  }
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [text, inputMode]);
  const sel = Math.min(selRaw, Math.max(0, suggestions.length - 1));

  const submit = () => {
    const v = text.trim();
    if (!v) return;
    if (!panel.send(v)) return;
    setText('');
    browsing.current = null;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    if (suggestions.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setSel((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        // The whole command is already typed (`/explain` + Entrée): send it, do not ask for a second Entrée.
        if (e.key === 'Enter' && text.trim().toLowerCase() === suggestions[sel]!.command.toLowerCase()) {
          submit();
          return;
        }
        setText(applySuggestion(suggestions[sel]!));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOff(true);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
      return;
    }
    // While a recalled message is shown unchanged, every Up / Down moves in the history (like a shell),
    // wherever the caret is; otherwise Up recalls only from the very start of the text.
    const recalled = browsing.current !== null && el.value === history[browsing.current];
    if (e.key === 'ArrowUp' && (recalled || (el.selectionStart === 0 && el.selectionEnd === 0))) {
      const r = historyStep(history, browsing.current, 'up');
      if (r.text !== null) {
        e.preventDefault();
        browsing.current = r.index;
        setText(r.text);
      }
    } else if (e.key === 'ArrowDown' && browsing.current !== null && (recalled || el.selectionStart === el.value.length)) {
      const r = historyStep(history, browsing.current, 'down');
      if (r.text !== null) {
        e.preventDefault();
        browsing.current = r.index;
        setText(r.text);
      }
    }
  };

  const voiceMode = inputMode === 'voice' && hasVoice;
  const voiceLive = hasVoice && !voiceMode && (LISTENING.has(voice.state) || voice.state === 'transcribing' || voice.state === 'speaking');
  const placeholder = running ? t('composer.steer') : t(`composer.placeholder_${mode}`);

  return (
    // Geometry note: the e2e scenarios click the input at (width / 2, height - 62) and the mode
    // switcher near (180, height - 30): keep the footer 36 px tall and the bottom padding small.
    <div className="relative shrink-0 px-3 pb-2 pt-2">
      {suggestions.length > 0 && (
        <div className="od-enter absolute inset-x-3 bottom-full z-10 mb-1 overflow-hidden rounded-xl border border-line-strong bg-popover shadow-panel">
          <div className="flex items-center gap-1.5 border-b border-line px-3 py-1.5 text-2xs font-semibold uppercase tracking-wider text-faint">
            <Sparkles aria-hidden className="size-3 text-brand-text" />
            {t('slash.label')}
          </div>
          <ul role="listbox" aria-label={t('slash.label')} className="od-scroll max-h-56 overflow-auto p-1">
            {suggestions.map((s, i) => (
              <li
                key={s.skill.id}
                role="option"
                aria-selected={i === sel}
                onMouseDown={(e) => {
                  e.preventDefault();
                  setText(applySuggestion(s));
                  ref.current?.focus();
                }}
                onMouseEnter={() => setSel(i)}
                className={cn('flex cursor-default items-start gap-2.5 rounded-lg px-2.5 py-2', i === sel && 'bg-brand-soft')}
              >
                <span aria-hidden className={cn('mt-0.5 grid size-6 shrink-0 place-items-center rounded-md', i === sel ? 'bg-brand text-brand-fg' : 'bg-surface-sunken text-dim')}>
                  <Sparkles className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="font-mono text-sm font-semibold text-brand-text">{s.command}</span>
                    {s.params.length > 0 && <span className="truncate font-mono text-2xs text-faint">{s.params.map(formatParam).join(' ')}</span>}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-dim">{s.skill.description}</span>
                </span>
                {i === sel && <CornerDownLeft aria-hidden className="mt-1 size-3.5 shrink-0 text-faint" />}
              </li>
            ))}
          </ul>
          <div className="border-t border-line px-3 py-1.5 text-2xs text-faint">{t('slash.help')}</div>
        </div>
      )}
      {hint && (
        <div className="mb-1.5 flex flex-wrap items-center gap-x-2 px-1 text-2xs text-faint" data-testid="param-hint">
          <span className="font-mono font-semibold text-brand-text">{hint.command}</span>
          {hint.params.map((p) => (
            <span key={p.name} title={p.description} className="rounded bg-surface-sunken px-1 font-mono">
              {p.required ? `<${p.name}>` : `[${p.name}]`}
            </span>
          ))}
        </div>
      )}
      {voiceLive && (
        <VoiceStrip
          voice={voice}
          hint={LISTENING.has(voice.state) && holdMode ? t('voice.tapToStopHint') : undefined}
          className="od-enter mb-2 bg-brand-soft ring-1 ring-brand/30"
          testId="voice-strip"
        />
      )}

      <div
        className={cn(
          'flex items-end gap-1 rounded-2xl border bg-surface p-1.5 shadow-sm transition-[border-color,box-shadow] duration-200',
          'border-line-strong',
          windowFocused && 'focus-within:border-brand/70 focus-within:shadow-[0_0_0_3px_var(--brand-soft)]',
        )}
        data-keyboard={windowFocused ? 'window' : 'elsewhere'}
        onPointerDown={(e) => {
          // A click on the composer always gives it the keyboard, also when the window manager did not
          // focus the panel for that click (GNOME: panel shown "needing attention", or kept
          // non-focusable while the agent acts).
          if (e.button === 0 && !(e.target as HTMLElement).closest('button')) panel.claimKeyboard();
        }}
        onMouseDown={(e) => {
          // The whole box is the input: a click on its padding focuses the text field.
          if ((e.target as HTMLElement).closest('button, textarea')) return;
          e.preventDefault();
          ref.current?.focus();
        }}
      >
        {voiceMode ? (
          <VoiceStrip
            voice={voice}
            testId="voice-area"
            className="min-w-0 flex-1"
            hint={
              voice.conversation
                ? t(voice.muted ? 'voice.conversation.mutedHint' : voice.state === 'speaking' ? 'voice.conversation.speakingHint' : replyAloud ? 'voice.conversation.hint' : 'voice.conversation.textOnlyHint')
                : undefined
            }
          />
        ) : (
          <textarea
            ref={ref}
            dir="auto"
            rows={1}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setSel(0);
              setMenuOff(false);
              browsing.current = null;
            }}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            aria-label={t('composer.label')}
            aria-autocomplete="list"
            spellCheck={false}
            className="block max-h-[168px] min-h-10 min-w-0 flex-1 resize-none select-text bg-transparent px-2 py-2 text-base leading-snug outline-none placeholder:text-faint"
          />
        )}
        {voiceMode && voice.conversation && <SpeakerButton />}
        <MicButton />
        {!voiceMode && (
          <Button
            type="button"
            size="icon"
            className={cn('size-[36px] rounded-full transition-all duration-200', !text.trim() && 'bg-surface-sunken text-faint opacity-100')}
            aria-label={t('composer.send')}
            data-testid="send-button"
            disabled={!text.trim()}
            onClick={submit}
          >
            <ArrowUp className="size-[18px]" strokeWidth={2.5} />
          </Button>
        )}
      </div>

      <div className="mt-1.5 flex h-[36px] items-center gap-1.5">
        <ModeSwitcher />
        <AutonomyPill />
        <div className="flex-1" />
        <CaptureBadge />
        {hasVoice && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-[32px] shrink-0 rounded-full text-dim"
                aria-label={t(inputMode === 'voice' ? 'composer.switchToText' : 'composer.switchToVoice')}
                aria-pressed={inputMode === 'voice'}
                data-testid="voice-mode-button"
                onClick={() => panel.toggleInputMode()}
              >
                {inputMode === 'voice' ? <Keyboard /> : <AudioLines />}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">{t(inputMode === 'voice' ? 'composer.switchToText' : 'composer.switchToVoice')}</TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
}
