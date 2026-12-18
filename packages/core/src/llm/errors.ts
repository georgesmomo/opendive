/**
 * Classified, user-presentable LLM errors.
 *
 * Everything that can go wrong when talking to a provider (HTTP status, network failure, timeout,
 * bad configuration) is mapped to an `LlmError` whose `message` can be shown to the user as-is and
 * whose `code` lets the agent decide what to do (retry, fall back, ask the user to fix settings).
 */
import { APICallError, RetryError } from 'ai';

export type LlmErrorCode =
  /** 401/403: the key was rejected. */
  | 'invalid-key'
  /** No key configured/stored although the provider needs one. */
  | 'missing-key'
  /** 404 on the API route: the base URL is probably wrong. */
  | 'bad-base-url'
  /** DNS failure, connection refused, TLS error, no network. */
  | 'unreachable'
  | 'timeout'
  /** 429 (too many requests). */
  | 'rate-limit'
  /** Out of credit / quota exhausted / billing problem. */
  | 'quota'
  | 'model-not-found'
  /** 400/422: the request itself was refused (context too long, unsupported parameter…). */
  | 'bad-request'
  | 'content-filter'
  /** 5xx or overloaded. */
  | 'server-error'
  /** The provider kind cannot be used as a chat model (voice engines, local engines). */
  | 'not-a-chat-provider'
  /** The provider kind is known but not implemented yet (bedrock, vertex). */
  | 'unsupported-provider'
  | 'unknown-provider'
  | 'provider-disabled'
  | 'invalid-config'
  | 'aborted'
  | 'unknown';

export interface LlmErrorInit {
  code: LlmErrorCode;
  message: string;
  providerId?: string;
  providerLabel?: string;
  status?: number;
  cause?: unknown;
  /** Raw (truncated) provider message, for logs and the "details" disclosure in the UI. */
  detail?: string;
  /** Seconds suggested by a `Retry-After` header. */
  retryAfterSec?: number;
}

const TRANSIENT: ReadonlySet<LlmErrorCode> = new Set(['rate-limit', 'server-error', 'timeout', 'unreachable']);

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly providerId?: string;
  readonly providerLabel?: string;
  readonly status?: number;
  readonly detail?: string;
  readonly retryAfterSec?: number;

  constructor(init: LlmErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'LlmError';
    this.code = init.code;
    this.providerId = init.providerId;
    this.providerLabel = init.providerLabel;
    this.status = init.status;
    this.detail = init.detail;
    this.retryAfterSec = init.retryAfterSec;
  }

  /** Transient: the same call may succeed later or on a retry. */
  get retryable(): boolean {
    return TRANSIENT.has(this.code);
  }

  static is(e: unknown): e is LlmError {
    return e instanceof LlmError;
  }
}

export interface ClassifyContext {
  providerId?: string;
  /** Human name used in messages ("OpenAI", "my-vllm"). */
  providerLabel?: string;
  model?: string;
  baseUrl?: string;
}

const MAX_DETAIL = 400;

function truncate(s: string): string {
  return s.length > MAX_DETAIL ? `${s.slice(0, MAX_DETAIL)}…` : s;
}

/** Pulls the human message out of the common provider error payload shapes. */
export function extractProviderMessage(body: string | undefined, data?: unknown): string | undefined {
  const fromObj = (o: unknown): string | undefined => {
    if (!o || typeof o !== 'object') return undefined;
    const r = o as Record<string, unknown>;
    const err = r.error;
    if (typeof err === 'string') return err;
    if (err && typeof err === 'object') {
      const m = (err as Record<string, unknown>).message;
      if (typeof m === 'string') return m;
    }
    if (typeof r.message === 'string') return r.message;
    if (typeof r.detail === 'string') return r.detail;
    return undefined;
  };
  const d = fromObj(data);
  if (d) return truncate(d);
  if (body) {
    try {
      const m = fromObj(JSON.parse(body));
      // JSON without a recognisable message: say nothing rather than leak the raw blob.
      return m ? truncate(m) : undefined;
    } catch {
      // not JSON
    }
    const trimmed = body.trim();
    if (trimmed && !trimmed.startsWith('<')) return truncate(trimmed);
  }
  return undefined;
}

const QUOTA_RE = /insufficient[_ ]quota|exceeded your current quota|credit balance|out of credits?|billing|payment required|quota (?:exceeded|exhausted)|resource_exhausted|insufficient[_ ]funds/i;
const MODEL_RE = /model[^."]{0,60}(?:not found|does not exist|not exist|unavailable|is not supported|not available)|(?:unknown|invalid|no such) model|model_not_found|\bmodel:\s*\S+/i;
const FILTER_RE = /content[_ ]filter|content management policy|safety|blocked/i;
const AUTH_RE = /api key|apikey|unauthor|authentication|invalid[_ ]x-api-key|permission|forbidden/i;

function retryAfter(headers: Record<string, string> | undefined): number | undefined {
  if (!headers) return undefined;
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'retry-after');
  if (!key) return undefined;
  const n = Number(headers[key]);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Walks `cause` chains looking for a Node/undici style network error code. */
function networkCode(e: unknown): string | undefined {
  let cur: unknown = e;
  for (let i = 0; i < 6 && cur && typeof cur === 'object'; i++) {
    const r = cur as { code?: unknown; cause?: unknown; message?: unknown };
    if (typeof r.code === 'string' && /^(E[A-Z]+|UND_ERR_[A-Z_]+|ERR_[A-Z_]+)$/.test(r.code)) return r.code;
    cur = r.cause;
  }
  return undefined;
}

function isAbortLike(e: unknown): boolean {
  return !!e && typeof e === 'object' && ((e as { name?: unknown }).name === 'AbortError');
}

function isTimeoutLike(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const n = (e as { name?: unknown }).name;
  if (n === 'TimeoutError') return true;
  const code = networkCode(e);
  return code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT' || code === 'UND_ERR_BODY_TIMEOUT';
}

/** Connection-level failures as worded by the Tauri HTTP plugin (Rust reqwest/hyper), which rejects
 *  with a plain string or Error such as "error sending request for url (…)". */
const TAURI_NETWORK = /error sending request|connection refused|tcp connect error|dns error|failed to lookup address|connection reset|network is unreachable|certificate/i;

function isFetchFailure(e: unknown): boolean {
  if (e instanceof TypeError && /fetch|network|load failed|failed to/i.test(e.message)) return true;
  if (typeof e === 'string' && TAURI_NETWORK.test(e)) return true;
  if (e instanceof Error && !(e as { statusCode?: unknown }).statusCode && TAURI_NETWORK.test(e.message)) return true;
  return networkCode(e) !== undefined;
}

function who(ctx: ClassifyContext): string {
  return ctx.providerLabel ?? ctx.providerId ?? 'The provider';
}

/**
 * Turns anything thrown by the AI SDK, `fetch` or our own code into an `LlmError`.
 * Already-classified errors are returned unchanged (provider info is filled in when missing).
 */
export function classifyError(e: unknown, ctx: ClassifyContext = {}): LlmError {
  if (e instanceof LlmError) return e;
  if (RetryError.isInstance(e)) {
    const last = (e as { lastError?: unknown }).lastError;
    if (last !== undefined) return classifyError(last, ctx);
  }

  const base = { providerId: ctx.providerId, providerLabel: ctx.providerLabel, cause: e };
  const name = who(ctx);
  const modelPart = ctx.model ? ` "${ctx.model}"` : '';

  if (isAbortLike(e)) {
    return new LlmError({ ...base, code: 'aborted', message: 'The request was cancelled.' });
  }
  if (isTimeoutLike(e)) {
    return new LlmError({ ...base, code: 'timeout', message: `${name} did not answer in time. Check your connection or try again.` });
  }

  if (APICallError.isInstance(e)) {
    const status = e.statusCode;
    const provMsg = extractProviderMessage(e.responseBody, e.data) ?? (e.message ? truncate(e.message) : undefined);
    const common = { ...base, status, detail: provMsg, retryAfterSec: retryAfter(e.responseHeaders) };
    const suffix = provMsg ? ` (${provMsg})` : '';
    const text = `${provMsg ?? ''} ${e.responseBody ?? ''}`;

    if (status === 401 || status === 403) {
      if (status === 403 && QUOTA_RE.test(text)) {
        return new LlmError({ ...common, code: 'quota', message: `${name} refused the request: quota or billing problem${suffix}.` });
      }
      return new LlmError({
        ...common,
        code: 'invalid-key',
        message: `${name} rejected the API key (HTTP ${status}). Check that the key is correct, active, and allowed to use this API${provMsg ? `; provider says: ${provMsg.replace(/[.\s]+$/, '')}` : ''}.`,
      });
    }
    if (status === 402 || (status === 429 && QUOTA_RE.test(text))) {
      return new LlmError({ ...common, code: 'quota', message: `${name} reports that the account is out of credit or over its quota${suffix}.` });
    }
    if (status === 429) {
      const wait = common.retryAfterSec ? ` Retry in about ${Math.ceil(common.retryAfterSec)} s.` : '';
      return new LlmError({ ...common, code: 'rate-limit', message: `${name} is rate limiting requests (HTTP 429).${wait}` });
    }
    if (status === 404) {
      if (MODEL_RE.test(text)) {
        return new LlmError({ ...common, code: 'model-not-found', message: `${name} does not know the model${modelPart}${suffix}. Pick another model or refresh the model list.` });
      }
      const where = ctx.baseUrl ? ` (${ctx.baseUrl})` : '';
      return new LlmError({
        ...common,
        code: 'bad-base-url',
        message: `${name} answered 404 Not Found${where}. The base URL is probably wrong (many providers need a trailing "/v1").`,
      });
    }
    if (status !== undefined && status >= 500) {
      return new LlmError({ ...common, code: 'server-error', message: `${name} had a server error (HTTP ${status})${suffix}. Try again in a moment.` });
    }
    if (status === 400 || status === 422 || status === 413) {
      if (MODEL_RE.test(text)) {
        return new LlmError({ ...common, code: 'model-not-found', message: `${name} does not accept the model${modelPart}${suffix}.` });
      }
      if (FILTER_RE.test(text) && /content/i.test(text)) {
        return new LlmError({ ...common, code: 'content-filter', message: `${name} blocked the request with its content filter${suffix}.` });
      }
      if (AUTH_RE.test(text) && /api[_ -]?key/i.test(text)) {
        return new LlmError({ ...common, code: 'invalid-key', message: `${name} rejected the API key${suffix}.` });
      }
      return new LlmError({ ...common, code: 'bad-request', message: `${name} refused the request${suffix || ` (HTTP ${status})`}.` });
    }
    if (status === undefined) {
      // APICallError without a status: the connection itself failed.
      return new LlmError({ ...common, code: 'unreachable', message: unreachableMessage(name, ctx) });
    }
    return new LlmError({ ...common, code: 'unknown', message: `${name} returned HTTP ${status}${suffix}.` });
  }

  if (isFetchFailure(e)) {
    const code = networkCode(e);
    return new LlmError({ ...base, code: 'unreachable', message: unreachableMessage(name, ctx, code) });
  }

  const msg = e instanceof Error ? e.message : String(e);
  if (/api key is missing|apikey.*(missing|not set)|load.*api key/i.test(msg)) {
    return new LlmError({ ...base, code: 'missing-key', message: `${name} needs an API key. Add one in Settings → Providers.` });
  }
  return new LlmError({ ...base, code: 'unknown', message: `${name}: ${truncate(msg || 'unknown error')}`, detail: truncate(msg) });
}

function unreachableMessage(name: string, ctx: ClassifyContext, code?: string): string {
  const where = ctx.baseUrl ? ` at ${ctx.baseUrl}` : '';
  switch (code) {
    case 'ECONNREFUSED':
      return `Cannot connect to ${name}${where}: connection refused. Is the server running and is the port right?`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Cannot find ${name}${where}: the host name does not resolve. Check the base URL and your internet connection.`;
    default:
      return `Cannot reach ${name}${where}. Check the base URL, your internet connection, or a firewall/proxy.`;
  }
}

/**
 * Default policy of `withFallback`: another binding is worth trying unless the user cancelled or the
 * request itself is at fault (a different provider would reject it for the same reason).
 */
export function shouldFallback(e: unknown): boolean {
  const err = e instanceof LlmError ? e : classifyError(e);
  return err.code !== 'aborted' && err.code !== 'bad-request' && err.code !== 'content-filter';
}
