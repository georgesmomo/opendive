import { promises as fsp, readFileSync } from 'node:fs';
import { GITHUB_API } from './config.js';
import { fetchText } from './download.js';
import { EXIT, OpenDiveError } from './errors.js';
import { ensureInstalled, readInstalled } from './install.js';
import { launch } from './launch.js';
import { cacheDir } from './paths.js';
import { detectTarget } from './platform.js';

const HELP = `OpenDive launcher

Usage:
  opendive [app arguments...]   download the app on first run, then start it
  opendive --version            launcher version and installed app version
  opendive --update             install the latest release and exit
  opendive --path               print the path of the installed app
  opendive --install-only       download and verify, but do not start the app
  opendive --uninstall-cache    delete the downloaded app (settings are kept)
  opendive --help               this text
  opendive -- <args...>         pass arguments through even if they look like launcher flags

Launcher flags are only recognised as the first argument; everything else goes to the app.

Environment:
  OPENDIVE_VERSION        install this version instead of the one matching the launcher ("latest" allowed)
  OPENDIVE_DOWNLOAD_BASE  fetch SHA256SUMS.txt and the app from this URL instead of GitHub Releases
                          ({version} is replaced)
  OPENDIVE_CACHE_DIR      where downloads live (default: per-user cache folder)
  OPENDIVE_API_BASE       GitHub API base used to look up "latest" (default: the OpenDive repository)
  GITHUB_TOKEN            optional, raises the GitHub API rate limit for "latest"

Project: https://github.com/georgesmomo/opendive
`;

/** @returns {string} version of this launcher package */
export function launcherVersion() {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return pkg.version;
}

/**
 * Looks up the newest published release.
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<string>} version without "v"
 */
export async function latestVersion(env) {
  const api = (env.OPENDIVE_API_BASE || GITHUB_API).replace(/\/+$/, '');
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  const body = await fetchText(`${api}/releases/latest`, {
    accept: 'application/vnd.github+json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  });
  const tag = JSON.parse(body).tag_name;
  if (typeof tag !== 'string' || !tag) throw new OpenDiveError('GitHub did not report a latest release.');
  return tag.replace(/^v/, '');
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {boolean} forceLatest
 * @returns {Promise<string>}
 */
async function resolveVersion(env, forceLatest) {
  const wanted = env.OPENDIVE_VERSION?.replace(/^v/, '');
  if (wanted && wanted !== 'latest') return wanted;
  if (forceLatest || wanted === 'latest') return latestVersion(env);
  return launcherVersion();
}

/**
 * @typedef {{
 *   env?: NodeJS.ProcessEnv,
 *   platform?: NodeJS.Platform,
 *   arch?: string,
 *   stdout?: { write(s: string): unknown },
 *   stderr?: { write(s: string): unknown, isTTY?: boolean },
 * }} MainOptions
 */

/**
 * CLI entry point.
 * @param {string[]} argv arguments after the script name
 * @param {MainOptions} [options]
 * @returns {Promise<number>} exit code
 */
export async function main(argv, options = {}) {
  const env = options.env ?? process.env;
  const out = options.stdout ?? process.stdout;
  const err = options.stderr ?? process.stderr;
  const platform = options.platform ?? process.platform;
  const cache = cacheDir(env, platform);
  const [first, ...rest] = argv;

  try {
    switch (first) {
      case '--help':
      case '-h':
        out.write(HELP);
        return EXIT.OK;

      case '--version': {
        const version = await resolveVersion(env, false);
        const installed = await readInstalled(cache, version);
        out.write(`opendive launcher ${launcherVersion()}\n`);
        out.write(`app ${version}: ${installed ? `installed (${installed.exe})` : 'not installed yet (runs on first start)'}\n`);
        return EXIT.OK;
      }

      case '--path': {
        const version = await resolveVersion(env, false);
        const installed = await readInstalled(cache, version);
        if (!installed) {
          err.write(`opendive: version ${version} is not installed yet. Run \`opendive --install-only\`.\n`);
          return EXIT.FAILURE;
        }
        out.write(`${installed.exe}\n`);
        return EXIT.OK;
      }

      case '--uninstall-cache': {
        await fsp.rm(cache, { recursive: true, force: true });
        out.write(`Removed ${cache}\nYour settings, skills and history are not touched.\n`);
        return EXIT.OK;
      }

      case '--update': {
        const version = await resolveVersion(env, true);
        const installed = await install(version, { env, platform, arch: options.arch, err });
        out.write(`${installed.cached ? 'Already up to date:' : 'Installed:'} OpenDive ${version}\n${installed.exe}\n`);
        return EXIT.OK;
      }

      case '--install-only': {
        const version = await resolveVersion(env, false);
        const installed = await install(version, { env, platform, arch: options.arch, err });
        out.write(`${installed.exe}\n`);
        return EXIT.OK;
      }

      default: {
        const args = first === '--' ? rest : argv;
        const version = await resolveVersion(env, false);
        const installed = await install(version, { env, platform, arch: options.arch, err });
        const pid = await launch(installed.exe, args, env, platform);
        err.write(`OpenDive ${version} started${pid ? ` (pid ${pid})` : ''}.\n`);
        return EXIT.OK;
      }
    }
  } catch (e) {
    if (e instanceof OpenDiveError) {
      err.write(`opendive: ${e.message}\n`);
      if (e.hint) err.write(`  ${e.hint}\n`);
      return e.exitCode;
    }
    throw e;
  }
}

/**
 * @param {string} version
 * @param {{ env: NodeJS.ProcessEnv, platform: NodeJS.Platform, arch?: string, err: { write(s: string): unknown, isTTY?: boolean } }} ctx
 */
function install(version, { env, platform, arch, err }) {
  const target = detectTarget(platform, arch ?? process.arch);
  const tty = Boolean(err.isTTY);
  let lastPct = -1;
  return ensureInstalled({
    cache: cacheDir(env, platform),
    version,
    target,
    env,
    log: (line) => err.write(`${line}\n`),
    progress(received, total, name) {
      if (!tty) return;
      const mb = (n) => (n / 1048576).toFixed(1);
      const pct = total ? Math.floor((received / total) * 100) : -1;
      if (pct === lastPct && total) return;
      lastPct = pct;
      err.write(`\r  ${name}  ${total ? `${pct}%  ${mb(received)}/${mb(total)} MB` : `${mb(received)} MB`}   `);
      if (total && received >= total) err.write('\n');
    },
  });
}
