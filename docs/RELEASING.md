# Releasing OpenDive

OpenDive follows [Semantic Versioning](https://semver.org/): `MAJOR.MINOR.PATCH`, with an optional pre-release
suffix (`0.3.0-rc.1`).

| Change | Bump | Example |
|---|---|---|
| Bug fixes only | `patch` | 0.2.0 → 0.2.1 |
| New features, visible changes (while the major is 0, breaking changes too) | `minor` | 0.2.1 → 0.3.0 |
| Incompatible change once 1.0 is out | `major` | 1.4.2 → 2.0.0 |

## One source of truth

The version is the content of the **`VERSION`** file at the repository root. Never edit a version by hand
anywhere else: `scripts/version.sh` writes it everywhere it must appear and checks that nothing disagrees.

| Written by `version.sh` | What it is |
|---|---|
| `VERSION` | the source of truth; also read by Vite (first paint of the UI) |
| `package.json`, `apps/desktop/package.json`, `packages/core/package.json`, `npm/opendive/package.json` | npm manifests (the npm launcher's version equals the app's) |
| `package-lock.json` | root and workspace entries |
| `apps/desktop/src-tauri/tauri.conf.json` | the version Tauri puts in the installers: file names (`opendive_0.2.0_amd64.deb`, `opendive_0.2.0_amd64.AppImage`) and package metadata |
| `Cargo.toml` `[workspace.package]` | every crate (`version.workspace = true`); the binary's `CARGO_PKG_VERSION` |
| `Cargo.lock` | the workspace crates only (a crate with its own version, or any registry crate, is never touched) |
| `packages/core/src/index.ts` | `CORE_VERSION` |
| `CHANGELOG.md`, `CHANGELOG.fr.md` | `[Unreleased]` becomes the dated `[X.Y.Z]` section |
| `apps/desktop/src/assets/release-notes.json` | the notes shown in Settings → About, generated from the two changelogs |

Everything else that shows the version asks the binary: the build date, commit, channel (`dev` for a debug
build, `stable` for a release build, or `OPENDIVE_CHANNEL=beta …`), target and platform are fixed at build time by
`apps/desktop/src-tauri/build.rs` and read through `src-tauri/src/buildinfo.rs`
(`opendive --version`, the log header, the tray, and the `app_build_info` command used by the UI).

## The tool

```sh
scripts/version.sh show                  # 0.2.0
scripts/version.sh check                 # exit 1 if anything disagrees (CI, scripts/bundle.sh, the release workflow)
scripts/version.sh check --tag v0.2.0    # …and if the tag is not this version
scripts/version.sh bump patch|minor|major
scripts/version.sh set 0.3.0             # an explicit version
scripts/version.sh notes                 # regenerate release-notes.json after editing a changelog
scripts/version.sh changelog 0.2.0       # print one changelog section (the release body)
scripts/version.sh selftest              # unit tests of the tool (also run by `npm test`)
```

`bump` and `set` also close the changelog: the body of `## [Unreleased]` moves into `## [X.Y.Z] - <today>` (in
both languages), `[Unreleased]` is left empty above it, and the compare links at the end are updated. If
`[Unreleased]` was empty the new section holds a `TODO` placeholder and `check` refuses it until you write the
notes. Passing `--date 2026-12-18` fixes the date.

## Procedure

In short: changelog → `bump` → checks → commit → (optional rc tag to rehearse) → tag `vX.Y.Z` → the `Release`
workflow builds a **draft** with every installer, `SHA256SUMS.txt` and the install test → you check the draft →
**Publish** → `install.sh`, `npx opendive` and the README commands work from that moment.

1. **Write the changelog as you work.** Every user-visible change goes under `## [Unreleased]` of
   `CHANGELOG.md` and `CHANGELOG.fr.md`, in the right `### Added / Changed / Fixed …` group (`### Ajouté /
   Modifié / Corrigé …` in French), one bullet, written for the user. The app shows these notes after the update.
2. **Bump.** `scripts/version.sh bump minor` (or `patch`, `major`, `set X.Y.Z`). Read the diff: the entries must
   have landed in the new section, in both languages.
3. **Check.** `scripts/version.sh check`, `npm run typecheck`, `npm run lint`, `npm test` (core, desktop, the version tool and the npm launcher in `npm/opendive`), `cargo fmt --all --check`,
   `cargo test --workspace`.
4. **Build.** `scripts/bundle.sh` (it runs `check` first, touches `build.rs` so the date and commit are fresh,
   builds, and lists the installers with their SHA-256). Output in `$CARGO_TARGET_DIR/release/bundle/`:
   `deb/opendive_X.Y.Z_amd64.deb` and `appimage/opendive_X.Y.Z_amd64.AppImage`. Install one and look at the panel
   label, Settings → About and `opendive --version`: they must read the new version, channel `stable`, a commit hash.
   For Windows and macOS, run **Actions > Cross-OS validation** on the release commit (about an hour): it builds the
   installers, installs them on fresh runners and runs the self-test and an end-to-end task. Read the failed checks
   in its artifacts against the open issues of [PORTING.md](PORTING.md) before tagging.
5. **Commit** the bump (`Release X.Y.Z`) and **tag** it: `git tag -a vX.Y.Z -m "OpenDive X.Y.Z"`, then push the
   branch and the tag. (Not done by the tools: committing and tagging are your decision.)
6. **CI builds the draft** (`.github/workflows/release.yml`, about 25-45 minutes; the Intel macOS build is the
   slowest):
   - `prepare` runs `version.mjs check --tag`, creates a **draft** release (prerelease for a `-suffix` tag) whose
     body is generated by `scripts/release-body.mjs`: install commands, a download table with the exact file
     names, Windows and macOS marked **experimental, unsigned** with their first-launch steps, then the changelog
     section of the version. Preview it with `node scripts/release-body.mjs X.Y.Z`.
   - `build` (four jobs, tauri-action) uploads: `opendive_X_amd64.AppImage`, `opendive_X_amd64.deb`, an
     `opendive-X-1.x86_64.rpm` (Ubuntu 24.04 runner), `OpenDive_X_aarch64.dmg` + `.app.tar.gz` (Apple silicon),
     `OpenDive_X_x64.dmg` + `.app.tar.gz` (Intel, cross-compiled on the Apple-silicon runner), `OpenDive_X_x64-setup.exe`
     and `OpenDive_X_x64_en-US.msi`. macOS bundles are ad-hoc signed (no Apple account); nothing is code-signed
     unless the optional secrets listed at the top of the workflow exist.
   - `SHA256SUMS.txt` fails if any expected file is missing, then downloads every asset and uploads the checksums
     (`install.sh` and the npm launcher refuse to install without them).
   - `Install test` (`.github/workflows/install-test.yml`) installs the draft's files for real: `install.sh` in
     clean Ubuntu 24.04, Debian 13, Fedora, Arch and openSUSE Tumbleweed containers (bare system → the advice it
     prints → install → `opendive --version` → native self-test under Xvfb → re-run → uninstall), a refusal test
     on Ubuntu 22.04 (glibc too old), and on the runner itself `install.sh` + the X11 sandbox self-test
     (`scripts/selftest.sh`) + the npm launcher packed with `npm pack`.
   - `Publish npm package` is skipped unless the repository variable `NPM_PUBLISH` is `true` (see "npm" below).
7. **Check the draft** (Releases page, "Draft"): every file of the table is there, `SHA256SUMS.txt` lists them,
   the `Install test` jobs are green, the notes read well. Optionally download the AppImage and run it, or
   `OPENDIVE_DOWNLOAD_BASE=<folder> sh install.sh` against `gh release download vX.Y.Z -D <folder>`
   (`scripts/test-install-sh.sh <folder>` does the whole install / update / uninstall round in a throw-away HOME).
8. **Publish** the draft (Edit → Publish release; for a final version untick "Set as a pre-release" if needed and
   keep "Set as the latest release"). From that moment `install.sh` without `--version` resolves to it
   (`releases/latest/download/SHA256SUMS.txt`), the README commands are correct, and the `npm` job can run.
9. **npm (once):** create an npm account with 2FA, an *automation* token allowed to publish `opendive`, the
   repository secret `NPM_TOKEN`, a GitHub environment `npm` with yourself as required reviewer, and the
   repository variable `NPM_PUBLISH=true`. Then every release run waits for your approval of the `npm` job,
   which waits until the release is public, runs the launcher tests and publishes with provenance (`latest`, or
   `next` for a pre-release). Without the variable the job is skipped and nothing is created.

### Pre-release (rc) tags: rehearse from any commit

Push `vX.Y.Z-rc.N` on any commit (a branch is fine) to run the whole pipeline without touching the version in
the repository: when `VERSION` differs from the tag, every job stamps the tag's version into its own checkout
(`node scripts/version.mjs set X.Y.Z-rc.N`, never committed), so `[Unreleased]` of the changelogs becomes the
notes (it must not be empty). The MSI gets the numeric version `X.Y.Z.N` (WiX accepts no letters). The result is
a **draft prerelease**: test it, then delete the draft and the tag (`gh release delete vX.Y.Z-rc.N --cleanup-tag`).
A final tag `vX.Y.Z` is never stamped: it must equal `VERSION`.

A failed job can be re-run from the Actions page: `prepare` reuses the existing draft (and refreshes its notes),
tauri-action replaces assets of the same name, and `SHA256SUMS.txt` is recomputed.

### Still manual

Publishing the draft (on purpose), the npm set-up above, signing certificates (Apple Developer ID and
notarisation, a Windows code-signing certificate: see the top of `release.yml`), and Homebrew / winget / AUR
manifests ([INSTALL.md](INSTALL.md#package-managers-planned)).

While `X.Y.Z` is bumped but not yet built or tagged, late changes can still go into its section: put the bullet in
`## [X.Y.Z]` of both changelogs (not under `[Unreleased]`) and run `scripts/version.sh notes`; `check` fails until
the bundled notes are regenerated. After the tag, new work goes under `[Unreleased]` again.

Hot fix on a released version: branch from the tag, fix, add the entry under `[Unreleased]`, `bump patch`.

## Where the version is visible

Panel header (`v0.2.0`, with a `dev` badge on development builds; tooltip with the full build line; click opens
About), Settings → About (version block, system information, “Copy information”, release notes of the running
version), Settings sidebar footer, the first onboarding screen, the tray tooltip and the first (disabled) line of the
tray menu, `opendive --version` / `-V`, the first line of every log file, the installers' file names, and
the “OpenDive was updated to X” strip shown once in the panel after an update (`lastSeenVersion` in the settings).

## Not built yet

An **update check** (telling the user a newer release exists) is not built: OpenDive makes no network call the
user did not configure, and doing this cleanly is more than a few lines. The smallest honest version needs:

- a setting, **off by default**, in Settings → About ("Check for new versions on GitHub"), with the text "contacts
  api.github.com once a day; sends nothing but the request", in the 12 interface languages;
- a "Check now" button that works even with the setting off (an explicit user action);
- one HTTPS `GET https://api.github.com/repos/georgesmomo/opendive/releases/latest` (no token, no identifier; the
  60 requests/hour anonymous limit is ample), from Rust or the webview (`api.github.com` allows CORS), comparing
  `tag_name` with the running version through `compareVersions` in `apps/desktop/src/lib/update-notice.ts`
  (already SemVer-correct), and ignoring drafts and pre-releases;
- a notice "OpenDive X is available" with a link to the release page and the right update command for the way it
  was installed (`install.sh` again, `.deb`, dmg...), dismissible per version.

Automatic installation would additionally need the Tauri updater plugin, a signing key
(`TAURI_SIGNING_PRIVATE_KEY`, already optional in the release workflow) with its public key in
`tauri.conf.json`, and the `latest.json` feed it makes.
