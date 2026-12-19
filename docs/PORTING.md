# Porting and validation: Windows and macOS

## Status (2026-12-18)

OpenDive is developed on Linux. Since December 2026 the Windows and macOS builds are **built, unit-tested, started
and driven on GitHub-hosted runners** by the [Cross-OS validation](../.github/workflows/cross-os.yml) workflow. That
is real evidence, but on virtual machines: no real microphone, speaker, second monitor, Retina display or human in
front of the screen. What follows is exactly what those runs show, and what they cannot show.

| | Windows Server 2025, x64 (Windows 11 code base) | macOS 26.7, Apple silicon | macOS 15.8, Intel |
|---|---|---|---|
| Runner label | `windows-latest` | `macos-latest` | `macos-15-intel` |
| Workspace compiles (`cargo check --all-targets`) | yes | yes | yes |
| Rust unit tests (`cargo test --workspace`) | pass | pass | pass (one timing-sensitive audio test fails about one run in two, open issue 6) |
| TypeScript tests (`npm test`) | pass | pass | pass |
| Release build + installers | NSIS `.exe` (12 MB) and MSI (17 MB) | `.app` and `.dmg` (17 MB), ad-hoc signed | `.app` and `.dmg` (20 MB), ad-hoc signed |
| Native self-test (24 checks) | 24 of 24, built and installed copies, in every run since the start-up fix | 24 of 24 (built and installed copies, last run); the focus hand-back fails in about half of the runs (open issue 1) | installed copy 24 of 24 (last run); built copy 23 of 24 (open issue 1) |
| End-to-end task (mock model clicks and types into a text window) | pass (ASCII and accented text exact) | pass (ASCII and accented text exact) | pass (one run saw a false "user took over" on the first click, open issue 2) |
| Installer installs, app runs from the installed copy, uninstalls | pass (NSIS silent per user, MSI silent) | pass (dmg, copy to /Applications) | pass |
| Behaviour without permissions (started like a user, through Launch Services) | no permission needed | clear errors, macOS permission dialogs appear | same |

The run ids, artifact names and per-check details are in [Evidence](#evidence) below.

**Verdict.** The code paths are proven to work on the runners. Windows and macOS downloads can be published as
**experimental and unsigned** once the open items below are understood. They are not ready to be presented as
supported: nobody has used them on a real computer yet.

## How it is tested

`.github/workflows/cross-os.yml` (manual: Actions > Cross-OS validation > Run workflow):

1. **check** (Windows, macOS arm64, macOS Intel): `cargo check --workspace --all-targets`, `cargo test --workspace`,
   `npm test`.
2. **app**: release build with installers (`npm run tauri -w @opendive/desktop -- build`; per-OS bundle targets come
   from `tauri.windows.conf.json` and `tauri.macos.conf.json`), sizes and SHA-256 of each installer, then on the
   runner's own desktop session:
   - `e2e/cross-os/selftest.py`: the native self-test (`OPENDIVE_SELFTEST`, the same `selftest.ts` checks as
     `scripts/selftest.sh` on Linux) with a plain text target window (`e2e/cross-os/target_window.py`, Tk). The
     script answers the app's requests with real input (global shortcut press, click on the panel), checks that the
     text typed by the app arrived in the target window byte for byte, and tests the second-instance CLI flags.
   - `e2e/cross-os/e2e_task.py`: one end-to-end task with the scripted mock model
     (`e2e/handlers/cross-os-typing.ts`): the task is typed into the panel like a user would, the "model" clicks the
     target window and types an ASCII line, Enter, and an accented line; the result is read from the target window.
3. **linux**: debug build and `scripts/selftest.sh` in the X11 sandbox, for comparison.
4. **install** (a fresh runner per OS): Windows: NSIS silent install (`/S`, per user), self-test of the installed
   copy, silent uninstall, then MSI (`msiexec /qn`) install, launch, uninstall. macOS: mount the dmg, copy the app to
   `/Applications`, record `codesign` and Gatekeeper (`spctl`) verdicts, self-test of the installed copy, then start
   it through Launch Services (`open`, like a double-click) with and without a task to record what a user sees
   before granting permissions, then remove it.

Every run uploads `installers-<os>`, `evidence-app-<os>` and `evidence-install-<os>` artifacts (self-test JSON,
`summary.json` with every check, app logs, screenshots). A check that cannot run is reported "not run", never "pass".

The desktop driver used by the scripts (`e2e/cross-os/desk.py`) is test tooling only: user32 `SendInput` on
Windows, Quartz `CGEvent` and System Events on macOS.

### What the macOS runners allow

GitHub's macOS images are built with SIP disabled (`csrutil status` in the run log) and their system TCC database is
pre-filled by the image itself ([`configure-tccdb-macos.sh`](https://github.com/actions/runner-images/blob/main/images/macos/scripts/build/configure-tccdb-macos.sh)):
`/bin/bash`, the runner agent and `osascript` hold Screen Recording, Accessibility, PostEvent and Microphone. A
program started from a workflow step is a child of those processes, so macOS attributes its requests to them and
grants them. **We do not modify the TCC database ourselves.** This is a CI-only property of the runner image; a
user's Mac never behaves like this.

To see what a user sees, the install job also starts the app through Launch Services (`open`): the app is then its
own responsible process and holds no permission. That run shows:

- `system.permissions`: Screen Recording denied, Accessibility denied, Microphone unknown;
- capture and input fail with a readable error that names the pane, for example "Screen Recording permission
  missing: System Settings > Privacy & Security > Screen & System Audio Recording, enable OpenDive, then restart it";
- macOS shows its own dialogs: "OpenDive would like to control this computer using accessibility features" with
  **Open System Settings**, and "OpenDive would like to access the Microphone" with the usage text from
  `Info.plist`;
- in the panel, a failed task shows the error card with **Try again** and **Open settings**; that button opens
  OpenDive's own Settings, not the macOS pane. The per-permission **Open settings** buttons of Settings > Get started
  > Permissions open the right macOS pane (checked by `system.open-permission-settings`: System Settings opens on
  "Screen & System Audio Recording").

## Defects found and fixed by these runs

| Where | Defect | Fix |
|---|---|---|
| `apps/desktop/src-tauri/src/lib.rs` | **Windows: the app aborted at start** (`state() called before manage() for WindowsState`, exit `0xC0000409`). On Windows the windows of `tauri.conf.json` are created and their events delivered before `setup` runs. | The window state is managed by the builder, before any window exists. |
| `apps/desktop/src-tauri/Info.plist` (new) | macOS terminates an app that opens the microphone without `NSMicrophoneUsageDescription`. | Usage strings for the microphone and Apple events; the dialog now shows the text. |
| `apps/desktop/src-tauri/tauri.{macos,windows}.conf.json` (new), `Entitlements.plist` (new) | Bundle targets were Linux only (`deb`, `appimage`). | dmg + app on macOS, NSIS + MSI on Windows; entitlements (microphone, Apple events) for a future signed build. |
| `cross-os.yml`, `release.yml` | The macOS bundle was only linker-signed, not sealed (`code has no resources but signature indicates they must be present`): a downloaded copy is reported as damaged. | Ad-hoc signature (`APPLE_SIGNING_IDENTITY=-`) when no Apple certificate is configured. |
| `crates/od-screen/src/native/macos.rs` | macOS window list dropped OpenDive's own always-on-top panel (floating layer), unlike Linux and Windows. | Own floating windows are listed, but never reported as the focused window. |
| `crates/od-input/src/apps/desktop.rs` | Desktop-file ids were built with `/` only: wrong on Windows (unit test failed). | Path components joined with `-`. |
| `npm/opendive/src/paths.js` | Cache directory used the host's path separator for another target OS (unit test failed on Windows). | `path.win32` / `path.posix` per target. |
| `apps/desktop/src/lib/build-info.test.ts` | Racy test, failed about one run in two on every OS. | Wait for the hook's own load before publishing the native answer. |
| `focus.rs`, `native/idle.rs`, `shortcuts.rs` | Warnings in Linux-only code on Windows / macOS. | Platform gates. |

## Open issues

1. **macOS focus hand-back (intermittent).** After a click on the panel, giving the focus back to the previous
   window (`focus.restore-previous`) failed in about half of the macOS runs, on both runners: OpenDive asks macOS to
   activate the previous app, macOS reports that app as focused, yet the panel keeps the keyboard, so text typed
   right after goes to the panel. The focused app is now read from the accessibility server instead of
   `NSWorkspace` (more reliable off the main thread), and the log says what happened (`od-input: focus …`), but the
   failure still occurred after that change. In the end-to-end task the model clicks the target first, which always
   worked. Needs a real Mac (cooperative activation since macOS 14; the target in CI is a Tk window, which may
   behave differently from native apps). Validation checklist items 3 and 5.
2. **macOS: a false "user took over" on the first click** (one run, Intel): the scripted model answers instantly, so
   the agent's first click came a few milliseconds after the Enter key that submitted the task, and the keyboard
   idle-time check took that key for the user. A real model takes a second or more. Checklist item 9.
3. **Windows: the default "Stop the agent" shortcut cannot be registered.** It is `Ctrl+Shift+Escape`, which Windows
   keeps for the Task Manager; the panel says "These shortcuts could not be registered: stop". Needs a different
   default on Windows. On macOS the default `Ctrl+Space` is macOS's own "previous input source" shortcut.
4. **Windows: OpenDive stays excluded from screen captures after a task.** `WDA_EXCLUDEFROMCAPTURE` works (the panel
   is absent from the runner's screenshots once the agent has captured the screen), and it stays on after the task:
   the user's own screen sharing would not show OpenDive until it restarts. Checklist item 8.
5. **macOS: the microphone permission dialog appears at the first task**, before the user used voice. To check on a
   real Mac. The permission error card in the panel opens OpenDive's Settings; a direct link to the macOS pane
   would save a step.
6. `od-audio` test `playback_through_memory_sink_idle_stop_and_speaking_flag` fails about one run in two on the
   Intel macOS runner: 544 samples (about 11 ms) still play after `stop_playback`, the test allows none past the
   first 10 ms block. Harmless for users (barge-in a few milliseconds slower), but the test or the stop path should
   be looked at.
7. Windows runners have no audio device at all (`audio.devices` lists nothing): audio is not exercised there.
8. For comparison, the Linux self-test in the X11 sandbox on `ubuntu-24.04` failed once in three runs:
   `input.type-into-xterm` stopped after 29 of 33 characters because the keyboard focus moved to another window
   (the safety check that aborts typing did its job; what took the focus is not known).

## What only a person with real hardware can check

The runners have a virtual display (1024 x 768 on Windows and macOS arm64, 1920 x 1080 on Intel), a null or
virtual audio device, no camera, one monitor and nobody at the keyboard. Not proven, and not provable there:

- **Audio:** a real microphone (capture levels, push-to-talk, conversation mode, barge-in), real speakers, the
  offline speech models (download and round trip). The runners only prove that devices are listed.
- **Displays:** Retina (scale 2), mixed scales, several monitors, monitors left of or above the main one, Windows
  at 125 % / 150 %. All runs were at scale 1 on one display.
- **Real permission flow on macOS:** granting Screen Recording and Accessibility in System Settings, the restart
  macOS asks for, and that grants survive an update (ad-hoc signatures change on every build, and macOS may then
  forget the grant).
- **First launch of a downloaded build:** Gatekeeper ("cannot be verified", System Settings > Privacy & Security >
  Open Anyway; the Control-click bypass is gone since macOS 15) and Windows SmartScreen ("Windows protected your
  PC", More info > Run anyway). The runners install from artifacts, which carry no quarantine flag.
- **Windows 10 and 11 desktop editions:** the runner is Windows Server 2025 (same code base as Windows 11, but no
  Store apps, a different default shell setup, and a non-default "Test Mode").
- **Windows specifics:** AZERTY and other layouts, typing into consoles and Store apps, elevated (administrator)
  windows, the low-level hooks' latency, Teams / Zoom sharing (OpenDive windows are excluded from capture).
- **Long use:** CPU and memory over hours, sleep / wake, launch at login, tray menu, auto-update.

## Distribution: signing and warnings

Unsigned builds work but warn:

- **macOS.** An unsigned or ad-hoc signed app downloaded from the web is blocked at first launch; the user must go
  to System Settings > Privacy & Security > **Open Anyway** (macOS 15 removed the Control-click shortcut). To avoid
  it: an Apple Developer Program membership (99 USD per year), a Developer ID Application certificate, hardened
  runtime (already set by Tauri when signing) and notarisation. `release.yml` already accepts the secrets
  (`APPLE_CERTIFICATE`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`).
  A stable signing identity also keeps the user's Screen Recording / Accessibility grants across updates.
- **Windows.** SmartScreen warns for files without reputation, signed or not; since 2024 an EV certificate no
  longer removes the warning by itself, reputation builds with downloads. Options: an OV certificate (about 200 to
  450 USD per year, key on a hardware token or a cloud HSM since June 2023), Azure Artifact Signing (formerly
  Trusted Signing, from 9.99 USD per month; organisations in a list of countries, individuals in the US and Canada
  only), or the SignPath Foundation (free for open-source projects, on approval). `release.yml` accepts a `.pfx`
  (`WINDOWS_CERTIFICATE`); Azure signing would use Tauri's `signCommand`.
- The NSIS and MSI installers download the WebView2 runtime if missing (`downloadBootstrapper`); Windows 10 (since
  April 2018) and Windows 11 already have it.
- MSI versions must be numeric: a pre-release tag such as `v0.4.0-rc.1` needs a WiX version override.

Sources: [Apple Developer Program](https://developer.apple.com/programs/whats-included/),
[Gatekeeper in macOS Sequoia](https://developer.apple.com/news/?id=saqachfa),
[Tauri macOS signing](https://v2.tauri.app/distribute/sign/macos/),
[Tauri Windows signing](https://v2.tauri.app/distribute/sign/windows/),
[SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation),
[Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart),
[CA/B Forum code signing requirements](https://cabforum.org/working-groups/code-signing/requirements/),
[SignPath Foundation](https://signpath.org/terms),
[Tauri Windows installer](https://v2.tauri.app/distribute/windows-installer/).

## Other ways to test

- **Docker: no.** Windows containers need a Windows host kernel and have no interactive desktop; macOS has no
  container at all. Projects such as `dockur/windows` or `Docker-OSX` run a full virtual machine inside a container;
  for macOS that breaks Apple's licence on non-Apple hardware.
- **Windows VM on Linux (KVM):** possible with the free Windows 11 Enterprise evaluation (90 days, ISO), QEMU with
  OVMF (UEFI, Secure Boot), `swtpm` (TPM 2.0) and the virtio-win drivers; 4 GB RAM and 64 GB disk minimum. Gives an
  interactive desktop you can watch, still no real hardware.
- **macOS:** only on Apple hardware (the licence allows up to two macOS VMs on a Mac you own). Without a Mac: a cloud
  Mac (AWS EC2 Mac or Scaleway, billed for at least 24 hours, from about 20 USD a day; MacStadium from about
  150 USD a month).
- **Volunteers:** the "Platform or provider test report" issue form; a report with the self-test JSON of a real
  Windows PC or Mac is worth more than any runner.

## Building and self-test

Prerequisites: Rust 1.94 or newer, Node 22. Windows: Visual Studio Build Tools (C++). macOS: Xcode command line
tools.

```sh
npm ci
npm run tauri -w @opendive/desktop -- build            # release build and installers
npm run tauri -w @opendive/desktop -- build --debug --no-bundle
```

Native self-test: start the app with `OPENDIVE_SELFTEST=<output.json>` set. The app writes per-check pass/fail
results as JSON to that path and exits. With Python 3 (plus `pillow`, and `pyobjc-framework-Quartz` on macOS) the
complete run is `python e2e/cross-os/selftest.py <path to opendive executable> <out dir>`. **It drives the mouse and
keyboard of the computer it runs on for about a minute.**

## Implemented per OS

### Windows

- Screen: displays in physical pixels with scale factor. Capture of the primary screen, all screens, one display, or the active window (multi-monitor regions are stitched). Window list front to back with lower-cased exe name. OpenDive's own windows are excluded from capture with `WDA_EXCLUDEFROMCAPTURE`.
- Input: `SetCursorPos` and `SendInput`. Clicks honour swapped buttons. Two-axis scroll. Key combos go through virtual keys resolved on the current layout (`VkKeyScanW`). Unicode text via `KEYEVENTF_UNICODE`. Keyboard and mouse takeover detection through low-level hooks.
- Focus: `SetForegroundWindow`, with `AttachThreadInput` as fallback. App launch from Start-menu shortcuts through `ShellExecuteW`.
- No permission prompt. Input into elevated (administrator) windows is blocked unless OpenDive runs elevated.

### macOS

- Screen: pixels with one desktop-wide scale factor (the main display's). Capture through `xcap` (`CGWindowListCreateImage`). Window list of normal windows (plus OpenDive's own floating panel), with system UI filtered out. Returns a `PermissionDenied` error when Screen Recording is not granted. Own windows rely on the Tauri layer's content protection.
- Input: `CGEvent` pointer events with click count and modifier flags. Keys and Unicode text through `enigo`. Every injection checks `AXIsProcessTrusted()`. Keyboard takeover is detected from hardware key-down idle time. Keys absent from Mac keyboards (PrintScreen, Menu, NumLock, ScrollLock, Pause, F21 to F24) return an `Unsupported` error.
- Focus: activates the owning app (`NSRunningApplication`, fallback `open -a`). App launch scans `.app` bundles, then falls back to `open -a`.
- Permissions required: Screen Recording, Accessibility, Microphone.

## Validation checklist (ordered by risk)

Items marked "runner" were exercised on GitHub-hosted runners (single display, scale 1); they still need a real
machine.

1. [ ] **macOS capture API.** `CGWindowListCreateImage` is obsolete from the macOS 15 SDK. Runner: capture works on macOS 15 and 26 (non-black images of the right size) with the build's SDK. Still to check: re-prompting for Screen Recording on every launch, and that content-protected OpenDive windows are absent from captures. If it breaks, the fallback is ScreenCaptureKit.
2. [ ] **macOS keyboard thread safety.** enigo's layout lookup for characters runs off the main thread and may crash or assert on macOS 14+. Runner: ASCII and accented text typed with no crash on macOS 15 and 26. Still to check: combos such as cmd+c during a task.
3. [ ] **Windows focus.** Runner: the hand-back to the previous window passed in every Windows run. Test foreground-lock behaviour when focusing another window. Test the "give focus back to the previous window" path after submitting a task from the panel. Look for focus stolen by the wrong window or left on OpenDive.
4. [ ] **macOS Retina and mixed-scale displays.** Test click accuracy and capture alignment, including displays placed left of or above the main display. Click a known target on each display and verify it lands.
5. [ ] **macOS focus.** Runner: the hand-back to the previous window fails intermittently (open issue 1). Check that the frontmost application is reported correctly when queried from a background thread, and app activation on macOS 14+.
6. [ ] **Windows low-level hooks.** Measure input latency. Confirm there are no false "user took control" pauses caused by the agent's own injected events.
7. [ ] **Windows DPI.** Confirm per-monitor DPI awareness v2 is really active (check the reported scale factors). Test at 125 % and 150 % scaling with a monitor at negative coordinates.
8. [ ] **Windows capture exclusion.** Runner: GDI capture honours `WDA_EXCLUDEFROMCAPTURE` (the panel disappears from screenshots), and the exclusion stays on after the task (open issue 4). Known side effect: OpenDive windows are also hidden from the user's own Teams or Zoom screen sharing. Record this as expected behaviour or file a fix.
9. [ ] **Text and key combos.** On Windows, test combos on an AZERTY layout and Unicode typing in consoles and Store apps. On macOS, check modifier flags on cmd+click and drags. Confirm that the agent's own keystrokes are not reported as user takeover.
10. [ ] **Window lists and launching.** Test Start-menu shortcut launching and App Paths names on Windows. Test the system-UI filter on macOS. On both, measure the cost of polling the window list every 400 ms (CPU usage, stutter in the UI).
11. [ ] **Accessibility tree.** Runner: UI Automation snapshot of a Tk window on Windows (156 nodes); AX snapshot of a Tk window and of OpenDive's own window on macOS, and "not available" without the Accessibility permission. Still to do: a browser and native apps, on both systems; bounds must be screen pixels: click the centre of a reported button and verify it lands.
12. [ ] **Audio.** Runner: device listing only. Test microphone capture, playback, and barge-in through cpal. Test the local model download and a full offline speech round trip.
13. [ ] **Shell.** Runner: global shortcut press and release (Windows, macOS), second-instance flags (`--hide`, `--toggle`, `--show`, `--settings`), transparent always-on-top panel, overlay, keychain (macOS Keychain, Windows Credential Manager), NSIS / MSI / dmg installers. Still to check:
    - tray menu
    - click-through overlay over other apps
    - launch at login
    - auto-start of the first-run onboarding

## Evidence

Runs of the Cross-OS validation workflow on the `porting/ci` branch (artifacts are kept 14 days):

| Run | What it showed |
|---|---|
| [50400245627](https://github.com/georgesmomo/opendive/actions/runs/50400245627) | First compile anywhere: the whole workspace compiles on Windows, macOS arm64 and Intel; unit tests pass on both macOS; two unit tests fail on Windows (fixed). |
| [50403843106](https://github.com/georgesmomo/opendive/actions/runs/50403843106) | First release builds and installers on all three. macOS arm64: self-test 22 of 24, end-to-end task passes. Windows: NSIS installs and uninstalls, but the app aborts at start (fixed). macOS through Launch Services: permissions denied, readable errors, macOS's Accessibility dialog. |
| [50407819310](https://github.com/georgesmomo/opendive/actions/runs/50407819310) | macOS arm64 installed copy: self-test 24 of 24; a task without permissions shows the error card and macOS's Microphone dialog with OpenDive's text. macOS Intel: 23 of 24. |
| [50411875261](https://github.com/georgesmomo/opendive/actions/runs/50411875261) | Windows: self-test 24 of 24 (built and installed copies), NSIS and MSI silent install, launch and uninstall. macOS Intel: self-test 24 of 24 and end-to-end task pass. Linux X11 sandbox: 23 pass, 1 skipped (no settings pane in the sandbox). |
| [50415312791](https://github.com/georgesmomo/opendive/actions/runs/50415312791) | All three compile-and-test jobs green. Windows: self-test 24 of 24 and end-to-end task pass, installed copy 24 of 24. macOS: end-to-end task passes on both; installed copies 23 of 24 on both (the shortcut check, missed because of the test script's timing, fixed). |
| [50417854657](https://github.com/georgesmomo/opendive/actions/runs/50417854657) | All three compile-and-test jobs green. Windows: self-test 24 of 24 and end-to-end task pass. macOS: end-to-end task passes on both; self-test 23 of 24 on Apple silicon (open issue 1) and 22 of 24 on Intel (System Settings and the shortcut press too slow for the test script on that runner). Linux sandbox: open issue 8. |

Artifacts per run: `installers-<os>` (the installers), `evidence-app-<os>` (`runner.txt`, `installers.txt` with sizes
and SHA-256, `codesign.txt` on macOS, `selftest/` and `e2e/` with `summary.json`, `report.json`, logs and
screenshots), `evidence-install-<os>` (`install.txt`, the installed copy's self-test, macOS Launch Services runs).

**Last run on the branch head**, [50421470721](https://github.com/georgesmomo/opendive/actions/runs/50421470721): 9 of
10 jobs green. Compile and unit tests green on all three; Linux sandbox self-test green; Windows built copy 24 of 24
and end-to-end task pass; macOS Apple silicon built copy 24 of 24 and end-to-end task pass; installed copies 24 of 24
on Windows (NSIS, then MSI install / launch / uninstall), macOS Apple silicon and macOS Intel. The one red job: macOS
Intel built copy 23 of 24 (focus hand-back, open issue 1), its end-to-end task passed. Installer sizes in that run:
Windows `OpenDive_0.3.0_x64-setup.exe` 12.2 MB, `OpenDive_0.3.0_x64_en-US.msi` 16.9 MB; macOS
`OpenDive_0.3.0_aarch64.dmg` 17.3 MB, `OpenDive_0.3.0_x64.dmg` 19.8 MB (SHA-256 in each `installers.txt`; these CI
builds are test artifacts, not releases).

## Reporting results

Open an issue with the "Platform or provider test report" form, or include:

- OS name and exact version (for example Windows 11 23H2, macOS 15.x)
- architecture (x86_64 or aarch64)
- display setup: number of displays, scaling factor of each, and their relative positions
- the self-test JSON produced with `OPENDIVE_SELFTEST`
- the app log from stderr
- the checklist items you ran, marked pass, fail, or not tested, with one line of detail per failure

Attach the self-test JSON and the log as files. Do not paste secrets or keychain contents into the issue.
