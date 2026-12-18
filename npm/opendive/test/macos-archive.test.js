import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { main } from '../src/cli.js';
import { FAKE_APP, startFakeRelease } from '../test-support/fake-release.js';

// The macOS .app.tar.gz path only needs `tar`, so it can be exercised on any Unix host by
// pretending to be a Mac. (The dmg and Windows installer paths need hdiutil / an NSIS exe.)
test('macOS: unpacks <Name>.app.tar.gz and locates Contents/MacOS/opendive', { skip: process.platform === 'win32' }, async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'opendive-mac-'));
  const server = await startFakeRelease({});
  try {
    const bin = path.join(tmp, 'src', 'OpenDive.app', 'Contents', 'MacOS');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'opendive'), FAKE_APP);
    chmodSync(path.join(bin, 'opendive'), 0o755);
    const archive = path.join(tmp, 'OpenDive_aarch64.app.tar.gz');
    execFileSync('tar', ['-czf', archive, '-C', path.join(tmp, 'src'), 'OpenDive.app']);

    const archiveBytes = readFileSync(archive);
    const release = await startFakeRelease({ files: { 'OpenDive_aarch64.app.tar.gz': archiveBytes } });
    let stdout = '';
    const code = await main(['--install-only'], {
      env: {
        OPENDIVE_DOWNLOAD_BASE: release.base,
        OPENDIVE_VERSION: '9.9.9',
        OPENDIVE_CACHE_DIR: path.join(tmp, 'cache'),
      },
      platform: 'darwin',
      arch: 'arm64',
      stdout: { write: (s) => (stdout += s) },
      stderr: { write: () => true },
    });
    await release.close();
    assert.equal(code, 0);
    assert.equal(
      stdout.trim(),
      path.join(tmp, 'cache', '9.9.9', 'OpenDive.app', 'Contents', 'MacOS', 'opendive'),
    );
  } finally {
    await server.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});
