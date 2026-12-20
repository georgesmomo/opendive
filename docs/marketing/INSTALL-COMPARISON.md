# Install experience: how comparable projects ship today

All sources were read on 2026-12-20 (official docs, READMEs, release pages, the install scripts themselves). Anything I could not confirm from a primary page is marked "not verified". Nothing here is guessed.

Context: OpenDive is installed today by building from source only. Maintainers of the comparable projects below have moved to "download or paste one line, open the app, paste one key". This note records what a user actually types or clicks in each case, then derives a target for OpenDive.

## Comparison table

Legend: "?" means not verified from a primary source. Sources are numbered and listed at the end.

| Project | Linux | macOS | Windows | One-liner? | sudo? | Signed? | First run | Src |
|---|---|---|---|---|---|---|---|---|
| UI-TARS Desktop (ByteDance) | Not documented in quick-start | Release zip/app, or `brew install --cask ui-tars` | Run release installer | No (cask only on macOS) | No | ? (no mention) | Settings: pick VLM provider, base URL, API key, model name; grant Accessibility + Screen Recording | 1, 2 |
| Agent S / Simular desktop app | Not documented (desktop apps are mac/Win only) | Signed installer from Releases (Apple Silicon, macOS 14+) | Installer `.exe` or portable `.zip` | No | No | macOS: "Notarized, stapled DMG" in v0.3.13 notes; v0.3.21 notes silent | Choose mode (Sandbox / This Mac / Cloud), model via Ollama, OpenRouter, etc. | 3, 4 |
| Open Interpreter | `curl -fsSL https://www.openinterpreter.com/install \| sh` | same | `irm https://www.openinterpreter.com/install.ps1 \| iex` | Yes | ? | n/a (CLI) | Terminal session; `/model` to switch provider; credentials per provider docs | 5 |
| Bytebot | Docker Compose only | Docker Compose | Docker Compose | No (git clone + compose) | ? (Docker) | n/a | Put one key in `docker/.env`, open `localhost:9992`. Repo archived 2026-03-07 | 6 |
| cua (trycua) / Lume | `curl -fsSL https://cua.ai/install.sh \| sh` | same; Lume: `curl ... lume/install.sh` | `irm https://cua.ai/install.ps1 \| iex` | Yes | ? | ? | Installer runs `cua auth login` (account) | 7 |
| self-operating-computer | `pip install self-operating-computer` | same | same | pip | No (portaudio only for voice) | n/a | `operate` prompts for OpenAI key; macOS Terminal needs Screen Recording + Accessibility | 8 |
| Goose (Block) | DEB (`sudo dpkg -i`), RPM (`sudo dnf install`), Flatpak/Snap listed; CLI curl script | zip, or `brew install --cask block-goose` | `Goose-win32-x64-setup.exe` (per-user, no admin) or portable zip | CLI only | Linux DEB/RPM only | ? (not discussed) | Welcome screen: "Use a Local Model" or "Connect to a Provider" (API key or sign-in) | 9, 10 |
| Ollama | `curl -fsSL https://ollama.com/install.sh \| sh` | `install.sh` or `Ollama.dmg` | `irm https://ollama.com/install.ps1 \| iex` or `OllamaSetup.exe` (no admin) | Yes | Linux yes (system service, /usr) | ? | No account; `ollama run <model>` downloads model | 11, 12, 13, 14 |
| Jan | Flathub `ai.jan.Jan` (recommended), `.deb`, AppImage | not checked | not checked | No | `.deb` only | ? | Not documented on install page | 15 |
| LM Studio | AppImage (Ubuntu 20.04+) | dmg-style app, Apple Silicon, macOS 14+ | x64/ARM installer | No | No (AppImage) | ? | Not verified | 16 |
| Zed | `curl -f https://zed.dev/install.sh \| sh` | same script (to /Applications) or Homebrew `zed` | not covered on the Linux page | Yes | No | ? | Not verified | 17, 18 |
| Warp | `.deb` / `.rpm` / pacman pkg / AppImage / apt repo | `brew install --cask warp` or dmg | `winget install Warp.Warp` or installer | No | Linux packages yes | ? | Sign-in optional, skippable | 19 |
| Obsidian | AppImage, `.deb`, Snap, Flatpak (Snap/Flatpak community maintained) | Universal dmg | Universal exe | No | not stated | ? | Not verified | 20 |
| Cursor | `.deb`, RPM, AppImage (x64, arm64) | Arm64 / x64 / universal | x64 / arm64, System or User installer | No | not stated | ? | Not verified | 21 |
| Spacedrive | Binaries x86-64 (CLI + daemon, `.sha256`) | arm64 CLI + daemon + desktop app; quarantined download needs `xattr` | Preview, no desktop app | No | No | Nightly "unsigned" | No guided first run | 22 |
| Pot (Tauri) | `.deb`, AUR (`pot-translation`), Flathub `com.pot_app.pot` | `brew tap pot-app/homebrew-tap && brew install --cask pot`, or dmg | `winget install Pylogmon.pot`, or exe | No | `.deb` yes | Unverified-developer warning documented | Accessibility permission on macOS | 23 |
| Claude Desktop (closed) | apt repo or `.deb` (beta, Ubuntu 22.04+/Debian 12+); computer use not available on Linux | macOS 13+ installer | Windows 10+ installer | No | Linux yes | ? | Sign in with account on every platform | 24 |
| ChatGPT desktop (closed) | Not mentioned | Download from chatgpt.com/download, macOS 14+ | New app on Windows, steps not given | No | ? | ? | Not verified | 25 |

## Notes per project

**UI-TARS Desktop.** Quick-start says: move the app to Applications, grant Accessibility and Screen Recording, then open Settings and fill VLM provider, base URL, API key and model name by hand (Hugging Face or VolcEngine). That is the heaviest first run in the set: four fields. The GitHub repo is archived (2026-11-09 per the repo page), so its docs are frozen. Linux is not covered. Sources 1, 2.

**Agent S / Simular.** Ships signed desktop installers for macOS (Apple Silicon, macOS 14+) and Windows (installer or portable zip); Linux has no desktop app. The v0.3.13 release notes mention a notarized, stapled DMG and a published `.sha256`; the latest notes (v0.3.21, 18 Dec) do not repeat it, so current status is not verified. First run is a mode choice, not a key paste. Sources 3, 4.

**Open Interpreter.** Went back to a one-line install on all three OSes (script on macOS/Linux, PowerShell on Windows). No desktop app download documented. Sources 5.

**Bytebot and cua.** Both target containers/VMs. Bytebot needs git clone, a `.env` with one key and Docker Compose (archived 2026-03-07). cua offers one-liners for all OSes, but the installer then runs `cua auth login`, so an account is part of the flow. Sources 6, 7.

**Goose.** Closest peer to a "bring your own LLM" desktop app. Desktop installers on all three OSes, Linux as DEB/RPM (with sudo), Windows setup is per-user without admin. First run offers a local model with no key, or a provider with key or sign-in. Signing status is not discussed. Sources 9, 10.

**Ollama.** The reference `curl | sh`. The script requires root or sudo on Linux, installs under `/usr/local` (or `/usr`), creates an `ollama` system user and a systemd unit, and may install GPU drivers. It performs no checksum verification. On Windows the installer runs without administrator rights and installs in the user's home. No account on first run. Sources 11 to 14.

**Zed.** The best model for OpenDive on Linux. The script never calls sudo, extracts the tarball into `~/.local/zed.app`, symlinks the binary to `~/.local/bin/zed`, copies the `.desktop` file to `~/.local/share/applications/` with `Exec`/`Icon` rewritten, and prints a PATH hint if needed. It does no checksum verification. Homebrew, Arch, Nix, Flathub and AUR packages exist as follow-ups. Sources 17, 18.

**Warp.** Lists every Linux route (deb, rpm, pacman, AppImage, repos) plus `brew install --cask warp` and `winget install Warp.Warp`. Account is optional at first run. Source 19.

**Pot (Tauri).** Small Tauri app with the full follow-up ladder: winget ID, own Homebrew tap, AUR, Flathub, `.deb`. Its README documents the macOS "unverified developer" flow: Privacy & Security, open anyway, and `xattr -d com.apple.quarantine` as a fallback. Source 23.

**Jan, LM Studio, Obsidian, Cursor.** Jan recommends Flathub on Linux and also ships `.deb` and AppImage (no install needed for AppImage). LM Studio ships Linux as an AppImage only. Obsidian and Cursor offer AppImage, `.deb` plus others on Linux. Signing and first-run for these four were not verified. Sources 15, 16, 20, 21.

**Claude Desktop and ChatGPT desktop (closed references).** Sign-in with an account is required for Claude Desktop. Computer use is stated as unavailable on Linux in the Claude Desktop article, so a working Linux computer-use agent is a differentiator. Sources 24, 25.

## Patterns that work

1. **One command, no sudo, user-space install (Zed).** Tarball into `~/.local`, symlink into `~/.local/bin`, `.desktop` file rewritten to the absolute path, PATH hint at the end. Ollama needs sudo because it installs a system service, which OpenDive does not need.
2. **Per-user installers on Windows (Ollama, Goose).** No administrator rights, installs into the user profile.
3. **dmg drag-to-Applications on macOS, with the Open Anyway step written in the README (Pot).** Apple documents it: try to open, then System Settings > Privacy & Security > Open Anyway, then Open (source 26).
4. **Package-manager follow-ups after the direct download exists.** Warp, Pot, Goose, UI-TARS all have `brew install --cask`; Warp and Pot have winget IDs; Pot and Zed have AUR and Flathub entries. None of them started there.
5. **npx / pip / curl launchers for CLI-shaped tools.** Agent TARS CLI uses `npx @agent-tars/cli@latest` (source 1); self-operating-computer uses `pip install` (source 8); Open Interpreter and cua use scripts.
6. **First run asks for one thing.** Goose: local model or one provider. Ollama: nothing. Warp: sign-in skippable. UI-TARS (four manual fields) and cua (`auth login`) are the counter-examples.
7. **Checksums are rare in install scripts.** Neither Ollama's nor Zed's script verifies a hash. Spacedrive publishes `.sha256` files next to binaries and Agent S did in an earlier release. An installer that verifies a checksum would be ahead of the field.

## Target experience for OpenDive

### Linux (reference platform)

- **One-liner, no sudo:** `curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh`.
  - Download the AppImage and a `SHA256SUMS` file from the latest GitHub release; verify with `sha256sum -c` before installing; abort on mismatch.
  - Install to `~/.local/share/opendive/OpenDive.AppImage`, symlink or wrapper at `~/.local/bin/opendive`, `.desktop` file in `~/.local/share/applications/` with absolute `Exec` and `Icon`, icon in `~/.local/share/icons/`.
  - Print a PATH hint like Zed does. Support an uninstall flag and an update re-run.
  - Classic AppImages need FUSE 2 (`libfuse2t64` on Ubuntu 24.04), with `--appimage-extract-and-run` as the documented fallback (source 27). OpenDive's AppImage uses the newer static type2 runtime (checked with `--appimage-version`), which needs `/dev/fuse` and `fusermount3` instead of libfuse2; when they are missing the script unpacks the AppImage once and runs the unpacked copy, so FUSE is never a blocker.

What was built from this (see `install.sh` and docs/INSTALL.md): the one-liner above with SHA-256 verification against `SHA256SUMS.txt`, a glibc check, a check of the dozen system libraries the AppImage does not bundle (WebKitGTK and GTK are bundled) with the exact install command per distribution family, `--deb`, `--uninstall`, `--dry-run`; release notes with direct download links and the unsigned first-launch steps; `npx opendive` against the same assets.
- **`.deb`** for Debian/Ubuntu: `sudo apt install ./opendive_<version>_amd64.deb` (same shape as Goose, Pot, Warp). A signed apt repository is a later step.
- Do not require root for the default path; reserve sudo for the `.deb` only.

### macOS and Windows (experimental, unsigned)

- Direct downloads of `.dmg` and `.exe`/`.msi` from GitHub Releases, labelled experimental in the README.
- macOS steps to document verbatim: open the dmg, drag to Applications, try to open; then System Settings > Privacy & Security > scroll to "Open Anyway" > confirm Open (source 26). Fallback for "damaged" messages: `xattr -d com.apple.quarantine /Applications/OpenDive.app` (as Pot documents). Also grant Screen Recording and Accessibility.
- Windows: SmartScreen shows a warning for unrecognised downloaded installers (source 28). The click path "More info > Run anyway" is the commonly documented one, but the Microsoft page I fetched did not spell it out, so check the wording on a real machine before publishing. Tauri docs state that since 2024 an EV certificate no longer gives immediate SmartScreen reputation, so signing alone does not remove the warning on a new release (source 29). Smart App Control on Windows 11 can block unsigned apps entirely (source 29).
- Tauri documents that macOS distribution outside the App Store requires signing plus notarization (source 30); shipping unsigned is a known and documented trade-off, not a bug.

### `npx opendive`

- A thin npm package that downloads and launches the right release asset for the OS, verifies the checksum, caches it, and runs it. Precedent for npx launchers: Agent TARS CLI (Node 22+ required there, source 1). State the Node requirement clearly; this is a convenience path, not the primary one.

### Follow-up channels and what each requires

| Channel | What it requires | Current status of the rule |
|---|---|---|
| Homebrew cask in own tap | Repo named `homebrew-<name>`, casks in top-level `Casks/`; cask names must be globally unique (source 31). Tap-qualified casks must be explicitly trusted by the user (Homebrew 6.0.0, source 32). | Fine for an unsigned app, but the user is exposed to Gatekeeper |
| Official `homebrew/cask` | Notability (metrics are on the Package Acceptance Policy page, which I did not read; "hosting only binaries" is an exception to consider, source 33); app must pass Gatekeeper checks and must not require disabling Gatekeeper (source 33). | Homebrew 5.0.0 deprecated casks that are not codesigned and said Gatekeeper-failing casks in homebrew/cask would be disabled in September 2026; Homebrew 6.0.0 (2026-06-11) says that remains on track (source 32). Treat an unsigned/un-notarised cask as not acceptable in `homebrew/cask`. Use a tap. Whether the disable has already happened after 2026-09-01 is not verified. |
| winget | PR to `microsoft/winget-pkgs` with a manifest; installer URL must come directly from the publisher (no redirector), HTTPS, SHA256 matching, silent/non-interactive install, passes antivirus scans; installs/uninstalls for admin and non-admin (source 34). The page does not make signing mandatory; an installer that triggers Defender or AV false positives is rejected, which is a real risk for a screen/mouse-control app. | Feasible after a stable `.exe`/`.msi` exists; signing recommended |
| Flathub | Manifest at repo top level, runtime from Flathub, no network during build, metainfo file, minimal static permissions, XDG portals mandatory where one exists, "overly permissive configurations will not be accepted" (source 35). | Hard for a screen-control agent: it needs screen capture and synthetic input, which fit portals only partially. Not verified how reviewers treat `--device=all`/`--socket=x11` for such an app. Low priority. |
| AUR | A `PKGBUILD` (e.g. `opendive-bin` wrapping the release asset); community-maintained, no gatekeeping by a company. Precedent: Zed (`zed-preview-bin`), Pot (`pot-translation-bin`). | Cheap, can be done by any contributor |
| Snap | Not researched | not verified |

### First run

- Open the app (launcher, dock, Start menu), a short wizard, paste one API key (or choose a local Ollama model). No account, no sign-in, no telemetry prompt.
- Permissions are requested at the moment they are needed and explained: Screen Recording and Accessibility on macOS; on Linux, session type (X11 vs Wayland) detection with a clear message.
- Peers to beat: UI-TARS (four manual fields), cua (`auth login`), Claude Desktop and Warp (account/sign-in). Goose and Ollama (no account, local option) are the standard to match.

## Suggested order of work

1. `install.sh` + checksums + AppImage + `.desktop` (the Zed pattern). Highest impact, Linux is the reference platform.
2. `.deb` and a documented Windows/macOS direct-download section with the warning steps.
3. `npx opendive`.
4. Own Homebrew tap, AUR `-bin` package, winget manifest (once a stable installer exists).
5. Signing/notarization only if funds allow; it is the prerequisite for `homebrew/cask` and the one thing that removes the macOS/Windows warnings.

## Sources (all read 2026-12-20)

1. https://github.com/bytedance/UI-TARS-desktop (README; Agent TARS npx commands; archived note)
2. https://raw.githubusercontent.com/bytedance/UI-TARS-desktop/main/docs/quick-start.md
3. https://github.com/simular-ai/Agent-S (README)
4. https://github.com/simular-ai/Agent-S/releases (v0.3.21 and older notes)
5. https://github.com/openinterpreter/open-interpreter (README)
6. https://github.com/bytebot-ai/bytebot (README)
7. https://github.com/trycua/cua (README)
8. https://github.com/OthersideAI/self-operating-computer (README)
9. https://github.com/block/goose (README)
10. https://goose-docs.ai/docs/getting-started/installation
11. https://docs.ollama.com/linux
12. https://raw.githubusercontent.com/ollama/ollama/main/scripts/install.sh
13. https://docs.ollama.com/windows
14. https://ollama.com/download
15. https://docs.jan.ai/desktop/install/linux
16. https://lmstudio.ai/docs/app/system-requirements
17. https://zed.dev/docs/linux
18. https://zed.dev/install.sh
19. https://docs.warp.dev/getting-started/installation-and-setup
20. https://obsidian.md/download
21. https://cursor.com/download
22. https://github.com/spacedriveapp/spacedrive
23. https://github.com/pot-app/pot-desktop
24. https://support.claude.com/en/articles/10065433-installing-claude-desktop
25. https://help.openai.com/en/articles/9275200-using-the-chatgpt-macos-app
26. https://support.apple.com/en-us/102445
27. https://docs.appimage.org/user-guide/troubleshooting/fuse.html
28. https://learn.microsoft.com/en-us/windows/security/operating-system-security/virus-and-threat-protection/microsoft-defender-smartscreen/
29. https://v2.tauri.app/distribute/sign/windows/
30. https://v2.tauri.app/distribute/
31. https://docs.brew.sh/How-to-Create-and-Maintain-a-Tap
32. https://brew.sh/2026/06/11/homebrew-6.0.0/ (Homebrew 5.0.0 context via https://brew.sh/2025/11/12/homebrew-5.0.0, seen in search results only, page not fetched)
33. https://docs.brew.sh/Acceptable-Casks and https://docs.brew.sh/Deprecating-Disabling-and-Removing
34. https://learn.microsoft.com/en-us/windows/package-manager/package/repository
35. https://docs.flathub.org/docs/for-app-authors/requirements

Not verified in this pass: signing status of Goose, Jan, LM Studio, Obsidian, Cursor, Zed, Warp, UI-TARS and Ollama builds; first-run flows of LM Studio, Obsidian, Cursor, Zed, ChatGPT desktop; Snap requirements; the Homebrew Package Acceptance Policy notability metrics; whether Homebrew actually disabled Gatekeeper-failing casks on 2026-09-01.
