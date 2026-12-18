/**
 * Webview diagnostics → the Rust log (`OPENDIVE_LOG`, log file): the webview console goes nowhere
 * in the desktop app, so without this a frontend exception is invisible.
 *
 *   installWebviewDiagnostics('panel');          // once per window, as early as possible
 *   diagLog('info', 'voice', 'state listening'); // explicit events (voice phases…)
 *
 * Forwards `window.onerror`, unhandled rejections and `console.error` / `console.warn`
 * (rate-limited, truncated, API keys and bearer tokens redacted). Never forwards audio or
 * transcript text: callers log lengths only.
 */
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { isTauri } from '@/app/window-kind';

type Level = 'error' | 'warn' | 'info' | 'debug';

const MAX_PER_MINUTE = 60;
let windowStart = 0;
let sent = 0;
let dropped = 0;
let installed = false;
let scopeName = 'webview';

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}/g, // OpenAI-style keys
  /\b(?:xai|gsk|pk|rk|key)-[A-Za-z0-9_-]{12,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:api[_-]?key|authorization|x-api-key|xi-api-key)["']?\s*[:=]\s*["']?[^\s"',}]{6,}/gi,
  /\bAIza[0-9A-Za-z_-]{20,}/g, // Google keys
];

/** Removes anything that looks like a credential. Exported for tests. */
export function redact(s: string): string {
  let out = s;
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[redacted]');
  return out;
}

function fmt(x: unknown): string {
  if (x instanceof Error) return `${x.name}: ${x.message}${x.stack ? `\n${x.stack.split('\n').slice(1, 6).join('\n')}` : ''}`;
  if (typeof x === 'string') return x;
  try {
    const j = JSON.stringify(x);
    return j && j.length > 500 ? `${j.slice(0, 500)}…` : (j ?? String(x));
  } catch {
    return String(x);
  }
}

/** Sends one line to the Rust log. Never throws; no-op outside the desktop app. */
export function diagLog(level: Level, scope: string, ...parts: unknown[]): void {
  if (!isTauri()) return;
  const t = Date.now();
  if (t - windowStart > 60_000) {
    if (dropped) void send('warn', 'diagnostics', `${dropped} log lines dropped (rate limit)`);
    windowStart = t;
    sent = 0;
    dropped = 0;
  }
  if (sent >= MAX_PER_MINUTE) {
    dropped++;
    return;
  }
  sent++;
  void send(level, scope, redact(parts.map(fmt).join(' ')));
}

function send(level: Level, scope: string, message: string): Promise<void> {
  return tauriInvoke('log_from_webview', { level, scope: `${scopeName}/${scope}`, message }).then(
    () => undefined,
    () => undefined,
  );
}

/** Installs the global handlers once. `name` prefixes every line (panel / settings / overlay). */
export function installWebviewDiagnostics(name: string): void {
  if (installed || !isTauri() || typeof window === 'undefined') return;
  installed = true;
  scopeName = name;
  window.addEventListener('error', (e) => {
    diagLog('error', 'window', e.error ?? e.message, e.filename ? `at ${e.filename}:${e.lineno}:${e.colno}` : '');
  });
  window.addEventListener('unhandledrejection', (e) => {
    diagLog('error', 'promise', 'unhandled rejection:', e.reason);
  });
  for (const level of ['error', 'warn'] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      orig(...args);
      diagLog(level, 'console', ...args);
    };
  }
  diagLog('info', 'diagnostics', 'webview diagnostics installed');
}
