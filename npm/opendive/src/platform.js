import { CHECKSUMS_FILE } from './config.js';
import { EXIT, OpenDiveError } from './errors.js';

/**
 * @typedef {'linux' | 'macos' | 'windows'} OsName
 * @typedef {'x64' | 'arm64'} ArchName
 * @typedef {{ os: OsName, arch: ArchName }} Target
 * @typedef {'appimage' | 'dmg' | 'app-tar' | 'nsis' | 'exe'} AssetKind
 * @typedef {{ name: string, kind: AssetKind }} AssetChoice
 */

const ARCH_TOKENS = /** @type {Record<ArchName, string[]>} */ ({
  x64: ['x64', 'x86_64', 'amd64'],
  arm64: ['aarch64', 'arm64'],
});

const OS_NAMES = /** @type {Record<string, OsName>} */ ({
  linux: 'linux',
  darwin: 'macos',
  win32: 'windows',
});

/**
 * Maps Node's platform/arch to a release target.
 * @param {string} [platform]
 * @param {string} [arch]
 * @returns {Target}
 */
export function detectTarget(platform = process.platform, arch = process.arch) {
  const os = OS_NAMES[platform];
  if (!os) {
    throw new OpenDiveError(`Unsupported operating system: ${platform}.`, {
      exitCode: EXIT.UNSUPPORTED,
      hint: 'OpenDive supports Linux, macOS and Windows. Other systems can build from source: https://github.com/georgesmomo/opendive',
    });
  }
  if (arch !== 'x64' && arch !== 'arm64') {
    throw new OpenDiveError(`Unsupported CPU architecture: ${arch} (${os}).`, {
      exitCode: EXIT.UNSUPPORTED,
      hint: 'Releases are built for x64 and arm64 only.',
    });
  }
  return { os, arch };
}

/** @param {string} name */
function tokens(name) {
  return name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * @param {string} name
 * @param {ArchName} arch
 * @param {boolean} allowUniversal
 */
function matchesArch(name, arch, allowUniversal) {
  const t = tokens(name);
  if (allowUniversal && t.includes('universal')) return true;
  return ARCH_TOKENS[arch].some((a) => t.includes(a));
}

/**
 * Picks the release asset to install for a target from the names listed in the checksums file.
 * @param {Target} target
 * @param {string[]} names
 * @returns {AssetChoice}
 */
export function selectAsset(target, names) {
  const candidates = names.filter(
    (n) => n !== CHECKSUMS_FILE && !/\.(sig|sha256|json|txt|deb|rpm|msi)$/i.test(n),
  );
  /** @type {AssetChoice | undefined} */
  let choice;

  if (target.os === 'linux') {
    const n = candidates.find((x) => /\.AppImage$/i.test(x) && matchesArch(x, target.arch, false));
    if (n) choice = { name: n, kind: 'appimage' };
  } else if (target.os === 'macos') {
    const byArch = candidates.filter((x) => matchesArch(x, target.arch, true));
    const tar = byArch.find((x) => /\.app\.tar\.gz$/i.test(x));
    const dmg = byArch.find((x) => /\.dmg$/i.test(x));
    if (tar) choice = { name: tar, kind: 'app-tar' };
    else if (dmg) choice = { name: dmg, kind: 'dmg' };
  } else {
    const byArch = candidates.filter((x) => matchesArch(x, target.arch, false));
    const portable = byArch.find((x) => /portable.*\.exe$/i.test(x));
    const setup = byArch.find((x) => /[-_]setup\.exe$/i.test(x));
    if (portable) choice = { name: portable, kind: 'exe' };
    else if (setup) choice = { name: setup, kind: 'nsis' };
  }

  if (!choice) {
    throw new OpenDiveError(
      `This release has no ${target.os} ${target.arch} download.`,
      {
        exitCode: EXIT.UNSUPPORTED,
        hint:
          `Available files: ${candidates.join(', ') || '(none)'}.\n` +
          'Build from source instead: https://github.com/georgesmomo/opendive/blob/main/docs/INSTALL.md',
      },
    );
  }
  return choice;
}
