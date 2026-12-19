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
6. **CI does the rest.** The `Release` workflow (on the `v*` tag) runs `version.sh check --tag`, creates a draft
   GitHub release with the changelog entry as its body, builds Linux / macOS / Windows installers, adds
   `SHA256SUMS.txt`, and (once you publish the draft) publishes the npm launcher. A pre-release tag
   (`v0.3.0-rc.1`) creates a prerelease and publishes to the `next` npm tag.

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

An **update check** (telling the user a newer release exists) needs: a release feed to read (GitHub releases API
or the `latest.json` the Tauri updater makes), the Tauri updater plugin or a plain HTTPS request to that feed,
a signing key (`TAURI_SIGNING_PRIVATE_KEY`, already optional in the release workflow) and its public key in
`tauri.conf.json`, a consent setting (OpenDive has no telemetry: the check must be opt-in and say what it contacts),
and a place in Settings → About for “Check now”. `compareVersions` in `apps/desktop/src/lib/update-notice.ts` already
orders versions the SemVer way.
