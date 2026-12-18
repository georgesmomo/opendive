/** Where releases live. The package version is pinned to the app version it installs. */
export const REPO = 'georgesmomo/opendive';
export const GITHUB_API = `https://api.github.com/repos/${REPO}`;
export const CHECKSUMS_FILE = 'SHA256SUMS.txt';
/** Name of the marker written next to a finished install. */
export const INSTALL_MARKER = 'install.json';

/**
 * @param {string} version version without a leading "v"
 * @returns {string} default base URL holding the release assets
 */
export function defaultDownloadBase(version) {
  return `https://github.com/${REPO}/releases/download/v${version}`;
}
