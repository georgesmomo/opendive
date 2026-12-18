/**
 * Capture policy: when does the agent need a new frame? Pure functions, unit-tested.
 *
 * - `adaptive`: initial frame, after every action (once the screen settled), on request, when the
 *   screen changed (`probeChange` ≥ threshold) — never more often than `minIntervalMs`, and at
 *   least every `maxIntervalMs` while a task runs (0 = never force).
 * - `fixed`: initial, after actions, on request, and every `fixedIntervalMs`.
 * - `on-demand`: initial frame and explicit requests (`screenshot` tool) only.
 * Identical frames are never re-sent (see `frameFingerprint` / `isDuplicateFrame`).
 */
import type { CaptureSettings, ReasoningEffort } from '../contracts/settings';
import type { CursorSpeed, Frame } from '../contracts/platform';

export type FrameReason = 'changed' | 'after-action' | 'requested' | 'interval' | 'initial';

export interface CaptureDecisionInput {
  settings: Pick<CaptureSettings, 'strategy' | 'minIntervalMs' | 'maxIntervalMs' | 'fixedIntervalMs' | 'changeThreshold'>;
  now: number;
  /** When the last frame was captured in this task (undefined = none yet). */
  lastCaptureAt?: number;
  /** An input action ran since the last capture. */
  afterAction?: boolean;
  /** The model asked for a screenshot. */
  requested?: boolean;
  /** Result of `probeChange` when the caller probed (adaptive only needs it). */
  changeRatio?: number;
}

export interface CaptureDecision {
  capture: boolean;
  reason?: FrameReason;
  /** Wait this long before capturing (min-interval spacing). */
  waitMs?: number;
}

/** Whether the caller should spend a `probeChange` call before deciding (adaptive only). */
export function needsProbe(input: Omit<CaptureDecisionInput, 'changeRatio'>): boolean {
  if (input.settings.strategy !== 'adaptive') return false;
  if (input.lastCaptureAt === undefined || input.requested || input.afterAction) return false;
  return true;
}

export function decideCapture(input: CaptureDecisionInput): CaptureDecision {
  const { settings: s, now, lastCaptureAt } = input;
  if (lastCaptureAt === undefined) return { capture: true, reason: 'initial' };
  const elapsed = Math.max(0, now - lastCaptureAt);
  const spacing = (reason: FrameReason): CaptureDecision => {
    const wait = Math.max(0, s.minIntervalMs - elapsed);
    return wait > 0 ? { capture: true, reason, waitMs: wait } : { capture: true, reason };
  };
  if (input.requested) return { capture: true, reason: 'requested' };
  switch (s.strategy) {
    case 'on-demand':
      return { capture: false };
    case 'fixed':
      if (input.afterAction) return { capture: true, reason: 'after-action' };
      if (elapsed >= s.fixedIntervalMs) return { capture: true, reason: 'interval' };
      return { capture: false };
    case 'adaptive':
    default:
      if (input.afterAction) return spacing('after-action');
      if (input.changeRatio !== undefined && input.changeRatio >= s.changeThreshold && elapsed >= s.minIntervalMs) {
        return { capture: true, reason: 'changed' };
      }
      if (s.maxIntervalMs > 0 && elapsed >= s.maxIntervalMs) return { capture: true, reason: 'interval' };
      return { capture: false };
  }
}

// ───────────────────────────── Duplicate frames ─────────────────────────────

/** Cheap FNV-1a fingerprint of the encoded image (+ size) used to avoid re-sending identical frames. */
export function frameFingerprint(frame: Pick<Frame, 'dataBase64' | 'width' | 'height'>): string {
  let h = 0x811c9dc5;
  const s = frame.dataBase64;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${frame.width}x${frame.height}:${s.length}:${h.toString(16)}`;
}

export function isDuplicateFrame(previousFingerprint: string | undefined, frame: Pick<Frame, 'dataBase64' | 'width' | 'height'>): boolean {
  return previousFingerprint !== undefined && previousFingerprint === frameFingerprint(frame);
}

// ───────────────────────────── Settle detection ─────────────────────────────

export interface SettleOptions {
  /** Cheap change probe (Platform.screen.probeChange bound to the capture target). */
  probe: () => Promise<number>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Poll period. */
  intervalMs: number;
  /** Give up and capture anyway after this long. */
  timeoutMs: number;
  /** Two consecutive probes closer than this count as "stable" (the probe diffs against the last
   *  captured frame, so after an action it stays high but stops moving once the UI settled). */
  epsilon?: number;
  /** Consecutive stable pairs needed. */
  stableCount?: number;
}

export interface SettleResult { settled: boolean; waitedMs: number; probes: number; lastRatio: number }

export async function waitForSettle(o: SettleOptions): Promise<SettleResult> {
  const start = o.now();
  const eps = o.epsilon ?? 0.002;
  const need = Math.max(1, o.stableCount ?? 1);
  let prev = await o.probe();
  let probes = 1;
  let stable = 0;
  while (o.now() - start < o.timeoutMs) {
    await o.sleep(o.intervalMs);
    const cur = await o.probe();
    probes++;
    if (Math.abs(cur - prev) <= eps) {
      stable++;
      if (stable >= need) return { settled: true, waitedMs: o.now() - start, probes, lastRatio: cur };
    } else {
      stable = 0;
    }
    prev = cur;
  }
  return { settled: false, waitedMs: o.now() - start, probes, lastRatio: prev };
}

const CURSOR_FACTOR: Record<CursorSpeed, number> = { deliberate: 1.5, balanced: 1, fast: 0.75, instant: 0.6 };

/** Settle timeout scaled by cursor speed (slow animations take longer) and model speed. */
export function settleTimeoutMs(base: number, cursor: CursorSpeed, model: 'default' | 'fast'): number {
  return Math.round(base * CURSOR_FACTOR[cursor] * (model === 'fast' ? 0.7 : 1));
}

/** Duration of the ghost-cursor animation for a cursor speed. */
export function cursorAnimationMs(cursor: CursorSpeed): number {
  return { deliberate: 600, balanced: 300, fast: 120, instant: 0 }[cursor];
}

/** Lower a reasoning effort (fast model speed). */
export function lowerEffort(e: ReasoningEffort | undefined): ReasoningEffort {
  if (e === 'none') return 'none';
  return 'low';
}

// ───────────────────────────── Video mode & cost ─────────────────────────────

export interface ImageCostInput {
  /** Video mode: frames per second. */
  fps?: number;
  /** Capture mode: average captures per minute. */
  capturesPerMinute?: number;
  width: number;
  height: number;
  /** USD per 1M input tokens of the model that receives the images. */
  pricing: { input?: number };
  /** Override the per-image token estimate (provider-specific formulas differ). */
  tokensPerImage?: number;
}

export interface ImageCostEstimate {
  imagesPerHour: number;
  tokensPerImage: number;
  tokensPerHour: number;
  /** undefined when the model pricing is unknown. */
  usdPerHour?: number;
}

/** Rough per-image token count: ~ width×height/750, the common vision-token rule of thumb. */
export function estimateImageTokens(width: number, height: number): number {
  return Math.max(1, Math.ceil((Math.max(0, width) * Math.max(0, height)) / 750));
}

/** Estimate the hourly cost of sending images at a given rate (UI cost warning for video mode). */
export function estimateImageCostPerHour(i: ImageCostInput): ImageCostEstimate {
  const imagesPerHour = i.fps !== undefined ? i.fps * 3600 : (i.capturesPerMinute ?? 0) * 60;
  const tokensPerImage = i.tokensPerImage ?? estimateImageTokens(i.width, i.height);
  const tokensPerHour = imagesPerHour * tokensPerImage;
  const out: ImageCostEstimate = { imagesPerHour, tokensPerImage, tokensPerHour };
  if (i.pricing.input !== undefined) out.usdPerHour = (tokensPerHour / 1_000_000) * i.pricing.input;
  return out;
}

export interface VideoModeCheck { allowed: boolean; reason?: string }

/** Video mode is refused until the user acknowledged the cost warning. */
export function checkVideoMode(s: Pick<CaptureSettings, 'mode' | 'video'>): VideoModeCheck {
  if (s.mode !== 'video') return { allowed: false, reason: 'Capture mode is not video.' };
  if (!s.video.costWarningAcknowledged) {
    return { allowed: false, reason: 'Video mode needs the cost warning to be acknowledged in settings; using adaptive screenshots instead.' };
  }
  if (!(s.video.fps > 0)) return { allowed: false, reason: 'Video fps must be greater than 0.' };
  return { allowed: true };
}
