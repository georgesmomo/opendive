import { execFile, spawn } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { parseChecksums, sha256File } from './checksum.js';
import { CHECKSUMS_FILE, INSTALL_MARKER, defaultDownloadBase } from './config.js';
import { downloadToFile, fetchText } from './download.js';
import { EXIT, OpenDiveError } from './errors.js';
import { selectAsset } from './platform.js';
import { versionDir } from './paths.js';

const execFileAsync = promisify(execFile);

/**
 * @typedef {import('./platform.js').Target} Target
 * @typedef {{ exe: string, dir: string, version: string, asset: string, cached: boolean }} Installed
 * @typedef {{
 *   cache: string,
 *   version: string,
 *   target: Target,
 *   env: NodeJS.ProcessEnv,
 *   log: (line: string) => void,
 *   progress?: (received: number, total: number | null, name: string) => void,
 * }} InstallOptions
 */

/**
 * Where the release assets are served from. OPENDIVE_DOWNLOAD_BASE replaces the GitHub URL
 * (files are expected directly under it; `{version}` is substituted).
 * @param {NodeJS.ProcessEnv} env
 * @param {string} version
 * @returns {string} base URL without a trailing slash
 */
export function downloadBase(env, version) {
  const override = env.OPENDIVE_DOWNLOAD_BASE;
  const base = override ? override.replaceAll('{version}', version) : defaultDownloadBase(version);
  return base.replace(/\/+$/, '');
}

/**
 * Reads the marker of a finished install, or null when the version is not installed.
 * @param {string} cache
 * @param {string} version
 * @returns {Promise<Installed | null>}
 */
export async function readInstalled(cache, version) {
  const dir = versionDir(cache, version);
  try {
    const marker = JSON.parse(await fsp.readFile(path.join(dir, INSTALL_MARKER), 'utf8'));
    const exe = path.join(dir, marker.exe);
    await fsp.access(exe);
    return { exe, dir, version, asset: marker.asset, cached: true };
  } catch {
    return null;
  }
}

/**
 * Downloads, verifies and unpacks a release into the cache unless it is already there.
 * @param {InstallOptions} opts
 * @returns {Promise<Installed>}
 */
export async function ensureInstalled(opts) {
  const { cache, version, target, env, log } = opts;
  const existing = await readInstalled(cache, version);
  if (existing) return existing;

  const base = downloadBase(env, version);
  log(`Installing OpenDive ${version} for ${target.os} ${target.arch}...`);

  const sums = parseChecksums(await fetchText(`${base}/${CHECKSUMS_FILE}`));
  if (sums.size === 0) {
    throw new OpenDiveError(`${CHECKSUMS_FILE} of release ${version} is empty or unreadable.`, {
      exitCode: EXIT.CHECKSUM,
      hint: 'Refusing to install files that cannot be verified.',
    });
  }
  const asset = selectAsset(target, [...sums.keys()]);
  const expected = /** @type {string} */ (sums.get(asset.name));

  const dir = versionDir(cache, version);
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  const part = path.join(dir, `${asset.name}.part`);
  const file = path.join(dir, asset.name);

  try {
    await downloadToFile(`${base}/${encodeURIComponent(asset.name)}`, part, (got, total) =>
      opts.progress?.(got, total, asset.name),
    );
    const actual = await sha256File(part);
    if (actual !== expected) {
      throw new OpenDiveError(`Checksum mismatch for ${asset.name}.`, {
        exitCode: EXIT.CHECKSUM,
        hint:
          `expected ${expected}\n       got      ${actual}\n` +
          'The download was corrupted or tampered with, so it was deleted and nothing was run. ' +
          'Try again; if it persists, report it at https://github.com/georgesmomo/opendive/issues',
      });
    }
    log(`Verified ${asset.name} (sha256 ${actual.slice(0, 12)}...).`);
    await fsp.rename(part, file);
    const exeRel = await unpack(asset, file, dir, target);
    await fsp.writeFile(
      path.join(dir, INSTALL_MARKER),
      JSON.stringify({ version, asset: asset.name, sha256: actual, exe: exeRel, installedAt: new Date().toISOString() }, null, 2),
    );
    await pruneOtherVersions(cache, version);
    return { exe: path.join(dir, exeRel), dir, version, asset: asset.name, cached: false };
  } catch (err) {
    await fsp.rm(dir, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Makes the downloaded file runnable. Returns the executable path relative to `dir`.
 * @param {import('./platform.js').AssetChoice} asset
 * @param {string} file
 * @param {string} dir
 * @param {Target} target
 * @returns {Promise<string>}
 */
async function unpack(asset, file, dir, target) {
  switch (asset.kind) {
    case 'appimage':
    case 'exe':
      if (target.os !== 'windows') await fsp.chmod(file, 0o755);
      return asset.name;

    case 'app-tar': {
      await execFileAsync('tar', ['-xzf', file, '-C', dir]);
      await fsp.rm(file, { force: true });
      return macExecutable(dir);
    }

    case 'dmg': {
      const mount = path.join(dir, '.mount');
      await fsp.mkdir(mount);
      await execFileAsync('hdiutil', ['attach', '-nobrowse', '-readonly', '-noverify', '-mountpoint', mount, file]);
      try {
        const app = (await fsp.readdir(mount)).find((n) => n.endsWith('.app'));
        if (!app) throw new OpenDiveError('The disk image does not contain an .app bundle.');
        await execFileAsync('ditto', [path.join(mount, app), path.join(dir, app)]);
      } finally {
        await execFileAsync('hdiutil', ['detach', mount, '-force']).catch(() => {});
        await fsp.rm(mount, { recursive: true, force: true });
      }
      await fsp.rm(file, { force: true });
      return macExecutable(dir);
    }

    case 'nsis': {
      // Silent per-user install into the cache folder (NSIS: /D must be last and unquoted).
      const appDir = path.join(dir, 'app');
      await new Promise((resolve, reject) => {
        const child = spawn(file, ['/S', `/D=${appDir}`], { windowsVerbatimArguments: true, stdio: 'ignore' });
        child.once('error', reject);
        child.once('exit', (code) => (code === 0 ? resolve(undefined) : reject(new OpenDiveError(`The installer exited with code ${code}.`))));
      });
      await fsp.rm(file, { force: true });
      return path.join('app', 'opendive.exe');
    }
  }
}

/**
 * Finds `<Name>.app/Contents/MacOS/<binary>` inside `dir`; relative path.
 * @param {string} dir
 * @returns {Promise<string>}
 */
async function macExecutable(dir) {
  const app = (await fsp.readdir(dir)).find((n) => n.endsWith('.app'));
  if (!app) throw new OpenDiveError('No .app bundle found after unpacking.');
  const macos = path.join(app, 'Contents', 'MacOS');
  const bins = await fsp.readdir(path.join(dir, macos));
  const bin = bins.includes('opendive') ? 'opendive' : bins[0];
  if (!bin) throw new OpenDiveError(`${macos} is empty.`);
  return path.join(macos, bin);
}

/**
 * Keeps the cache small: older installs made by this launcher are removed.
 * @param {string} cache
 * @param {string} keep
 */
async function pruneOtherVersions(cache, keep) {
  const entries = await fsp.readdir(cache, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (!e.isDirectory() || e.name === keep) continue;
    const dir = path.join(cache, e.name);
    // Only ever delete folders this launcher created (they carry an install marker).
    const ours = await fsp.access(path.join(dir, INSTALL_MARKER)).then(() => true, () => false);
    if (ours) await fsp.rm(dir, { recursive: true, force: true });
  }
}
