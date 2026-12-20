# Installing OpenDive

> **Early preview.** Linux (X11) is the reference platform; GNOME Wayland works with limits ([WAYLAND.md](WAYLAND.md)). macOS and Windows builds are **experimental**: they are built, installed and tested on GitHub's virtual machines ([PORTING.md](PORTING.md)) but nobody has used them on a real Mac or PC yet, and they are unsigned. The commands below download from [GitHub Releases](https://github.com/georgesmomo/opendive/releases): they work once a release is published there. Until then, or on an unsupported system, [build from source](#building-from-source). A hand-testing guide in French: [TESTING.fr.md](TESTING.fr.md).

Contents: [Linux](#linux) · [macOS](#macos) · [Windows](#windows) · [npx opendive](#npx-opendive) · [package managers](#package-managers-planned) · [first run](#first-run) · [update](#updating) · [uninstall and data](#uninstall-and-where-data-lives) · [troubleshooting](#troubleshooting) · [fully local](#running-fully-local) · [building from source](#building-from-source)

## Linux

### One line, no sudo (recommended)

```sh
curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh | sh
```

Then start **OpenDive** from your applications menu, or type `opendive`. Requirements: x86-64, glibc 2.39 or newer (Ubuntu 24.04+, Debian 13+, Fedora 40+, current Arch Linux, openSUSE Tumbleweed; Linux Mint 22+, Pop!_OS 24.04+ and other derivatives of those). No build tools, no Node.js, no administrator rights.

What the script does, step by step (read it first if you like: [install.sh](../install.sh); it is wrapped in a function, so a cut download runs nothing):

1. Detects the CPU, the distribution family (Debian/Ubuntu, Fedora/RHEL, Arch, openSUSE) and the glibc version, and stops with a clear message on an unsupported system (ARM, musl, glibc older than 2.39, macOS, Windows).
2. Downloads `SHA256SUMS.txt` of the latest published release (or of `--version X`), then the AppImage it lists, and **verifies its SHA-256**. On a mismatch it deletes the file and installs nothing.
3. Installs it in your home folder (below), with a launcher command and a menu entry with the OpenDive icon. The menu entry has `StartupWMClass=opendive`, so the dock and Alt-Tab show the OpenDive icon.
4. Starts `opendive --version` to check that every library loads. If a system library is missing, it prints the exact command for your distribution (for example `sudo apt install libpipewire-0.3-0t64 shared-mime-info` on Ubuntu 24.04) and exits with code 6; install it and run the script again.

| Installed file | What it is |
|---|---|
| `~/.local/share/opendive/opendive.AppImage` | The app (about 110 MB). With FUSE unavailable: `~/.local/share/opendive/opendive.AppDir/` instead, the unpacked AppImage (about 300 MB). |
| `~/.local/share/opendive/install-info` | Installed version, file name, SHA-256, mode, date (plain `key=value` text). |
| `~/.local/bin/opendive` | The `opendive` command (a three-line shell script that starts the app). |
| `~/.local/share/applications/opendive.desktop` | The menu / dock entry, with the translations shipped in the AppImage. |
| `~/.local/share/icons/hicolor/<size>/apps/opendive.png` | The icon, 16 to 512 px. |

`XDG_DATA_HOME` and `XDG_BIN_HOME` move these if you set them. If `~/.local/bin` is not in your `PATH`, the script says so and gives the line to add to `~/.profile`.

**Ubuntu 22.04, Debian 12 and other systems with glibc older than 2.39** get a clear refusal (exit code 3) pointing to [building from source](#building-from-source). The release is built on Ubuntu 24.04 because the GNOME Wayland screen-capture code uses the `pipewire` 0.10 Rust crate, which does not compile against Ubuntu 22.04's PipeWire 0.3.48 headers. Lowering the floor is possible but not done: either build the Linux bundle in an Ubuntu 22.04 (or Debian 12) container with newer PipeWire development headers (the app would still load the host's `libpipewire-0.3.so.0`, so every symbol it uses must exist in those old PipeWire versions: to be checked), or build a second, X11-only "compat" AppImage without the `gnome-wayland` feature of `od-screen` (no PipeWire at all).

**FUSE.** An AppImage normally mounts itself with FUSE. OpenDive's AppImage uses the current AppImage runtime, which needs `/dev/fuse` and the `fusermount3` command (package `fuse3`), not the old `libfuse2`. When they are missing (containers, some minimal installs), the script unpacks the AppImage once and runs the unpacked copy: same app, no FUSE needed, more disk space. `--extract` forces that mode.

**What the AppImage bundles.** WebKitGTK, GTK 3, the tray library and their dependencies are inside the AppImage. It takes about twenty common libraries from the system, the ones every graphical desktop has: Mesa / libglvnd (GL, EGL, GBM, DRM), fontconfig, FreeType, HarfBuzz, FriBidi, X11 / XCB, Wayland client, ALSA, PipeWire, expat, zlib, libstdc++, plus the MIME database (`shared-mime-info`, without which GTK cannot load its own icons). The script checks them and names the packages to install for your distribution when one is missing (on Ubuntu 24.04+ and Debian 13+ with the `t64` package names apt expects).

**Fonts.** For the Chinese, Japanese, Korean, Hindi and Arabic interfaces you need fonts covering those scripts. The script mentions it if none is found (for example `sudo apt install fonts-noto-cjk fonts-noto-core`); English and the European languages need nothing extra.

Options (`curl ... | sh -s -- <options>`, or download the script and run `sh install.sh <options>`):

| Option | Does |
|---|---|
| `--version 0.5.1` | Install that release instead of the latest one. |
| `--deb` | Install the `.deb` with apt instead (Debian, Ubuntu and derivatives). **Needs administrator rights**: the script says so and asks before running `sudo apt-get install`. |
| `--uninstall` | Remove what the script installed; asks before deleting your settings. Add `--purge` (delete them) or `--keep-data` (keep them) to skip the question. |
| `--extract` | Never use FUSE: unpack the AppImage and run the unpacked copy. |
| `--no-desktop` | No menu entry or icons. |
| `--dry-run` | Show what would happen; only `SHA256SUMS.txt` is downloaded. |
| `--help` | Usage, options, exit codes. |

Exit codes: `0` done, `1` error, `2` bad option, `3` unsupported system, `4` download failed or no published release, `5` checksum mismatch, `6` installed but a system library is missing (the advice is printed). Environment: `OPENDIVE_VERSION` (same as `--version`), `OPENDIVE_DOWNLOAD_BASE` (a URL or a local folder holding `SHA256SUMS.txt` and the files: a mirror, or a draft release fetched with `gh release download`), `NO_COLOR`.

### Packages and direct downloads

Every release on [GitHub Releases](https://github.com/georgesmomo/opendive/releases) has these files (X is the version):

| File | Use it on |
|------|-----------|
| `opendive_X_amd64.AppImage` | Any x86-64 distribution with glibc 2.39+: `chmod +x opendive_*.AppImage && ./opendive_*.AppImage`. Started by hand this way, it adds its own menu entry under `~/.local/share/applications` the first time. |
| `opendive_X_amd64.deb` | Debian 13+, Ubuntu 24.04+ and derivatives: `sudo apt install ./opendive_X_amd64.deb` (pulls in its dependencies), or `install.sh --deb`. |
| `opendive-X-1.x86_64.rpm` | Fedora 40+, openSUSE Tumbleweed: `sudo dnf install ./opendive-*.rpm`. Built by the same pipeline but **not tested yet**. |

Verify what you download: `sha256sum -c SHA256SUMS.txt --ignore-missing`.

Only x86-64 builds exist for now; on ARM, build from source.

### X11 (reference platform)

Works with no extra permission: OpenDive captures the screen and injects mouse and keyboard input through the X server. Also needed at run time, present on every desktop: AT-SPI (`at-spi2-core`) for the accessibility tree, and an audio stack (PipeWire, PulseAudio or ALSA). The accessibility bus must be running; desktop environments start it by default.

If the accessibility tree is empty for an application, that application does not expose accessibility information (some Electron and Java apps need a flag or an environment variable). OpenDive then relies on screenshots alone for that window.

### GNOME Wayland (works with limits)

OpenDive controls a GNOME Wayland session through Mutter's RemoteDesktop and ScreenCast D-Bus interfaces, with **no permission dialog**. Requirements: a GNOME session whose Mutter provides those services (verified on Ubuntu 26.04) and PipeWire.

What you need to know before using it:

- **Primary monitor only**, and the screenshot is always the whole screen (panel included); there is no window list, so app allow/deny lists are best effort.
- GNOME shows its **"screen is being shared" indicator** while the agent works.
- OpenDive's **own global shortcuts do not fire over native Wayland windows**: bind a GNOME custom shortcut to `opendive --toggle` and another to `opendive --stop` (step by step in [WAYLAND.md](WAYLAND.md#keyboard-shortcuts-on-gnome-wayland)). Settings → Shortcuts can create them for you; they call the `opendive` command installed by `install.sh`.
- **`Esc` `Esc` does not work while the agent acts**: click Stop or use the `--stop` shortcut.
- Characters your keyboard layout cannot type are pasted through the clipboard.

Everything else (how it works, the full list of limits, environment variables, how it is tested) is in **[WAYLAND.md](WAYLAND.md)**.

**Other Wayland compositors** (KDE Plasma, Sway, Hyprland, ...) are not supported yet; a backend on the xdg-desktop-portal interfaces is planned. Until then, log in to an **X11 session** where your distribution still offers one (KDE Plasma, Xfce, Cinnamon, i3; recent GNOME releases no longer ship an Xorg session), or start OpenDive with `OPENDIVE_NATIVE_BACKEND=x11` to control XWayland applications only. Report what works and what does not on your compositor in a GitHub issue: it directly guides the work.

### Dock, taskbar and Alt-Tab (Linux)

OpenDive behaves like a normal application: the panel appears in the dock / taskbar and in the Alt-Tab list with the OpenDive icon and name, can be minimised and restored from there, and a click on the dock icon brings it back. Two settings (Settings → Safety → Behaviour) change that: **Keep the panel on top** (default on: above other windows and on every workspace; off: a plain window that other windows can cover) and **Show in the dock and taskbar** (default on). The tray menu has the same "Always on top" checkbox plus Show OpenDive / Hide. On Windows and macOS a left click on the tray icon toggles the panel; on Linux the tray (AppIndicator) always opens its menu.

The shell links a window to its launcher by **window class**: every OpenDive window has the X11 class `opendive` (XWayland included, which is what OpenDive uses on Wayland sessions) and the Wayland app id `opendive` (with `OPENDIVE_BACKEND=wayland`). GNOME looks for an installed `opendive.desktop`, whose `StartupWMClass=opendive` repeats it. Without that file the dock shows a generic icon. How each way of running OpenDive gets the file:

| Way of running | Launcher |
|----------------|----------|
| `install.sh` | `~/.local/share/applications/opendive.desktop` (marked `X-OpenDive-Managed=install`, `Exec=` the `~/.local/bin/opendive` command) and the icons in `~/.local/share/icons/hicolor`. Removed by `--uninstall`. |
| `.deb` / `.rpm` | Installed in `/usr/share/applications/opendive.desktop` with the icons in `/usr/share/icons/hicolor`. Nothing to do. |
| AppImage started by hand | On start OpenDive writes `~/.local/share/applications/opendive.desktop` (pointing at the AppImage, rewritten if you move it) and the icons into `~/.local/share/icons/hicolor`. Set `OPENDIVE_NO_DESKTOP_INTEGRATION=1` to prevent it; delete the file to undo it. It never replaces an entry written by `install.sh` or by the development script. |
| Debug build from source | `scripts/run-debug.sh` installs the same user-level launcher (pointing at the debug binary) and icons before it starts, and refreshes them if the binary path changes. `scripts/run-debug.sh --install-desktop` only installs; `scripts/run-debug.sh --uninstall-desktop` removes what it installed. It never overwrites a launcher written by anything else, and `install.sh` leaves it alone too. |

The very first launch can still show a generic icon: the shell matches a window when it opens, so close and reopen OpenDive once. The dock's "Quit" entry only closes the panel (OpenDive keeps running in the tray); use the tray menu's Quit.

## macOS

**Experimental, unsigned.** Download `OpenDive_X_aarch64.dmg` (Apple silicon: M1 and later) or `OpenDive_X_x64.dmg` (Intel) from [GitHub Releases](https://github.com/georgesmomo/opendive/releases), open it, and drag OpenDive to Applications. The bundle declares macOS 12 or later; it has been tested only on macOS 15 (Intel) and macOS 26 (Apple silicon) virtual machines. Check the download with `shasum -a 256 -c SHA256SUMS.txt --ignore-missing`.

The builds carry an ad-hoc signature, not an Apple Developer ID, and are not notarised (signing and notarisation need a paid Apple Developer account; the release workflow already supports it once one is configured). The first time, macOS says it cannot verify the app:

1. Double-click OpenDive in Applications; macOS refuses and shows a message. Close it.
2. Open **System Settings > Privacy & Security**, scroll down to the message about OpenDive, click **Open Anyway**, and confirm with your password. (Since macOS 15 the old right-click > Open shortcut no longer bypasses this.)
3. If macOS says the app "is damaged" instead, or as an alternative to steps 1-2, from a terminal:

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

**Experimental, unsigned.** Download `OpenDive_X_x64-setup.exe` (recommended: installs for the current user in `%LOCALAPPDATA%\OpenDive` with a Start menu shortcut, no administrator rights) or `OpenDive_X_x64_en-US.msi` (for managed deployment, per machine) from [GitHub Releases](https://github.com/georgesmomo/opendive/releases). Windows 10 or 11 with the WebView2 runtime (included in Windows 11 and up-to-date Windows 10; the installer fetches it if missing). Check the download in PowerShell: `Get-FileHash .\OpenDive_X_x64-setup.exe` and compare with the line in `SHA256SUMS.txt`.

The installers are not code-signed, so **Windows SmartScreen** shows "Windows protected your PC" the first time: click **More info**, then **Run anyway**. (Wording seen in Windows 10 and 11 documentation; not yet checked on a real PC with these builds.) Windows 11 *Smart App Control*, when it is on, can block unsigned apps entirely; it would have to be turned off, which cannot be undone without resetting Windows, so wait for a signed build in that case.

Silent install: `OpenDive_X_x64-setup.exe /S`, silent uninstall: `%LOCALAPPDATA%\OpenDive\uninstall.exe /S`. The MSI supports `msiexec /i <file> /qn` and `msiexec /x <file> /qn`.

Notes:

- **Elevated windows.** Windows does not let a normal program send input to a window running as administrator (UAC prompts, an admin PowerShell, Task Manager). OpenDive can see them in a screenshot but its clicks will not reach them. Running OpenDive as administrator lifts this but also gives the agent administrator power: only do it deliberately.
- **Secure desktop.** UAC prompts and the lock screen are on a separate desktop that no screenshot or input tool reaches. This is by design.
- **Microphone.** Allow it in **Settings > Privacy & security > Microphone** (including "Let desktop apps access your microphone").

## npx opendive

If you have Node.js 18 or newer, on any of the three systems:

```sh
npx opendive              # download (first time), verify and start
npm install -g opendive   # or keep an `opendive` command around
opendive --help
```

**Not published on npm yet** (the maintainers publish it after the first release); until then the command fails with "not found". The package is a launcher with **zero dependencies and no install script**: nothing is downloaded when you `npm install` it. On first run it picks the build for your OS from the release's `SHA256SUMS.txt` (Linux: the AppImage; macOS: the `.app.tar.gz` of your CPU; Windows: the `-setup.exe`, run silently), downloads it from GitHub Releases into a per-user cache, **verifies its SHA-256**, and starts it detached from your terminal. Later runs start immediately.

| Command | Does |
|---------|------|
| `opendive [args]` | Install if needed, then start the app, passing `args` to it. |
| `opendive --version` | Launcher version and whether the app is installed. |
| `opendive --update` | Install the latest release and exit. |
| `opendive --path` | Print the path of the installed app. |
| `opendive --install-only` | Download and verify without starting. |
| `opendive --uninstall-cache` | Delete the downloaded app. Settings and data are untouched. |

The launcher version matches the app version it installs, so `npx opendive@latest` runs the newest release. Environment variables: `OPENDIVE_VERSION` (install a specific version, or `latest`), `OPENDIVE_CACHE_DIR`, `OPENDIVE_DOWNLOAD_BASE` (a mirror holding `SHA256SUMS.txt` and the assets), `GITHUB_TOKEN` (raises the GitHub API limit used by `--update`).

Cache locations: `~/.cache/opendive` (Linux), `~/Library/Caches/opendive` (macOS), `%LOCALAPPDATA%\opendive\Cache` (Windows). On Linux the npm launcher adds no menu entry (the AppImage adds its own on first start); `install.sh` is the better choice there. The macOS and Windows paths of the launcher are untested.

If you are offline or behind a proxy that Node does not use, the launcher says so; download the installer manually instead. If it reports a **checksum mismatch**, it deletes the download and runs nothing: retry, and open an issue if it persists.

## Package managers (planned)

Not available yet ([roadmap](ROADMAP.md)). What each needs, so contributors can pick one up:

| Channel | Needs |
|---|---|
| Homebrew (macOS) | A tap of the project (`georgesmomo/homebrew-opendive`, a `Casks/opendive.rb` pointing at the two dmg files with their SHA-256). The official `homebrew/cask` no longer accepts apps that fail Gatekeeper, so it waits for a signed and notarised build. |
| winget (Windows) | A manifest pull request to `microsoft/winget-pkgs` pointing at the `-setup.exe` (silent install with `/S` already works). Signing is not mandatory, but an unsigned screen-control app risks antivirus rejections in their validation; better after code signing. |
| AUR (Arch) | An `opendive-bin` `PKGBUILD` wrapping the AppImage or the `.deb` contents. Community-maintained; anyone can do it. |
| Flathub | A manifest with sandbox permissions; screen capture and synthetic input fit the portals only partly, so this is the hardest one. |
| apt / dnf repositories | A signed repository (key management) so that updates come with system updates. |

## First run

1. Open OpenDive (menu, dock, Start menu or `opendive`). The panel says "Connect a model to get started": click **Set up** (or send any message). The **Get started** wizard opens.
2. Pick a provider and **paste one API key** (OpenAI, Anthropic, Google, OpenRouter, Mistral, DeepSeek… [PROVIDERS.md](PROVIDERS.md)), or choose Ollama / LM Studio (local, no key). The key goes to your system keychain.
3. **Test** — the wizard checks the key, lists the provider's models and fills in recommended models for each role. You can click through the remaining steps (models, permissions, shortcuts); all have working defaults and can be changed later in Settings.

No account, no sign-up, no telemetry. On macOS grant Screen Recording, Accessibility and Microphone when asked; on X11 and GNOME Wayland no permission is needed.

Details of each step:

- **Language.** The interface starts in **English** whatever your system's language. The first line of the Welcome step has a **"Language · Langue"** list (each language written in its own name, e.g. "Français"): pick yours there, or later in Settings → General. The language you *speak* is separate: by default it is your desktop's language (Settings → Voice → Spoken language → "System language").
- **Key storage.** The key is stored in your operating system's keychain, never in the settings file. If no keychain is reachable, it goes to an owner-only file instead (see [where data lives](#uninstall-and-where-data-lives)).
- **Models per role.** Orchestrator first (needs tool calling). Add a vision model if your orchestrator cannot read images (a text-only model such as DeepSeek needs one). Or apply a ready-made profile (Economy, Quality, Fast, 100 % local) and adjust.
- **Shortcuts.** Defaults: `Ctrl+Space` toggles the panel, `Ctrl+Shift+Space` is push-to-talk, `Ctrl+Shift+Escape` stops. On Windows, Stop is `Ctrl+Alt+Escape` (Windows keeps `Ctrl+Shift+Escape` for the Task Manager); on macOS the panel is `Option+Space` (`Control+Space` switches the input source) and push-to-talk and Stop use the Control key. A shortcut you saved is never changed. Double `Esc` also stops a running task. On GNOME Wayland, bind custom shortcuts to `opendive --toggle` and `opendive --stop` ([WAYLAND.md](WAYLAND.md#keyboard-shortcuts-on-gnome-wayland)).
- **Speech (optional).** In Settings → Voice choose speech-to-text and text-to-speech, cloud or on-device (download the local models there), and a trigger: push-to-talk (default), hands-free, or a wake phrase you can edit (default "hey dive"). Check the microphone level meter first.
- **Try Ask or Guide mode first.** They never act on their own, so they are a safe way to see how OpenDive reads your screen.

## Updating

OpenDive does not check for updates by itself (it makes no network call you did not configure). To update:

| Installed with | Update |
|---|---|
| `install.sh` | Run the same `curl ... | sh` command again. It replaces the app in place if a newer release exists, and only refreshes the launcher and menu entry otherwise. Quit OpenDive (tray menu → Quit) and start it again afterwards. |
| `.deb` / `.rpm` | Download the new file and install it the same way (`sudo apt install ./opendive_X_amd64.deb`). |
| AppImage by hand | Replace the file. |
| macOS | Drag the new OpenDive over the old one in Applications (permissions may need to be granted again with an unsigned build). |
| Windows | Run the new `-setup.exe`; it upgrades in place. |
| npm launcher | `opendive --update`, or `npx opendive@latest`. |

Your settings, keys, history and skills are kept. After an update the panel shows "OpenDive was updated to X" once, and Settings → About has the release notes.

## Uninstall and where data lives

**Uninstall:**

| Installed with | Uninstall |
|---|---|
| `install.sh` | `curl -fsSL https://raw.githubusercontent.com/georgesmomo/opendive/main/install.sh \| sh -s -- --uninstall` removes the app, the `opendive` command, the menu entry and the icons, then asks whether to delete your settings and data too (`--purge` / `--keep-data` to answer in advance). |
| `.deb` | `sudo apt remove opendive` |
| `.rpm` | `sudo dnf remove opendive` |
| AppImage by hand | Delete the file, and `~/.local/share/applications/opendive.desktop` if you want. |
| macOS | Drag OpenDive from Applications to the Bin. |
| Windows | Settings > Apps > Installed apps > OpenDive > Uninstall. |
| npm launcher | `opendive --uninstall-cache`, then `npm rm -g opendive` if installed globally. |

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

Uninstalling with a package manager or by deleting the app does not delete these (`install.sh --uninstall --purge` does, on Linux). To remove everything by hand, delete those folders and the `OpenDive` entries from your keychain. To get a clean first run, delete the two folders (see [TESTING.fr.md](TESTING.fr.md#repartir-dun-premier-lancement-propre)).

## Troubleshooting

| Symptom | What to do |
|---|---|
| `install.sh`: "no published OpenDive release was found yet" | No release is public yet (draft releases cannot be downloaded). [Build from source](#building-from-source), or wait for the first release. |
| `install.sh`: "glibc X; the OpenDive build needs 2.39" | Your distribution is older than Ubuntu 24.04 / Debian 13 / Fedora 40. Upgrade, or build from source. |
| `install.sh`: "Missing system libraries" (exit 6) | Run the printed command (it names the packages of your distribution), then run the installer again. |
| `install.sh`: "checksum mismatch" (exit 5) | The download was damaged or altered; nothing was installed. Retry; if it persists, open an issue. |
| `opendive: command not found` after installing | `~/.local/bin` is not in your `PATH`: add `export PATH="$HOME/.local/bin:$PATH"` to `~/.profile`, log out and in, or run `~/.local/bin/opendive`. |
| AppImage started by hand: "Cannot mount AppImage" / FUSE error | Install `fuse3` (`sudo apt install fuse3`, `sudo dnf install fuse3`, `sudo pacman -S fuse3`), or run it with `--appimage-extract-and-run`, or use `install.sh` (it falls back to an unpacked copy). |
| Nothing appears when started | OpenDive starts hidden in the tray the first time only if asked to; press `Ctrl+Space` (`Option+Space` on macOS) or click the tray icon. Look at the log file (above) or start it from a terminal (`opendive`) to see errors. |
| Generic icon in the dock | Close and reopen OpenDive once; check `~/.local/share/applications/opendive.desktop` exists and `xprop WM_CLASS` on the panel says `"opendive", "opendive"`. |
| Squares instead of Chinese/Japanese/Korean/Hindi/Arabic text | Install Noto fonts (`fonts-noto-cjk fonts-noto-core` on Debian/Ubuntu, `google-noto-sans-cjk-fonts` on Fedora, `noto-fonts-cjk` on Arch). |
| macOS: "cannot verify", "is damaged" | See [macOS](#macos): Open Anyway, or `xattr -dr com.apple.quarantine /Applications/OpenDive.app`. |
| Windows: "Windows protected your PC" | **More info > Run anyway**, after checking the SHA-256. |
| Clicks do nothing on macOS | Accessibility permission (above); quit and reopen after granting it. |

Still stuck: [SUPPORT.md](../SUPPORT.md), with the first lines of the log and `opendive --version`.

## Running fully local

Nothing has to leave your machine: use a local model server for the LLM and on-device speech models.

1. Install [Ollama](https://ollama.com/download) (or [LM Studio](https://lmstudio.ai)) and pull a model that supports **tool calling**, and a **vision** model if the first cannot read images. The presets suggest, as examples only: `qwen3:8b` or `gpt-oss:20b` (orchestrator), `qwen3-vl:8b` or `gemma3:12b` (vision), `qwen3:4b` (fast).
2. In OpenDive, add the **Ollama (local)** provider (base URL `http://localhost:11434/v1`, no key), test the connection, and assign it to the orchestrator and vision roles. The **100 % local** profile is a starting point. (If your Ollama listens on another port, change the base URL.)
3. For voice, Settings → Voice → **On-device models**: download **Whisper base** (speech-to-text, about 160 MB; `tiny` and `small` are also offered), **Supertonic 3** (text-to-speech, about 130 MB, 31 languages including English and French) and **Silero VAD** (voice detection, under 1 MB). Leave the speech-to-text and text-to-speech roles empty on the Models page to use these on-device engines. Models live in the `models/` folder of the app data folder and are downloaded once, resumable and checksum-verified; nothing is bundled in the installer. There are no OS voices, and no echo cancellation (use headphones if you speak while it talks).
4. Check the result in [PRIVACY.md](PRIVACY.md#staying-fully-offline).

The offline speech round trip (text-to-speech, voice detection, speech-to-text) is verified in English and French. A complete offline session driven by a real local LLM has **not** been verified. Local models are slower and less capable at computer use than frontier cloud models; expect to test several. A GPU helps a lot.

## Building from source

For contributors, unsupported systems (ARM, older glibc) and anyone who wants to read the code first.

Prerequisites: Node.js 22+, Rust stable (1.94 or newer: the workspace `rust-version` is 1.94), and on Linux the system packages listed in [scripts/README.md](../scripts/README.md) (WebKitGTK 4.1, GTK 3, AT-SPI, ALSA, PipeWire 1.0+, X11 and Wayland development libraries, `libxdo`, and so on; the same file has a **no-sudo setup** that unpacks the `-dev` packages into your home directory for machines where you cannot `apt install`). Then:

```sh
git clone https://github.com/georgesmomo/opendive.git && cd opendive
npm ci
source scripts/dev-env.sh                                         # cargo on PATH, CARGO_TARGET_DIR=~/.cache/opendive/target
npm run tauri -w @opendive/desktop -- build --debug --no-bundle   # debug binary with the UI embedded
scripts/run-debug.sh                                              # start it (adds a launcher so the dock shows the icon)
npm run dev                                                       # or: development build with hot reload
scripts/bundle.sh                                                 # or: release build + .deb + AppImage (about 8 minutes cold)
```

`scripts/bundle.sh` writes to `$CARGO_TARGET_DIR/release/bundle/{deb,appimage}/`. The AppImage is about 110 MB and the `.deb` about 27 MB. A locally built AppImage needs the glibc of the machine it was built on or newer; release builds are made on Ubuntu 24.04 for that reason. On macOS and Windows, `npm run tauri -w @opendive/desktop -- build` is the equivalent (dmg and app; NSIS `.exe` and MSI); the [Cross-OS validation](../.github/workflows/cross-os.yml) workflow builds and tests them on GitHub's runners (about 18-20 MB for the dmg, 12 MB for the `.exe`, 17 MB for the MSI).

Test suites: `npm test`, `npm run typecheck`, `cargo test --workspace`, and the end-to-end suites `scripts/e2e.sh` (real app, headless X11), `scripts/wayland-e2e.sh` (real app, headless GNOME Wayland) and `scripts/selftest.sh` (native bridge self-test). `scripts/test-install-sh.sh <folder>` tests `install.sh` in a throw-away home folder against release files. See [CONTRIBUTING.md](../CONTRIBUTING.md) and [e2e/README.md](../e2e/README.md).
