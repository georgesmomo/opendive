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
  // AppImages need FUSE 2; without it run them by extracting to a temp dir.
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
