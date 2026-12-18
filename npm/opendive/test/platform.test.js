import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseChecksums, sha256File } from '../src/checksum.js';
import { EXIT, OpenDiveError } from '../src/errors.js';
import { cacheDir } from '../src/paths.js';
import { detectTarget, selectAsset } from '../src/platform.js';
import { downloadBase } from '../src/install.js';

const RELEASE = [
  'SHA256SUMS.txt',
  'OpenDive_0.1.0_amd64.AppImage',
  'OpenDive_0.1.0_amd64.deb',
  'OpenDive_0.1.0_aarch64.dmg',
  'OpenDive_0.1.0_x64.dmg',
  'OpenDive_aarch64.app.tar.gz',
  'OpenDive_aarch64.app.tar.gz.sig',
  'OpenDive_x64.app.tar.gz',
  'OpenDive_0.1.0_x64-setup.exe',
  'OpenDive_0.1.0_x64_en-US.msi',
];

describe('platform mapping', () => {
  test('maps node platform/arch to targets', () => {
    assert.deepEqual(detectTarget('linux', 'x64'), { os: 'linux', arch: 'x64' });
    assert.deepEqual(detectTarget('darwin', 'arm64'), { os: 'macos', arch: 'arm64' });
    assert.deepEqual(detectTarget('win32', 'x64'), { os: 'windows', arch: 'x64' });
  });

  test('rejects unsupported systems with a dedicated exit code', () => {
    for (const [p, a] of [['freebsd', 'x64'], ['sunos', 'x64'], ['linux', 'ia32'], ['win32', 'arm'], ['linux', 'riscv64']]) {
      assert.throws(() => detectTarget(p, a), (e) => e instanceof OpenDiveError && e.exitCode === EXIT.UNSUPPORTED);
    }
  });

  test('picks the right asset per OS and architecture', () => {
    assert.equal(selectAsset({ os: 'linux', arch: 'x64' }, RELEASE).name, 'OpenDive_0.1.0_amd64.AppImage');
    assert.equal(selectAsset({ os: 'macos', arch: 'arm64' }, RELEASE).name, 'OpenDive_aarch64.app.tar.gz');
    assert.equal(selectAsset({ os: 'macos', arch: 'x64' }, RELEASE).name, 'OpenDive_x64.app.tar.gz');
    assert.equal(selectAsset({ os: 'windows', arch: 'x64' }, RELEASE).name, 'OpenDive_0.1.0_x64-setup.exe');
    assert.equal(selectAsset({ os: 'windows', arch: 'x64' }, RELEASE).kind, 'nsis');
  });

  test('falls back to the dmg, accepts universal builds and portable exes', () => {
    const dmgOnly = RELEASE.filter((n) => !n.includes('app.tar.gz'));
    assert.deepEqual(selectAsset({ os: 'macos', arch: 'arm64' }, dmgOnly), { name: 'OpenDive_0.1.0_aarch64.dmg', kind: 'dmg' });
    assert.equal(selectAsset({ os: 'macos', arch: 'arm64' }, ['OpenDive_0.1.0_universal.dmg']).kind, 'dmg');
    assert.equal(selectAsset({ os: 'macos', arch: 'x64' }, ['OpenDive_0.1.0_universal.dmg']).name, 'OpenDive_0.1.0_universal.dmg');
    assert.equal(selectAsset({ os: 'windows', arch: 'x64' }, [...RELEASE, 'OpenDive_0.1.0_x64-portable.exe']).kind, 'exe');
  });

  test('reports missing builds (for example Linux arm64) with the list of available files', () => {
    assert.throws(
      () => selectAsset({ os: 'linux', arch: 'arm64' }, RELEASE),
      (e) => e instanceof OpenDiveError && e.exitCode === EXIT.UNSUPPORTED && /no linux arm64 download/.test(e.message) && /AppImage/.test(e.hint ?? ''),
    );
    assert.throws(() => selectAsset({ os: 'windows', arch: 'arm64' }, RELEASE), /no windows arm64/);
  });
});

describe('helpers', () => {
  test('parseChecksums reads sha256sum output in text and binary mode', () => {
    const a = 'a'.repeat(64);
    const b = 'B'.repeat(64);
    const map = parseChecksums(`${a}  one.bin\n${b} *two bin.exe\r\nnot a checksum line\n`);
    assert.equal(map.get('one.bin'), a);
    assert.equal(map.get('two bin.exe'), 'b'.repeat(64));
    assert.equal(map.size, 2);
  });

  test('sha256File matches node:crypto', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'opendive-sha-'));
    try {
      const file = path.join(dir, 'x');
      writeFileSync(file, 'hello world');
      assert.equal(await sha256File(file), createHash('sha256').update('hello world').digest('hex'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('cache directory per OS and override', () => {
    assert.equal(cacheDir({}, 'linux', '/home/u'), '/home/u/.cache/opendive');
    assert.equal(cacheDir({ XDG_CACHE_HOME: '/x' }, 'linux', '/home/u'), '/x/opendive');
    assert.equal(cacheDir({}, 'darwin', '/Users/u'), '/Users/u/Library/Caches/opendive');
    assert.match(cacheDir({ LOCALAPPDATA: 'C:\\L' }, 'win32', 'C:\\Users\\u'), /opendive/);
    assert.equal(cacheDir({ OPENDIVE_CACHE_DIR: '/tmp/c' }, 'linux', '/h'), path.resolve('/tmp/c'));
  });

  test('download base: GitHub by default, overridable, {version} substituted', () => {
    assert.equal(downloadBase({}, '1.2.3'), 'https://github.com/georgesmomo/opendive/releases/download/v1.2.3');
    assert.equal(downloadBase({ OPENDIVE_DOWNLOAD_BASE: 'http://m/x/' }, '1.2.3'), 'http://m/x');
    assert.equal(downloadBase({ OPENDIVE_DOWNLOAD_BASE: 'http://m/{version}/' }, '1.2.3'), 'http://m/1.2.3');
  });

  test('package has no runtime dependencies and no install scripts', async () => {
    const { readFileSync } = await import('node:fs');
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
    assert.equal(pkg.dependencies, undefined);
    for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
      assert.equal(pkg.scripts?.[hook], undefined, hook);
    }
    assert.equal(pkg.engines.node, '>=18');
  });
});
