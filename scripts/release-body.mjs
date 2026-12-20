#!/usr/bin/env node
// Body of the GitHub release of a version: download table (exact asset names), platform status,
// first-launch steps for the unsigned builds, then the changelog section of that version.
// Used by .github/workflows/release.yml; run it locally to preview:
//
//   node scripts/release-body.mjs 0.5.0            # prints the body
//   node scripts/release-body.mjs 0.5.0 out.md     # writes it to out.md
//
// The asset names below are the ones Tauri / tauri-action produce; install.sh, the npm launcher
// (npm/opendive/src/platform.js) and docs/INSTALL.md depend on them. Change them together.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHANGELOGS, SEMVER_RE, sectionText } from './version.mjs';

const REPO = 'georgesmomo/opendive';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

/** Asset names of a release, per platform (one source for the workflow's checks and the body). */
export function assetNames(version) {
  return {
    linuxAppImage: `opendive_${version}_amd64.AppImage`,
    linuxDeb: `opendive_${version}_amd64.deb`,
    macArm: `OpenDive_${version}_aarch64.dmg`,
    macIntel: `OpenDive_${version}_x64.dmg`,
    macArmTar: `OpenDive_${version}_aarch64.app.tar.gz`,
    macIntelTar: `OpenDive_${version}_x64.app.tar.gz`,
    winSetup: `OpenDive_${version}_x64-setup.exe`,
    winMsi: `OpenDive_${version}_x64_en-US.msi`,
  };
}

export function releaseBody(version, changelog) {
  const a = assetNames(version);
  const dl = (name) => `[\`${name}\`](https://github.com/${REPO}/releases/download/v${version}/${name})`;
  const pre = version.includes('-');
  const lines = [
    pre
      ? `**Pre-release ${version}** for testing the release pipeline and the installers. Not meant for daily use.`
      : `OpenDive ${version}: an open-source computer-use agent for your desktop, with the model of your choice.`,
    '',
    '## Install',
    '',
    '**Linux** (reference platform; x86-64, glibc 2.39+: Ubuntu 24.04+, Debian 13+, Fedora 40+, current Arch / openSUSE Tumbleweed). No sudo:',
    '',
    '```sh',
    pre
      ? `curl -fsSL https://raw.githubusercontent.com/${REPO}/main/install.sh | sh -s -- --version ${version}`
      : `curl -fsSL https://raw.githubusercontent.com/${REPO}/main/install.sh | sh`,
    '```',
    '',
    '| System | File | Status |',
    '|---|---|---|',
    `| Linux, any distribution | ${dl(a.linuxAppImage)} | Reference platform (X11; GNOME Wayland with limits) |`,
    `| Debian, Ubuntu | ${dl(a.linuxDeb)}: \`sudo apt install ./${a.linuxDeb}\` | Reference platform |`,
    '| Fedora, openSUSE | the `.rpm` below: `sudo dnf install ./opendive-*.rpm` | Built, not tested yet |',
    `| macOS, Apple silicon | ${dl(a.macArm)} | **Experimental, unsigned** |`,
    `| macOS, Intel | ${dl(a.macIntel)} | **Experimental, unsigned** |`,
    `| Windows 10 / 11 (x64) | ${dl(a.winSetup)} (per user, no admin) or ${dl(a.winMsi)} | **Experimental, unsigned** |`,
    '',
    'Or, with Node.js 18+: `npx opendive` (once the launcher is published on npm).',
    '',
    '**Windows and macOS are experimental.** These builds pass their tests on GitHub\'s Windows and macOS virtual',
    'machines (install, native self-test, a scripted task) but nobody has used them on a real PC or Mac yet.',
    'They are not signed:',
    '',
    '- **macOS** says it cannot verify the app. Open it once, then **System Settings > Privacy & Security**, scroll',
    '  down, **Open Anyway**, and confirm. If it says the app "is damaged": `xattr -dr com.apple.quarantine /Applications/OpenDive.app`.',
    '  Then grant Screen Recording, Accessibility and Microphone when asked.',
    '- **Windows** SmartScreen shows "Windows protected your PC": **More info > Run anyway**.',
    '',
    `Verify a download with [\`SHA256SUMS.txt\`](https://github.com/${REPO}/releases/download/v${version}/SHA256SUMS.txt):`,
    '`sha256sum -c SHA256SUMS.txt --ignore-missing` (Linux), `shasum -a 256 -c SHA256SUMS.txt --ignore-missing` (macOS).',
    `All install paths, update and uninstall: [docs/INSTALL.md](https://github.com/${REPO}/blob/main/docs/INSTALL.md).`,
    '',
    '**First run:** the set-up wizard asks for a provider and one API key (OpenAI, Anthropic, Google, OpenRouter...),',
    'or a local Ollama / LM Studio. No account, no telemetry.',
    '',
    "## What's new",
    '',
    changelog.replace(/^## \[[^\]]+\][^\n]*\n+/, '').trim(),
    '',
  ];
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const [version, out] = argv;
  if (!version || !SEMVER_RE.test(version)) {
    process.stderr.write('usage: node scripts/release-body.mjs <version> [out-file]\n');
    return 2;
  }
  const text = sectionText(fs.readFileSync(path.join(root, CHANGELOGS.en), 'utf8'), version);
  if (!text) {
    process.stderr.write(`release-body: CHANGELOG.md has no section for ${version}\n`);
    return 1;
  }
  const body = releaseBody(version, text);
  if (out) fs.writeFileSync(out, body);
  else process.stdout.write(body);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
