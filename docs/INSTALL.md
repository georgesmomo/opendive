# Installing OpenDive

> **Early preview.** No release has been published yet (no GitHub release, no npm package), so **[building from source](#building-from-source) is the only install path today**. The download, `.deb`, AppImage and npm sections describe how installation is meant to work once the first release is out. The app works end to end on Linux, tested with a scripted model and with the real OpenAI API; other cloud providers have not been tried with a real key yet (see the [status table](../README.md#status-early-preview)).
>
> macOS and Windows builds are experimental: they are built, installed and tested on GitHub's virtual machines ([PORTING.md](PORTING.md)) but have not been used on a real Mac or PC yet. Linux X11 is the reference platform; GNOME Wayland works with limits ([WAYLAND.md](WAYLAND.md)). A hand-testing guide in French: [TESTING.fr.md](TESTING.fr.md).

Contents: [Linux](#linux) · [macOS](#macos) · [Windows](#windows) · [npx opendive](#npx-opendive) · [package managers](#package-managers-planned) · [first run](#first-run) · [fully local](#running-fully-local) · [building from source](#building-from-source) · [uninstall and data](#uninstall-and-where-data-lives)

Every release has a `SHA256SUMS.txt`. Verify what you download:

```sh
sha256sum -c SHA256SUMS.txt --ignore-missing      # Linux
shasum -a 256 -c SHA256SUMS.txt --ignore-missing  # macOS
```

On Windows: `Get-FileHash .\OpenDive_..._x64-setup.exe` and compare with the line in `SHA256SUMS.txt`.

## Linux

Download from [GitHub Releases](https://github.com/georgesmomo/opendive/releases):

| File | Use it on |
|------|-----------|
| `OpenDive_<version>_amd64.deb` | Debian, Ubuntu and derivatives: `sudo apt install ./OpenDive_<version>_amd64.deb` |
| `OpenDive_<version>_amd64.AppImage` | Any other x86-64 distribution: `chmod +x OpenDive_*.AppImage && ./OpenDive_*.AppImage` |

Only x86-64 builds are produced for now. On ARM, build from source.

The `.deb` pulls in its dependencies. The AppImage needs FUSE 2 to start; if it complains, install `libfuse2` (Debian/Ubuntu: `libfuse2t64` on recent releases) or run it with `APPIMAGE_EXTRACT_AND_RUN=1 ./OpenDive_*.AppImage`.

### X11 (reference platform)

Works with no extra permission: OpenDive captures the screen and injects mouse and keyboard input through the X server. Needed at run time (installed by the `.deb`; install by hand for the AppImage if something is missing): WebKitGTK 4.1, GTK 3, `libxdo`, AT-SPI (`at-spi2-core`) for the accessibility tree, and an audio stack (ALSA, PulseAudio or PipeWire). The accessibility bus must be running; desktop environments start it by default.

If the accessibility tree is empty for an application, that application does not expose accessibility information (some Electron and Java apps need a flag or an environment variable). OpenDive then relies on screenshots alone for that window.

### GNOME Wayland (works with limits)

OpenDive controls a GNOME Wayland session through Mutter's RemoteDesktop and ScreenCast D-Bus interfaces, with **no permission dialog**. Requirements: a GNOME session whose Mutter provides those services (verified on Ubuntu 26.04) and PipeWire.

What you need to know before using it:

- **Primary monitor only**, and the screenshot is always the whole screen (panel included); there is no window list, so app allow/deny lists are best effort.
- GNOME shows its **"screen is being shared" indicator** while the agent works.
- OpenDive's **own global shortcuts do not fire over native Wayland windows**: bind a GNOME custom shortcut to `opendive --toggle` and another to `opendive --stop` (step by step in [WAYLAND.md](WAYLAND.md#keyboard-shortcuts-on-gnome-wayland)).
- **`Esc` `Esc` does not work while the agent acts**: click Stop or use the `--stop` shortcut.
- Characters your keyboard layout cannot type are pasted through the clipboard.

Everything else (how it works, the full list of limits, environment variables, how it is tested) is in **[WAYLAND.md](WAYLAND.md)**.

**Other Wayland compositors** (KDE Plasma, Sway, Hyprland, ...) are not supported yet; a backend on the xdg-desktop-portal interfaces is planned. Until then, log in to an **X11 session** where your distribution still offers one (KDE Plasma, Xfce, Cinnamon, i3; recent GNOME releases no longer ship an Xorg session), or start OpenDive with `OPENDIVE_NATIVE_BACKEND=x11` to control XWayland applications only. Report what works and what does not on your compositor in a GitHub issue: it directly guides the work.

### Dock, taskbar and Alt-Tab (Linux)

OpenDive behaves like a normal application: the panel appears in the dock / taskbar and in the Alt-Tab list with the OpenDive icon and name, can be minimised and restored from there, and a click on the dock icon brings it back. Two settings (Settings → Safety → Behaviour) change that: **Keep the panel on top** (default on: above other windows and on every workspace; off: a plain window that other windows can cover) and **Show in the dock and taskbar** (default on). The tray menu has the same "Always on top" checkbox plus Show OpenDive / Hide. On Windows and macOS a left click on the tray icon toggles the panel; on Linux the tray (AppIndicator) always opens its menu.

The shell links a window to its launcher by **window class**: every OpenDive window has the X11 class `opendive` (XWayland included, which is what OpenDive uses on Wayland sessions) and the Wayland app id `opendive` (with `OPENDIVE_BACKEND=wayland`). GNOME looks for an installed `opendive.desktop`, whose `StartupWMClass=opendive` repeats it. Without that file the dock shows a generic icon. How each way of running OpenDive gets the file:

| Way of running | Launcher |
|----------------|----------|
| `.deb` | Installed in `/usr/share/applications/opendive.desktop` with the icons in `/usr/share/icons/hicolor`. Nothing to do. |
| AppImage | On start OpenDive writes `~/.local/share/applications/opendive.desktop` (pointing at the AppImage, rewritten if you move it) and the icons into `~/.local/share/icons/hicolor`. Set `OPENDIVE_NO_DESKTOP_INTEGRATION=1` to prevent it; delete the file to undo it. The very first launch can still show a generic icon: the shell matches a window when it opens, so close and reopen OpenDive once. |
| Debug build from source | `scripts/run-debug.sh` installs the same user-level launcher (pointing at the debug binary) and icons before it starts, and refreshes them if the binary path changes. `scripts/run-debug.sh --install-desktop` only installs; `scripts/run-debug.sh --uninstall-desktop` removes what it installed. It never overwrites a launcher written by anything else. |

If the icon is still generic: check `xprop WM_CLASS` on the window (click it; expect `"opendive", "opendive"`), check that `~/.local/share/applications/opendive.desktop` or `/usr/share/applications/opendive.desktop` exists, and run `update-desktop-database ~/.local/share/applications`. The dock's "Quit" entry only closes the panel (OpenDive keeps running in the tray); use the tray menu's Quit.

## macOS

Download `OpenDive_<version>_aarch64.dmg` (Apple Silicon) or `OpenDive_<version>_x64.dmg` (Intel), open it, and drag OpenDive to Applications. The bundle declares macOS 12 or later; it has been tested only on macOS 15 (Intel) and macOS 26 (Apple silicon) virtual machines.

Release builds are signed and notarised only when the maintainers have configured an Apple Developer certificate; otherwise they carry an ad-hoc signature, which macOS does not trust. The first time, macOS says it cannot verify the app: open **System Settings > Privacy & Security**, scroll down and choose **Open Anyway** next to the OpenDive message, then confirm (since macOS 15 the old right-click > Open shortcut no longer bypasses this). If macOS says the app "is damaged", or as an alternative, from a terminal:

```sh
xattr -dr com.apple.quarantine /Applications/OpenDive.app
```

### Permissions

macOS asks the first time each capability is used. All three are required for full function; grant them in **System Settings > Privacy & Security**:

| Permission | Why | If missing |
|------------|-----|------------|
| **Screen Recording** | See the screen | The task stops with "Screen Recording permission missing" and the path of the setting. |
| **Accessibility** | Move the mouse, click, type, and read the accessibility tree | Clicks and typing fail with "Accessibility permission missing"; macOS also shows its own "would like to control this computer" dialog with an **Open System Settings** button. |
| **Microphone** | Voice input | macOS asks with OpenDive's explanation; if refused, voice does not work; text still does. |

After you enable Screen Recording or Accessibility, macOS may require you to **quit and reopen** OpenDive. Settings > Get started > Permissions shows the state of each one and opens the right pane. With an unsigned (ad-hoc) build, macOS may forget these permissions after an update: enable them again if OpenDive reports them missing.

## Windows

Download `OpenDive_<version>_x64-setup.exe` (installer) or the `.msi` (for managed deployment). Windows 10 or 11 with the WebView2 runtime (included in Windows 11 and up-to-date Windows 10; the installer fetches it if missing). The `.exe` installs for the current user in `%LOCALAPPDATA%\OpenDive` with a Start menu shortcut, no administrator rights needed; silent install: `OpenDive_<version>_x64-setup.exe /S`, silent uninstall: `%LOCALAPPDATA%\OpenDive\uninstall.exe /S`. The MSI supports `msiexec /i <file> /qn` and `msiexec /x <file> /qn`.

Release builds are signed only when the maintainers have configured a code-signing certificate. Unsigned installers trigger **Windows SmartScreen** ("Windows protected your PC"): choose **More info > Run anyway** after verifying the checksum.

Notes:

- **Elevated windows.** Windows does not let a normal program send input to a window running as administrator (UAC prompts, an admin PowerShell, Task Manager). OpenDive can see them in a screenshot but its clicks will not reach them. Running OpenDive as administrator lifts this but also gives the agent administrator power: only do it deliberately.
- **Secure desktop.** UAC prompts and the lock screen are on a separate desktop that no screenshot or input tool reaches. This is by design.
- **Microphone.** Allow it in **Settings > Privacy & security > Microphone** (including "Let desktop apps access your microphone").

## npx opendive

If you have Node.js 18 or newer:

```sh
npx opendive              # download (first time), verify and start
npm install -g opendive   # or keep an `opendive` command around
opendive --help
```

The package is a launcher with **zero dependencies and no install script**: nothing is downloaded when you `npm install` it. On first run it picks the build for your OS, downloads it from GitHub Releases into a per-user cache, **verifies its SHA-256 against the release's `SHA256SUMS.txt`**, and starts it detached from your terminal. Later runs start immediately.

| Command | Does |
|---------|------|
| `opendive [args]` | Install if needed, then start the app, passing `args` to it. |
| `opendive --version` | Launcher version and whether the app is installed. |
| `opendive --update` | Install the latest release and exit. |
| `opendive --path` | Print the path of the installed app. |
| `opendive --install-only` | Download and verify without starting. |
| `opendive --uninstall-cache` | Delete the downloaded app. Settings and data are untouched. |

The launcher version matches the app version it installs, so `npx opendive@latest` runs the newest release. Environment variables: `OPENDIVE_VERSION` (install a specific version, or `latest`), `OPENDIVE_CACHE_DIR`, `OPENDIVE_DOWNLOAD_BASE` (a mirror holding `SHA256SUMS.txt` and the assets), `GITHUB_TOKEN` (raises the GitHub API limit used by `--update`).

Cache locations: `~/.cache/opendive` (Linux), `~/Library/Caches/opendive` (macOS), `%LOCALAPPDATA%\opendive\Cache` (Windows).

Platform notes: Linux runs the AppImage (x64 only); macOS unpacks the app into the cache and runs it from there; Windows runs the installer silently into the cache folder. The macOS and Windows paths are untested.

If you are offline or behind a proxy that Node does not use, the launcher says so; download the installer manually instead. If it reports a **checksum mismatch**, it deletes the download and runs nothing: retry, and open an issue if it persists.

## Package managers (planned)

Not available yet; tracked in the [roadmap](ROADMAP.md): Homebrew (cask) for macOS, winget for Windows, Flathub for Linux. This page will list the exact commands once they exist.

## First run

On the very first launch the panel says "Connect a model to get started"; click **Set up**, or send any message, and the settings open on the **Get started** wizard (Welcome, Provider, Key, Test, Models, Permissions, Shortcuts, Done). You can skip any step and come back later.

The interface starts in **English** whatever your system's language. The first line of the Welcome step has a
**"Language · Langue"** list (each language written in its own name, e.g. "Français"): pick yours there before
reading on, or later in Settings → General. The change applies at once to the panel, Settings, the overlay and the
tray menu. The language you *speak* is separate: by default it is your desktop's language (Settings → Voice →
Spoken language → "System language").

1. **Pick a provider.** Choose OpenAI, Anthropic, Google, DeepSeek, OpenRouter, Ollama, or any OpenAI-compatible endpoint. See [PROVIDERS.md](PROVIDERS.md).
2. **Paste an API key.** It is stored in your operating system's keychain, never in the settings file. If no keychain is reachable, it goes to an owner-only file instead (see [where data lives](#uninstall-and-where-data-lives)). Local providers need no key.
3. **Test the connection.** OpenDive checks that the endpoint answers and the key works, and lists the models the provider offers.
4. **Choose models per role.** Orchestrator first (needs tool calling). Add a vision model if your orchestrator cannot read images (a text-only model such as DeepSeek needs one). Or apply a ready-made profile (economy, quality, fast, local) and adjust.
5. **Permissions.** On macOS, grant Screen Recording, Accessibility and Microphone when asked (see above; seen on CI virtual machines, not yet on a real Mac). On GNOME Wayland no dialog is needed; on X11 nothing is needed.
6. **Set your shortcut.** Defaults: `Ctrl+Space` toggles the panel, `Ctrl+Shift+Space` is push-to-talk, `Ctrl+Shift+Escape` stops. On Windows, Stop is `Ctrl+Alt+Escape` (Windows keeps `Ctrl+Shift+Escape` for the Task Manager); on macOS the panel is `Option+Space` (`Control+Space` switches the input source) and push-to-talk and Stop use the Control key. A shortcut you saved is never changed. Double `Esc` also stops a running task. On GNOME Wayland, bind custom shortcuts to `opendive --toggle` and `opendive --stop` ([WAYLAND.md](WAYLAND.md#keyboard-shortcuts-on-gnome-wayland)).
7. **Speech (optional).** In Settings → Voice choose speech-to-text and text-to-speech, cloud or on-device (download the local models there), and a trigger: push-to-talk (default), hands-free, or a wake phrase you can edit (default "hey dive"). Check the microphone level meter first.
8. **Try Ask or Guide mode first.** They never act on their own, so they are a safe way to see how OpenDive reads your screen.

## Running fully local

Nothing has to leave your machine: use a local model server for the LLM and on-device speech models.

1. Install [Ollama](https://ollama.com/download) (or [LM Studio](https://lmstudio.ai)) and pull a model that supports **tool calling**, and a **vision** model if the first cannot read images. The presets suggest, as examples only: `qwen3:8b` or `gpt-oss:20b` (orchestrator), `qwen3-vl:8b` or `gemma3:12b` (vision), `qwen3:4b` (fast).
2. In OpenDive, add the **Ollama (local)** provider (base URL `http://localhost:11434/v1`, no key), test the connection, and assign it to the orchestrator and vision roles. The **100 % local** profile is a starting point. (If your Ollama listens on another port, change the base URL.)
3. For voice, Settings → Voice → **On-device models**: download **Whisper base** (speech-to-text, about 160 MB; `tiny` and `small` are also offered), **Supertonic 3** (text-to-speech, about 130 MB, 31 languages including English and French) and **Silero VAD** (voice detection, under 1 MB). Leave the speech-to-text and text-to-speech roles empty on the Models page to use these on-device engines. Models live in the `models/` folder of the app data folder and are downloaded once, resumable and checksum-verified; nothing is bundled in the installer. There are no OS voices, and no echo cancellation (use headphones if you speak while it talks).
4. Check the result in [PRIVACY.md](PRIVACY.md#staying-fully-offline).

The offline speech round trip (text-to-speech, voice detection, speech-to-text) is verified in English and French. A complete offline session driven by a real local LLM has **not** been verified. Local models are slower and less capable at computer use than frontier cloud models; expect to test several. A GPU helps a lot.

## Building from source

Prerequisites: Node.js 22+, Rust stable (1.94 or newer: the workspace `rust-version` is 1.94), and on Linux the system packages listed in [scripts/README.md](../scripts/README.md) (WebKitGTK 4.1, GTK 3, AT-SPI, ALSA, PipeWire, X11 and Wayland development libraries, `libxdo`, and so on; the same file has a **no-sudo setup** that unpacks the `-dev` packages into your home directory for machines where you cannot `apt install`). Then:

```sh
git clone https://github.com/georgesmomo/opendive.git && cd opendive
npm ci
source scripts/dev-env.sh                                         # cargo on PATH, CARGO_TARGET_DIR=~/.cache/opendive/target
npm run tauri -w @opendive/desktop -- build --debug --no-bundle   # debug binary with the UI embedded
"$CARGO_TARGET_DIR/debug/opendive"                                # run it (about 150 MB; logs go to the terminal)
npm run dev                                                       # or: development build with hot reload
scripts/bundle.sh                                                 # or: release build + .deb + AppImage (about 8 minutes cold)
```

`scripts/bundle.sh` writes to `$CARGO_TARGET_DIR/release/bundle/{deb,appimage}/`. The AppImage is about 90 MB and the `.deb` about 6 MB. On macOS and Windows, `npm run tauri -w @opendive/desktop -- build` is the equivalent (dmg and app; NSIS `.exe` and MSI); the [Cross-OS validation](../.github/workflows/cross-os.yml) workflow builds and tests them on GitHub's runners (about 17 MB for the dmg, 12 MB for the `.exe`, 17 MB for the MSI).

Test suites: `npm test`, `npm run typecheck`, `cargo test --workspace`, and the end-to-end suites `scripts/e2e.sh` (real app, headless X11), `scripts/wayland-e2e.sh` (real app, headless GNOME Wayland) and `scripts/selftest.sh` (native bridge self-test). See [CONTRIBUTING.md](../CONTRIBUTING.md) and [e2e/README.md](../e2e/README.md).

## Uninstall and where data lives

**Uninstall:** Linux `.deb`: `sudo apt remove opendive`; AppImage: delete the file; macOS: drag OpenDive from Applications to the Bin; Windows: Settings > Apps > Installed apps. If you used the npm launcher: `opendive --uninstall-cache`, then `npm rm -g opendive` if installed globally.

**What OpenDive stores on your machine**

The app folders are named after the app identifier, `dev.opendive.app`. On Linux:

| What | Where (Linux) |
|------|---------------|
| API keys | Your OS keychain, under the service name `OpenDive` (Secret Service on Linux, Keychain on macOS, Credential Manager on Windows). **Fallback**: when no keychain is reachable, `~/.config/dev.opendive.app/secrets.json`, created with owner-only permissions (0600). It is **plain text protected only by file permissions, not encrypted**. The choice is remembered in `~/.config/dev.opendive.app/secrets-backend` so keys never silently move between the two. |
| Settings (no keys) | `~/.local/share/dev.opendive.app/settings.json` (`{"settings": {...}}`) |
| Skills you create or import | `~/.config/dev.opendive.app/skills/` (built-in skills ship with the app) |
| History, audit log, usage and cost | `~/.local/share/dev.opendive.app/history.sqlite3` (SQLite, plus `-wal` and `-shm` files while the app runs) |
| Downloaded speech models | `~/.local/share/dev.opendive.app/models/` |
| Window position | `~/.config/dev.opendive.app/window-state.json` |
| Logs | `~/.local/share/dev.opendive.app/logs/opendive.log` (5 MB, 3 rotated files; path shown in Settings → About), also on standard error. More detail with `OPENDIVE_LOG=debug` (`error`, `warn`, `info` (default), `debug`). |

Elsewhere (seen on the CI virtual machines): `~/Library/Application Support/dev.opendive.app` on macOS, `%APPDATA%\dev.opendive.app` on Windows (the log file in `%LOCALAPPDATA%\dev.opendive.app\logs`). `OPENDIVE_SECRETS=file` or `keychain` forces the key storage backend.

Uninstalling does not delete these. To remove everything, delete those folders and the `OpenDive` entries from your keychain. To get a clean first run, delete the two folders (see [TESTING.fr.md](TESTING.fr.md#repartir-dun-premier-lancement-propre)).
