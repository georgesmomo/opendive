import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, Mic } from 'lucide-react';
import type { TranscriptItem } from '@/app/transcript';
import { AssistantAvatar, FrameNote, Timeline, TranscriptRow } from './cards';
import { usePanelState } from './context';
import { EmptyState } from './EmptyState';

type Frame = Extract<TranscriptItem, { kind: 'frame' }>;
type Row = { type: 'item'; item: TranscriptItem } | { type: 'frames'; key: string; item: Frame; count: number } | { type: 'steps'; key: string; rows: Row[] };

const STEP_KINDS: ReadonlySet<TranscriptItem['kind']> = new Set(['tool', 'frame', 'skill']);

/** Folds consecutive screenshots into one line and consecutive steps into one timeline. */
export function groupItems(items: readonly TranscriptItem[]): Row[] {
  const out: Row[] = [];
  for (const it of items) {
    let target = out;
    if (STEP_KINDS.has(it.kind)) {
      const last = out[out.length - 1];
      if (last?.type === 'steps') target = last.rows;
      else {
        const g: Row = { type: 'steps', key: `g-${it.id}`, rows: [] };
        out.push(g);
        target = g.rows;
      }
    }
    const prev = target[target.length - 1];
    if (it.kind === 'frame' && prev?.type === 'frames') {
      target[target.length - 1] = { type: 'frames', key: prev.key, item: it, count: prev.count + 1 };
      continue;
    }
    target.push(it.kind === 'frame' ? { type: 'frames', key: it.id, item: it, count: 1 } : { type: 'item', item: it });
  }
  return out;
}

function renderRow(r: Row): ReactNode {
  if (r.type === 'steps') return <Timeline key={r.key}>{r.rows.map(renderRow)}</Timeline>;
  if (r.type === 'frames') return <FrameNote key={r.key} item={r.item} count={r.count} />;
  return <TranscriptRow key={r.item.id} item={r.item} />;
}

/** The model is working on its next move: avatar with a spinning ring and shimmering text. */
function ThinkingRow({ detail }: { detail?: string }) {
  const { t } = useTranslation('panel');
  return (
    <div className="od-enter flex items-center gap-2.5" data-testid="thinking-row">
      <AssistantAvatar busy />
      <span className="od-shimmer-text min-w-0 truncate text-sm font-medium">{detail || t('transcript.thinking')}</span>
      <span aria-hidden className="flex gap-1">
        {[0, 1, 2].map((i) => (
          <span key={i} className="size-1 rounded-full bg-brand" style={{ animation: `od-dot-bounce 1.2s ease-in-out ${i * 0.15}s infinite` }} />
        ))}
      </span>
    </div>
  );
}

/** Scrolls to the bottom as items arrive, unless the user scrolled up to read. */
export function Transcript() {
  const { t } = useTranslation('panel');
  const items = usePanelState((s) => s.transcript.items);
  const partial = usePanelState((s) => s.transcript.partial);
  const status = usePanelState((s) => s.transcript.status);
  const detail = usePanelState((s) => s.transcript.statusDetail);
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);

  const last = items[items.length - 1];
  const thinking = status === 'thinking' && !(last?.kind === 'assistant' && last.streaming);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);

  const empty = items.length === 0 && !partial;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={ref}
        className="od-scroll min-h-0 flex-1 select-text overflow-y-auto px-4 pb-3 pt-2"
        role="log"
        aria-label={t('transcript.label')}
        aria-live="off"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
          if (away === stick.current) setAway(!stick.current);
        }}
      >
        <div className="flex min-h-full flex-col gap-3">
          {empty && <EmptyState />}
          {groupItems(items).map((r) => (
            <Fragment key={r.type === 'item' ? r.item.id : r.key}>{renderRow(r)}</Fragment>
          ))}
          {thinking && <ThinkingRow detail={detail} />}
          {partial && (
            <div className="od-enter flex justify-end ps-10" data-testid="partial-transcript">
              <div dir="auto" className="max-w-full rounded-2xl rounded-ee-md border border-dashed border-brand/60 bg-brand-soft px-3.5 py-2 text-base italic text-dim">
                <Mic aria-hidden className="me-1.5 inline size-3.5 -translate-y-px text-brand-text" />
                {partial}
                <span aria-hidden className="ms-0.5 inline-block h-4 w-[3px] translate-y-0.5 rounded-full bg-brand [animation:od-pulse-dot_0.9s_ease-in-out_infinite]" />
              </div>
            </div>
          )}
        </div>
      </div>
      {away && !empty && (
        <button
          type="button"
          onClick={() => {
            const el = ref.current;
            if (!el) return;
            stick.current = true;
            setAway(false);
            el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
          }}
          className="od-enter absolute bottom-2 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-line-strong bg-popover px-3 text-xs font-medium text-foreground shadow-panel hover:bg-surface-2"
        >
          <ArrowDown aria-hidden className="size-3.5" />
          {t('transcript.jumpToLatest')}
        </button>
      )}
    </div>
  );
}
