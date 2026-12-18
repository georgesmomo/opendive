import { createHash } from 'node:crypto';
import http from 'node:http';

/** Contents of the fake "binary": records its arguments so tests can see it ran. */
export const FAKE_APP = `#!/bin/sh
printf '%s\\n' "$@" > "$OPENDIVE_TEST_OUT"
`;

/** @param {string | Buffer} data */
export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * Starts a local HTTP server that behaves like a GitHub release download folder.
 * @param {{
 *   files?: Record<string, string | Buffer>,
 *   checksums?: Record<string, string>,
 *   api?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean,
 *   omitChecksums?: boolean,
 * }} [opts] `files` are served as-is; SHA256SUMS.txt is generated from them unless `checksums`
 *   (name -> digest) overrides some entries.
 */
export async function startFakeRelease(opts = {}) {
  const files = opts.files ?? {};
  /** @type {string[]} */
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
    requests.push(url);
    if (opts.api?.(req, res)) return;
    const name = url.replace(/^\/release\//, '');
    if (url.startsWith('/release/') && name === 'SHA256SUMS.txt' && !opts.omitChecksums) {
      const lines = Object.entries(files).map(([n, data]) => `${opts.checksums?.[n] ?? sha256(data)}  ${n}`);
      res.writeHead(200, { 'content-type': 'text/plain' }).end(lines.join('\n') + '\n');
    } else if (url.startsWith('/release/') && name in files) {
      const body = Buffer.from(files[name]);
      res.writeHead(200, { 'content-length': body.length }).end(body);
    } else {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    /** Value for OPENDIVE_DOWNLOAD_BASE. */
    base: `http://127.0.0.1:${port}/release`,
    /** Value for OPENDIVE_API_BASE. */
    api: `http://127.0.0.1:${port}/api`,
    requests,
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve(undefined)); }),
  };
}

/** @returns {Promise<number>} a TCP port nothing is listening on (and that fetch allows). */
export async function closedPort() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  await new Promise((resolve) => server.close(() => resolve(undefined)));
  return port;
}
