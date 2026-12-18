import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FAKE_APP, closedPort, sha256, startFakeRelease } from '../test-support/fake-release.js';

const BIN = fileURLToPath(new URL('../bin/opendive.js', import.meta.url));
// The launcher's own version is the app's version (scripts/version.sh keeps package.json in step): never hard-code it here.
const LAUNCHER_VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const VERSION = '9.9.9';
const ASSET = `OpenDive_${VERSION}_amd64.AppImage`;
const linuxX64 = process.platform === 'linux' && process.arch === 'x64';
const skipReason = linuxX64 ? false : 'end-to-end tests use the Linux x64 asset';

/** Runs the CLI as a real subprocess (async: the fake server lives in this process). */
function run(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, ...env } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function waitFor(file, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (existsSync(file) && statSync(file).size > 0) return readFileSync(file, 'utf8');
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${file}`);
}

describe('opendive launcher (subprocess, fake release)', { skip: skipReason }, () => {
  let tmp;
  before(() => { tmp = mkdtempSync(path.join(tmpdir(), 'opendive-test-')); });
  after(() => rmSync(tmp, { recursive: true, force: true }));

  const envFor = (name, server, extra = {}) => ({
    OPENDIVE_DOWNLOAD_BASE: server.base,
    OPENDIVE_API_BASE: server.api,
    OPENDIVE_VERSION: VERSION,
    OPENDIVE_CACHE_DIR: path.join(tmp, name, 'cache'),
    OPENDIVE_TEST_OUT: path.join(tmp, name, 'out.txt'),
    GITHUB_TOKEN: '',
    ...extra,
  });

  test('downloads, verifies, installs and launches with forwarded arguments; second run is a cache hit', async () => {
    const server = await startFakeRelease({ files: { [ASSET]: FAKE_APP, 'OpenDive_9.9.9_amd64.deb': 'not used' } });
    const env = envFor('happy', server);
    try {
      const first = await run(['--screen-demo', 'two words'], env);
      assert.equal(first.code, 0, first.stderr);
      assert.match(first.stderr, /Verified OpenDive_9\.9\.9_amd64\.AppImage/);
      assert.equal(await waitFor(env.OPENDIVE_TEST_OUT), '--screen-demo\ntwo words\n');

      const exe = path.join(env.OPENDIVE_CACHE_DIR, VERSION, ASSET);
      assert.ok(statSync(exe).mode & 0o100, 'binary must be executable');
      assert.deepEqual(server.requests, ['/release/SHA256SUMS.txt', `/release/${ASSET}`]);

      // cache hit: nothing is downloaded again
      rmSync(env.OPENDIVE_TEST_OUT);
      const second = await run(['--again'], env);
      assert.equal(second.code, 0, second.stderr);
      assert.equal(await waitFor(env.OPENDIVE_TEST_OUT), '--again\n');
      assert.equal(server.requests.length, 2, 'no extra HTTP request on a cache hit');
    } finally {
      await server.close();
    }
  });

  test('--version and --path report the install state', async () => {
    const server = await startFakeRelease({ files: { [ASSET]: FAKE_APP } });
    const env = envFor('version', server);
    try {
      const before = await run(['--version'], env);
      assert.equal(before.code, 0);
      assert.ok(before.stdout.split('\n').includes(`opendive launcher ${LAUNCHER_VERSION}`), before.stdout);
      assert.match(before.stdout, /app 9\.9\.9: not installed yet/);

      const noPath = await run(['--path'], env);
      assert.equal(noPath.code, 1);
      assert.match(noPath.stderr, /not installed yet/);

      const install = await run(['--install-only'], env);
      assert.equal(install.code, 0, install.stderr);
      assert.ok(!existsSync(env.OPENDIVE_TEST_OUT), '--install-only must not launch the app');

      const after = await run(['--path'], env);
      assert.equal(after.code, 0);
      assert.equal(after.stdout.trim(), path.join(env.OPENDIVE_CACHE_DIR, VERSION, ASSET));
      assert.match((await run(['--version'], env)).stdout, /app 9\.9\.9: installed/);
    } finally {
      await server.close();
    }
  });

  test('refuses a download whose checksum does not match, and runs nothing', async () => {
    const server = await startFakeRelease({
      files: { [ASSET]: FAKE_APP },
      checksums: { [ASSET]: sha256('some other content') },
    });
    const env = envFor('mismatch', server);
    try {
      const res = await run([], env);
      assert.equal(res.code, 4);
      assert.match(res.stderr, /Checksum mismatch/);
      assert.match(res.stderr, /nothing was run/);
      assert.ok(!existsSync(env.OPENDIVE_TEST_OUT));
      assert.ok(!existsSync(path.join(env.OPENDIVE_CACHE_DIR, VERSION)), 'bad download is removed');
    } finally {
      await server.close();
    }
  });

  test('explains when the checksums file is missing instead of installing unverified', async () => {
    const server = await startFakeRelease({ files: { [ASSET]: FAKE_APP }, omitChecksums: true });
    const env = envFor('nosums', server);
    try {
      const res = await run([], env);
      assert.equal(res.code, 3);
      assert.match(res.stderr, /Not found/);
      assert.match(res.stderr, /draft/);
    } finally {
      await server.close();
    }
  });

  test('reports a clear message when offline / server unreachable', async () => {
    const port = await closedPort();
    const env = envFor('offline', { base: `http://127.0.0.1:${port}/release`, api: `http://127.0.0.1:${port}/api` });
    const res = await run([], env);
    assert.equal(res.code, 3);
    assert.match(res.stderr, new RegExp(`Cannot reach 127\\.0\\.0\\.1:${port}`));
    assert.match(res.stderr, /offline/i);
  });

  test('--update installs the latest release without launching it', async () => {
    const server = await startFakeRelease({
      files: { [ASSET]: FAKE_APP },
      api: (req, res) => {
        if (req.url !== '/api/releases/latest') return false;
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ tag_name: `v${VERSION}` }));
        return true;
      },
    });
    const env = envFor('update', server, { OPENDIVE_VERSION: '' });
    try {
      const res = await run(['--update'], env);
      assert.equal(res.code, 0, res.stderr);
      assert.match(res.stdout, /Installed: OpenDive 9\.9\.9/);
      assert.ok(existsSync(path.join(env.OPENDIVE_CACHE_DIR, VERSION, ASSET)));
      assert.ok(!existsSync(env.OPENDIVE_TEST_OUT));
      const again = await run(['--update'], env);
      assert.match(again.stdout, /Already up to date/);
    } finally {
      await server.close();
    }
  });

  test('explains GitHub rate limits', async () => {
    const server = await startFakeRelease({
      api: (req, res) => {
        res.writeHead(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) }).end('{}');
        return true;
      },
    });
    const env = envFor('ratelimit', server, { OPENDIVE_VERSION: '' });
    try {
      const res = await run(['--update'], env);
      assert.equal(res.code, 3);
      assert.match(res.stderr, /rate limit/i);
      assert.match(res.stderr, /GITHUB_TOKEN/);
    } finally {
      await server.close();
    }
  });

  test('--uninstall-cache deletes the downloads', async () => {
    const server = await startFakeRelease({ files: { [ASSET]: FAKE_APP } });
    const env = envFor('uninstall', server);
    try {
      assert.equal((await run(['--install-only'], env)).code, 0);
      assert.ok(existsSync(env.OPENDIVE_CACHE_DIR));
      const res = await run(['--uninstall-cache'], env);
      assert.equal(res.code, 0);
      assert.ok(!existsSync(env.OPENDIVE_CACHE_DIR));
    } finally {
      await server.close();
    }
  });

  test('--help lists every launcher flag', async () => {
    const res = await run(['--help'], {});
    assert.equal(res.code, 0);
    for (const flag of ['--version', '--update', '--path', '--uninstall-cache', '--help']) {
      assert.ok(res.stdout.includes(flag), flag);
    }
    for (const v of ['OPENDIVE_DOWNLOAD_BASE', 'OPENDIVE_VERSION', 'OPENDIVE_CACHE_DIR']) {
      assert.ok(res.stdout.includes(v), v);
    }
  });
});
