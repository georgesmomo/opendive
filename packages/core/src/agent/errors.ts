/**
 * Error helpers for the agent loop.
 */
import { APICallError, RetryError } from 'ai';
import { classifyError, LlmError, type ClassifyContext } from '../llm/errors';

export class AbortedError extends Error {
  constructor(message = 'Aborted') {
    super(message);
    this.name = 'AbortError';
  }
}

export class ConfigError extends Error {
  /** Translation key for the UI (see the `error` agent event). */
  readonly code?: string;
  readonly params?: Record<string, string>;
  constructor(message: string, code?: string, params?: Record<string, string>) {
    super(message);
    this.name = 'ConfigError';
    if (code) this.code = code;
    if (params) this.params = params;
  }
}

/** Result of `classifyModelError`: a user-presentable message plus a translation code when known. */
export interface ClassifiedModelError {
  message: string;
  recoverable: boolean;
  code?: string;
  params?: Record<string, string>;
}

function fromLlmError(e: LlmError, model?: string): ClassifiedModelError {
  const params: Record<string, string> = {};
  if (e.providerLabel ?? e.providerId) params.provider = (e.providerLabel ?? e.providerId) as string;
  if (model) params.model = model;
  if (e.detail) params.detail = e.detail;
  if (e.status !== undefined) params.status = String(e.status);
  if (e.retryAfterSec !== undefined) params.retryAfter = String(Math.ceil(e.retryAfterSec));
  return { message: e.message, recoverable: e.retryable, code: `llm.${e.code}`, params };
}

export function isAbortError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const name = (e as { name?: string }).name;
  return name === 'AbortError' || name === 'ResponseAborted' || (e instanceof DOMException && e.name === 'AbortError');
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new AbortedError();
}

/** Race a promise against an abort signal (the underlying work is not cancelled, only abandoned). */
export function abortable<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new AbortedError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new AbortedError());
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  if (typeof e === 'string') return e;
  try { return JSON.stringify(e); } catch { return String(e); }
}

/** Human message + whether retrying later can help. */
export function classifyModelError(e: unknown, ctx?: ClassifyContext): ClassifiedModelError {
  if (RetryError.isInstance(e)) return classifyModelError(e.lastError, ctx);
  if (e instanceof ConfigError) {
    const r: ClassifiedModelError = { message: e.message, recoverable: false };
    if (e.code) r.code = e.code;
    if (e.params) r.params = e.params;
    return r;
  }
  // The router already worded these for the user (unknown / disabled provider, missing key…): show as is.
  if (LlmError.is(e)) return fromLlmError(e, ctx?.model);
  // With the provider known, the LLM layer gives precise, actionable messages (bad key, unknown model, quota…).
  if (ctx && (APICallError.isInstance(e) || (e instanceof Error && /fetch|network|error sending request|connection refused|dns error/i.test(e.message)) || (typeof e === 'string' && /error sending request|connection refused|dns error/i.test(e)))) {
    return fromLlmError(classifyError(e, ctx), ctx.model);
  }
  if (APICallError.isInstance(e)) {
    const status = e.statusCode;
    const detail = e.message.slice(0, 300);
    if (status === 401 || status === 403) return { message: `The model provider rejected the credentials (HTTP ${status}): ${detail}`, recoverable: false };
    if (status === 404) return { message: `Model or endpoint not found (HTTP 404): ${detail}`, recoverable: false };
    if (status === 400) return { message: `The provider rejected the request (HTTP 400): ${detail}`, recoverable: true };
    if (status === 429) return { message: `Rate limited by the provider (HTTP 429): ${detail}`, recoverable: true };
    if (status !== undefined && status >= 500) return { message: `The provider had an error (HTTP ${status}): ${detail}`, recoverable: true };
    return { message: `Model call failed: ${detail}`, recoverable: e.isRetryable };
  }
  return { message: `Model call failed: ${errorMessage(e).slice(0, 300)}`, recoverable: true };
}
