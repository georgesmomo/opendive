/**
 * CORS-free `fetch` through `@tauri-apps/plugin-http` (Rust reqwest). Response bodies are
 * `ReadableStream`s fed chunk by chunk over IPC, so SSE / streamed LLM responses arrive
 * incrementally (verified by the self-test against a local SSE server).
 * Scope: `https://*` + localhost (capabilities/default.json).
 *
 * Test sandboxes only: the native side may report a URL prefix rewrite (`OsInfo.testUrlRewrite`,
 * set from `OPENDIVE_TEST_URL_REWRITE` when `OPENDIVE_SANDBOX=1`), so a real-provider e2e run keeps the
 * provider's real base URL in the profile while a local relay adds the real key.
 */
import { invoke } from '@tauri-apps/api/core';
import { fetch as httpFetch } from '@tauri-apps/plugin-http';

let rewrite: Promise<[string, string] | null> | null = null;
const getRewrite = () =>
  (rewrite ??= invoke<{ testUrlRewrite?: [string, string] }>('system_os')
    .then((o) => o.testUrlRewrite ?? null)
    .catch(() => null));

/** Applies a [from, to] prefix rewrite to a URL string (exported for tests). */
export function rewriteUrl(url: string, rule: [string, string] | null): string {
  if (!rule || !url.startsWith(rule[0])) return url;
  return rule[1] + url.slice(rule[0].length);
}

export const tauriFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const rule = await getRewrite();
  if (rule) {
    if (typeof input === 'string') input = rewriteUrl(input, rule);
    else if (input instanceof URL) input = rewriteUrl(input.href, rule);
    else if (input instanceof Request && input.url.startsWith(rule[0])) input = new Request(rewriteUrl(input.url, rule), input);
  }
  return httpFetch(input, init);
}) as typeof fetch;
