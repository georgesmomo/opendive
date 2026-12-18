import os from 'node:os';
import path from 'node:path';

/**
 * Per-user cache directory holding downloaded releases.
 * Override with OPENDIVE_CACHE_DIR.
 * @param {NodeJS.ProcessEnv} env
 * @param {NodeJS.Platform} [platform]
 * @param {string} [home]
 * @returns {string}
 */
export function cacheDir(env = process.env, platform = process.platform, home = os.homedir()) {
  if (env.OPENDIVE_CACHE_DIR) return path.resolve(env.OPENDIVE_CACHE_DIR);
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return path.join(base, 'opendive', 'Cache');
  }
  if (platform === 'darwin') return path.join(home, 'Library', 'Caches', 'opendive');
  return path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'opendive');
}

/**
 * @param {string} cache
 * @param {string} version
 * @returns {string}
 */
export function versionDir(cache, version) {
  return path.join(cache, version);
}
