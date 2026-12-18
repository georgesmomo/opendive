/** Voice error classification: every failure reaches the UI as `{ type: 'error', code, message }`. */
import type { VoiceErrorCode } from '../contracts/voice';

/** An error that already knows its voice error code. */
export class VoiceError extends Error {
  readonly code: VoiceErrorCode;
  constructor(code: VoiceErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'VoiceError';
    this.code = code;
  }
}

export const errMessage = (e: unknown): string => (e instanceof Error ? e.message : typeof e === 'string' ? e : String(e));

/** Code of an error raised while opening / running the microphone. */
export function captureErrorCode(e: unknown): VoiceErrorCode {
  if (e instanceof VoiceError) return e.code;
  const m = errMessage(e).toLowerCase();
  if (/permission|denied|not ?allowed|access/.test(m)) return 'permission';
  if (/no default microphone|no (input|capture) device|not found|no such device|no microphone/.test(m)) return 'no-device';
  return 'device';
}

/** `e`'s own code when it has one, else `fallback`. */
export function voiceErrorCode(e: unknown, fallback: VoiceErrorCode): VoiceErrorCode {
  return e instanceof VoiceError ? e.code : fallback;
}

/** Rejects with a `VoiceError(code)` when `p` takes longer than `ms` (and aborts `ctrl`). */
export function withTimeout<T>(p: Promise<T>, ms: number, code: VoiceErrorCode, message: string, ctrl?: AbortController): Promise<T> {
  if (!(ms > 0)) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl?.abort();
      reject(new VoiceError(code, message));
    }, ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}
