import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { EXIT, OpenDiveError } from './errors.js';

const NETWORK_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH',
  'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET',
]);

/**
 * @param {string} url
 * @returns {string}
 */
function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * Turns a failed `fetch` into a readable error.
 * @param {unknown} err
 * @param {string} url
 * @returns {OpenDiveError}
 */
function networkError(err, url) {
  if (err instanceof OpenDiveError) return err;
  const cause = /** @type {{ code?: string, cause?: { code?: string } } | undefined} */ (
    /** @type {{ cause?: unknown }} */ (err)?.cause
  );
  const code = cause?.code ?? cause?.cause?.code;
  const name = /** @type {{ name?: string }} */ (err)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return new OpenDiveError(`Timed out while contacting ${hostOf(url)}.`, {
      exitCode: EXIT.NETWORK,
      hint: 'Check your connection and try again.',
      cause: err,
    });
  }
  if (code && NETWORK_CODES.has(code)) {
    return new OpenDiveError(`Cannot reach ${hostOf(url)} (${code}). Are you offline?`, {
      exitCode: EXIT.NETWORK,
      hint:
        'Check your internet connection or proxy. You can also download OpenDive from the ' +
        'GitHub Releases page and install it by hand.',
      cause: err,
    });
  }
  return new OpenDiveError(`Download failed for ${url}: ${/** @type {Error} */ (err).message}`, {
    exitCode: EXIT.NETWORK,
    cause: err,
  });
}

/**
 * @param {Response} res
 * @param {string} url
 * @returns {OpenDiveError}
 */
function httpError(res, url) {
  const remaining = res.headers.get('x-ratelimit-remaining');
  if ((res.status === 403 || res.status === 429) && (remaining === '0' || res.status === 429)) {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const when = reset ? ` Limit resets at ${new Date(reset * 1000).toLocaleTimeString()}.` : '';
    return new OpenDiveError(`GitHub rate limit reached while fetching ${hostOf(url)}.${when}`, {
      exitCode: EXIT.NETWORK,
      hint: 'Wait a few minutes, or set GITHUB_TOKEN to raise the limit, then run the command again.',
    });
  }
  if (res.status === 404) {
    return new OpenDiveError(`Not found: ${url}`, {
      exitCode: EXIT.NETWORK,
      hint:
        'That release or file does not exist (yet). A release can be a draft until the ' +
        'maintainers publish it. Try OPENDIVE_VERSION=<version>, or see the Releases page.',
    });
  }
  return new OpenDiveError(`GitHub answered HTTP ${res.status} for ${url}.`, {
    exitCode: EXIT.NETWORK,
  });
}

/**
 * @param {string} url
 * @param {{ headers?: Record<string, string>, timeoutMs?: number }} [opts]
 * @returns {Promise<Response>}
 */
async function get(url, opts = {}) {
  /** @type {Response} */
  let res;
  try {
    res = await fetch(url, {
      headers: { 'user-agent': 'opendive-launcher', ...opts.headers },
      redirect: 'follow',
      signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
    });
  } catch (err) {
    throw networkError(err, url);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw httpError(res, url);
  }
  return res;
}

/**
 * @param {string} url
 * @param {Record<string, string>} [headers]
 * @returns {Promise<string>}
 */
export async function fetchText(url, headers) {
  const res = await get(url, { headers });
  try {
    return await res.text();
  } catch (err) {
    throw networkError(err, url);
  }
}

/**
 * Streams a URL to a file, reporting progress.
 * @param {string} url
 * @param {string} dest
 * @param {(received: number, total: number | null) => void} [onProgress]
 * @returns {Promise<number>} bytes written
 */
export async function downloadToFile(url, dest, onProgress) {
  const res = await get(url, { timeoutMs: 60_000 });
  if (!res.body) throw new OpenDiveError(`Empty response from ${url}.`, { exitCode: EXIT.NETWORK });
  const length = Number(res.headers.get('content-length'));
  const total = Number.isFinite(length) && length > 0 ? length : null;
  let received = 0;
  const source = Readable.fromWeb(/** @type {import('node:stream/web').ReadableStream} */ (res.body));
  source.on('data', (chunk) => {
    received += chunk.length;
    onProgress?.(received, total);
  });
  try {
    await pipeline(source, createWriteStream(dest, { mode: 0o755 }));
  } catch (err) {
    throw networkError(err, url);
  }
  if (total !== null && received !== total) {
    throw new OpenDiveError(`Incomplete download: got ${received} of ${total} bytes.`, {
      exitCode: EXIT.NETWORK,
      hint: 'Run the command again.',
    });
  }
  return received;
}
