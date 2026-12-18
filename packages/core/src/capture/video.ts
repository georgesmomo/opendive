/**
 * Video mode (opt-in): frames at `video.fps` while a task runs. The agent loop picks the latest
 * frame at each step. Turns itself off after `autoOffIdleSec` without screen change.
 */
import type { Frame } from '../contracts/platform';

export interface VideoTimers {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface VideoStreamDeps {
  capture: () => Promise<Frame>;
  now: () => number;
  timers?: VideoTimers;
  /** Change ratio above which a frame counts as activity (default 0.01). */
  activityThreshold?: number;
  onFrame?: (frame: Frame) => void;
  onAutoOff?: (reason: 'idle' | 'error') => void;
}

const defaultTimers: VideoTimers = {
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
};

export class VideoStream {
  private handle: unknown = null;
  private inFlight = false;
  private last: Frame | undefined;
  private lastActivity = 0;
  private idleMs = 0;
  private frames = 0;

  constructor(private readonly deps: VideoStreamDeps) {}

  get running(): boolean { return this.handle !== null; }
  get frameCount(): number { return this.frames; }
  latest(): Frame | undefined { return this.last; }

  start(fps: number, autoOffIdleSec: number): void {
    this.stop();
    const period = Math.max(50, Math.round(1000 / Math.max(0.01, fps)));
    this.idleMs = Math.max(0, autoOffIdleSec) * 1000;
    this.lastActivity = this.deps.now();
    const timers = this.deps.timers ?? defaultTimers;
    this.handle = timers.setInterval(() => void this.tick(), period);
  }

  stop(): void {
    if (this.handle === null) return;
    (this.deps.timers ?? defaultTimers).clearInterval(this.handle);
    this.handle = null;
  }

  /** Something happened (user message, action): postpone auto-off. */
  markActivity(): void { this.lastActivity = this.deps.now(); }

  /** Exposed for tests; normally driven by the interval. */
  async tick(): Promise<void> {
    if (this.handle === null || this.inFlight) return;
    this.inFlight = true;
    try {
      const f = await this.deps.capture();
      this.frames++;
      this.last = f;
      if (f.changeRatio >= (this.deps.activityThreshold ?? 0.01)) this.lastActivity = this.deps.now();
      this.deps.onFrame?.(f);
      if (this.idleMs > 0 && this.deps.now() - this.lastActivity >= this.idleMs) {
        this.stop();
        this.deps.onAutoOff?.('idle');
      }
    } catch {
      this.stop();
      this.deps.onAutoOff?.('error');
    } finally {
      this.inFlight = false;
    }
  }
}
