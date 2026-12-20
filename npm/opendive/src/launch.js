import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { OpenDiveError } from './errors.js';

/**
 * Starts the app detached from this terminal and returns once it is running.
 * @param {string} exe
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @param {NodeJS.Platform} [platform]
 * @returns {Promise<number | undefined>} pid
 */
export function launch(exe, args, env, platform = process.platform) {
  const childEnv = { ...env };
  // The AppImage mounts itself with FUSE (/dev/fuse + fusermount3); without it the runtime can
  // extract itself to a temp dir and run from there (slower start).
  if (platform === 'linux' && /\.AppImage$/i.test(exe) && !fs.existsSync('/dev/fuse')) {
    childEnv.APPIMAGE_EXTRACT_AND_RUN = '1';
  }
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { detached: true, stdio: 'ignore', env: childEnv });
    child.once('error', (err) =>
      reject(
        new OpenDiveError(`Could not start ${exe}: ${err.message}`, {
          hint: 'Run `opendive --uninstall-cache` and try again to download a fresh copy.',
          cause: err,
        }),
      ),
    );
    child.once('spawn', () => {
      child.unref();
      resolve(child.pid);
    });
  });
}
