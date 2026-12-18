import { useState } from 'react';
import { cn } from '@/lib/utils';

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** Five bars following the microphone level (0..1). Decorative: the state is announced elsewhere. */
export function LevelMeter({ level, className }: { level: number; className?: string }) {
  const bars = [0.5, 0.8, 1, 0.8, 0.5];
  return (
    <span aria-hidden className={cn('flex h-4 items-center gap-0.5', className)}>
      {bars.map((w, i) => (
        <span
          key={i}
          className="w-0.5 rounded-full bg-brand transition-[height] duration-100"
          style={{ height: `${Math.round(18 + clamp(level) * w * 82)}%` }}
        />
      ))}
    </span>
  );
}

export type WaveMode = 'level' | 'busy' | 'speaking' | 'still';

/**
 * Scrolling waveform. `level` mode: each new microphone level pushes a bar in from the right, so the
 * user sees their own voice. `busy` (transcribing) and `speaking` modes animate on their own (CSS).
 */
export function Waveform({ level, mode, bars = 28, voiced, className }: { level: number; mode: WaveMode; bars?: number; voiced?: boolean; className?: string }) {
  const [history, setHistory] = useState<Array<{ v: number; voiced?: boolean }>>(() => Array.from({ length: bars }, () => ({ v: 0 })));
  // Every new level sample scrolls the wave by one bar (state adjusted while rendering, no effect).
  const [seen, setSeen] = useState(level);
  if (mode === 'level' && level !== seen) {
    setSeen(level);
    setHistory((h) => [...h.slice(1 - bars), { v: clamp(level), ...(voiced !== undefined ? { voiced } : {}) }]);
  }

  return (
    <span aria-hidden className={cn('flex h-8 items-center gap-[3px]', className)}>
      {history.map(({ v, voiced: isVoice }, i) => {
        if (mode === 'level') {
          const h = 10 + v * 90;
          // Voice isolation on: what it takes for the user's voice is in colour, noise is grey.
          return (
            <span
              key={i}
              data-voiced={isVoice === undefined ? undefined : isVoice ? 'voice' : 'noise'}
              className={cn('w-[3px] rounded-full transition-[height] duration-100 ease-out', isVoice === false ? 'bg-faint' : 'bg-brand')}
              style={{ height: `${h}%`, opacity: isVoice === false ? 0.55 : 0.45 + v * 0.55 }}
            />
          );
        }
        if (mode === 'still') return <span key={i} className="h-[10%] w-[3px] rounded-full bg-line-strong" />;
        const delay = mode === 'busy' ? (i * 70) % 1100 : ((i * 137) % 900);
        const peak = mode === 'busy' ? 35 + ((i * 29) % 30) : 40 + ((i * 53) % 60);
        return (
          <span
            key={i}
            className={cn('w-[3px] origin-center rounded-full', mode === 'busy' ? 'bg-brand/60' : 'bg-brand')}
            style={{ height: `${peak}%`, animation: `od-wave ${mode === 'busy' ? 1.1 : 0.9}s ease-in-out ${-delay}ms infinite` }}
          />
        );
      })}
    </span>
  );
}
