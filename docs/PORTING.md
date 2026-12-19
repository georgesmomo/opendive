# Porting and validation: Windows and macOS

## Status (0.4.0, 2026-12-19)

OpenDive is developed on Linux. Since December 2026 the Windows and macOS builds are **built, unit-tested, started
and driven on GitHub-hosted runners** by the [Cross-OS validation](../.github/workflows/cross-os.yml) workflow. That
is real evidence, but on virtual machines: no real microphone, speaker, second monitor, Retina display or human in
front of the screen. What follows is exactly what those runs show, and what they cannot show.

The table is the 0.4.0 code (release 0.4.0 merged with the porting work, plus the per-OS default shortcuts and the
shortcut freeze fix), run [50468911862](https://github.com/georgesmomo/opendive/actions/runs/50468911862) on commit
`c09525e`: **all 10 jobs green**, as was [50457169917](https://github.com/georgesmomo/opendive/actions/runs/50457169917)
before the freeze fix. Two green runs do not make the intermittent macOS items below solved.

| | Windows Server 2025, x64 (Windows 11 code base) | macOS 26.7, Apple silicon | macOS 15.8, Intel |
|---|---|---|---|
| Runner label | `windows-latest` | `macos-latest` | `macos-15-intel` |
| Workspace compiles (`cargo check --all-targets`), 0.4.0 code included | yes | yes | yes |
| Rust unit tests (`cargo test --workspace`) | pass | pass | pass (one timing-sensitive audio test failed about one run in two on 0.3.0, open issue 6; passed this run) |
| TypeScript tests (`npm test`) | pass | pass | pass |
| Release build + installers | NSIS `.exe` (12.2 MB) and MSI (16.9 MB) | `.app` and `.dmg` (17.3 MB), ad-hoc signed | `.app` and `.dmg` (19.8 MB), ad-hoc signed |
| Native self-test (25 checks) | 25 of 25, built and installed copies | 25 of 25, built and installed copies | 25 of 25, built and installed copies |
| Default shortcuts of the system register, real press of Stop received (`system.default-shortcuts`) | pass (`Ctrl+Space`, `Ctrl+Shift+Space`, `Ctrl+Alt+Escape`) | pass (`Alt+Space`, `Ctrl+Shift+Space`, `Ctrl+Shift+Escape`) | pass (same as Apple silicon) |
| End-to-end task (mock model clicks and types into a text window) | pass (ASCII and accented text exact) | pass (text exact; in run 50457169917 the model's first click was refused as "user took over", open issue 2; not in 50468911862) | pass (text exact) |
| Installer installs, app runs from the installed copy, uninstalls | pass (NSIS silent per user, MSI silent) | pass (dmg, copy to /Applications) | pass |
| Behaviour without permissions (started like a user, through Launch Services) | no permission needed | clear errors, macOS permission dialogs appear | same |

### Default shortcuts per system

The first runs showed that two of the Linux defaults cannot work elsewhere, so the defaults now depend on the system
(`defaultShortcuts` in `packages/core/src/settings/defaults.ts`; the system is read from the webview's user agent).
A saved shortcut is never changed: only a missing field takes the system's default.

| | Show / hide the panel | Push-to-talk | Stop the agent |
|---|---|---|---|
| Linux | `Ctrl+Space` | `Ctrl+Shift+Space` | `Ctrl+Shift+Escape` |
| Windows | `Ctrl+Space` | `Ctrl+Shift+Space` | `Ctrl+Alt+Escape` |
| macOS | `Option+Space` (`Alt+Space`) | `Control+Shift+Space` | `Control+Shift+Escape` |

Why: Windows reserves `Ctrl+Shift+Esc` (Task Manager), `Ctrl+Esc` (Start) and `Alt+Esc`; `Ctrl+Alt+Esc` is not in
its list. macOS uses `Control+Space` / `Control+Option+Space` (input sources), `Command+Space` (Spotlight),
`Option+Command+Space`, `Control+Command+Space` (Character Viewer) and, from macOS 27 with Siri AI,
`Shift+Command+Space`; `Option+Space` is not a system shortcut (it types a non-breaking space in text fields, which
the global shortcut then takes). Sources: [Keyboard shortcuts in Windows](https://support.microsoft.com/en-us/windows/keyboard-shortcuts-in-windows-dcc61a57-8ff0-cffe-9796-cb9706c75eec),
[Mac keyboard shortcuts](https://support.apple.com/en-us/102650). Proof: `system.default-shortcuts` passes on the
built and installed copies of every system in runs 50457169917, 50464829322, 50467054327 and 50468911862 (also on macOS started through Launch Services, without
any permission). On Windows only the press of Stop was received, not its release; the check needs the press only.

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
| `apps/desktop/src-tauri/src/shortcuts.rs` (Linux X11 / XWayland, product bug older than this work) | **The app froze for good** when a global shortcut was pressed or released while the shortcuts were registered again: the plugin's `unregister_all` holds its shortcut-map lock while it waits for the X11 hotkey thread, and that thread delivers the key event through a handler that takes the same lock. Found by the local `scripts/selftest.sh` hanging after `system.default-shortcuts` (its Stop release arrived during the reset); reproduced every time with a harness that keeps pressing the shortcut. | Unregister the shortcuts one by one (`unregister` waits without holding the lock). Every self-test check now also has a 45 s deadline. |
| `focus.rs`, `native/idle.rs`, `shortcuts.rs` | Warnings in Linux-only code on Windows / macOS. | Platform gates. |
| `packages/core/src/settings/defaults.ts` | **Windows: the default Stop shortcut `Ctrl+Shift+Escape` could never be registered** (Task Manager); macOS: the default panel shortcut `Ctrl+Space` is the input-source switch. | Per-OS defaults (see above), self-test check `system.default-shortcuts`. |
| `selftest.ts` (`system.open-permission-settings`), `e2e/cross-os/selftest.py` | The check slept a fixed 8 s while the script looked for System Settings (5 s at most), closed it and clicked the target. On the slow macOS runners (run 50464829322) the Intel pane was not found in time, and on Apple silicon the script's late click moved the cursor during `input.cursor-move`. | The script looks for up to 15 s and then writes a marker to the clipboard; the check waits for it (30 s at most). |
| `crates/od-input/src/lib.rs` (unit test) | `watcher_ignores_agent_and_reports_human` slept a fixed 150 ms for the watcher's poll; failed on the Intel macOS runner (run 50467054327). | Waits for the event, 3 s at most. |
| `selftest.ts` (`focus.restore-previous`) | The check went on as soon as the panel had the focus, without waiting for the click it had asked for. Since 0.4.0 the panel is often focused already, so the late click took the keyboard back in the middle of `input.type-into-xterm` (Linux sandbox, run 50456507645). Very likely the cause of some of the macOS hand-back failures too (open issue 1). | The check waits for the click's `pointerdown` (5 s at most) before handing the focus back. |

## Open issues

1. **macOS focus hand-back (intermittent until 0.3.0; passed in every macOS self-test of the four 0.4.0 runs after the
   test fix, 50457169917 to 50468911862).** The
   self-test itself had a race (see the defects table: the hand-back could run before the click it waited for, and
   that late click then took the keyboard back), fixed for the 0.4.0 runs; on macOS the page never sees that click
   (the first click on an inactive panel only activates it), so the check now waits 5 s for it. Four green runs (16 macOS
   self-tests) do not prove the issue gone on a real Mac; what follows is the earlier analysis. After a click on the panel, giving the focus back to the previous
   window (`focus.restore-previous`) failed in about half of the macOS runs, on both runners: OpenDive asks macOS to
   activate the previous app, macOS reports that app as focused, yet the panel keeps the keyboard, so text typed
   right after goes to the panel. The focused app is now read from the accessibility server instead of
   `NSWorkspace` (more reliable off the main thread), and the log says what happened (`od-input: focus …`), but the
   failure still occurred after that change. In the end-to-end task the model clicks the target first, which always
   worked. Needs a real Mac (cooperative activation since macOS 14; the target in CI is a Tk window, which may
   behave differently from native apps). Validation checklist items 3 and 5.
2. **macOS: a false "user took over" on the first click** (one run on Intel with 0.3.0, again on Apple silicon in
   run 50457169917: the click and its retry were refused, the typing that followed landed in the target because it
   already had the focus, so the task passed): the scripted model answers instantly, so
   the agent's first click came a few milliseconds after the Enter key that submitted the task, and the keyboard
   idle-time check took that key for the user. A real model takes a second or more. Checklist item 9.
3. **Fixed in the 0.4.0 runs: default shortcuts.** Windows could never register the default Stop shortcut
   (`Ctrl+Shift+Escape`, Task Manager) and the macOS default `Ctrl+Space` is the input-source switch. The defaults
   are now per system ([above](#default-shortcuts-per-system)). A user who saved the old value on Windows keeps it
   (saved settings are never rewritten) and sees "could not be registered: stop" until they choose another one.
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
8. For comparison, the Linux self-test in the X11 sandbox on `ubuntu-24.04` failed once in three runs on 0.3.0 and in
   the first 0.4.0 run: `input.type-into-xterm` stopped after 29 (then 18) of 33 characters because the keyboard focus
   moved to the panel. Explained by the self-test race fixed for 0.4.0 (defects table); green in every later run, and in the local `scripts/selftest.sh` runs.
9. Code new in 0.4.0 that only does something on Linux (AT-SPI page reading and target window, the desktop
   accessibility flag restore, the X11 panel activation, the `SIGTERM` / `SIGINT` handler on Unix, which macOS also
   runs) compiles and passes the unit tests on the three runners. Page reading (`page_text`) answers "unsupported" on
   Windows and macOS, and their accessibility snapshots ignore the new target window option (they read the active
   window). Voice isolation
   (`nnnoiseless`) is portable Rust and its unit tests pass on the three runners; it has not processed a real
   microphone there.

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
5. [ ] **macOS focus.** Runner: the hand-back to the previous window failed intermittently up to 0.3.0, passed in every macOS self-test of the first 0.4.0 green run after a test fix (open issue 1). Check that the frontmost application is reported correctly when queried from a background thread, and app activation on macOS 14+.
6. [ ] **Windows low-level hooks.** Measure input latency. Confirm there are no false "user took control" pauses caused by the agent's own injected events.
7. [ ] **Windows DPI.** Confirm per-monitor DPI awareness v2 is really active (check the reported scale factors). Test at 125 % and 150 % scaling with a monitor at negative coordinates.
8. [ ] **Windows capture exclusion.** Runner: GDI capture honours `WDA_EXCLUDEFROMCAPTURE` (the panel disappears from screenshots), and the exclusion stays on after the task (open issue 4). Known side effect: OpenDive windows are also hidden from the user's own Teams or Zoom screen sharing. Record this as expected behaviour or file a fix.
9. [ ] **Text and key combos.** On Windows, test combos on an AZERTY layout and Unicode typing in consoles and Store apps. On macOS, check modifier flags on cmd+click and drags. Confirm that the agent's own keystrokes are not reported as user takeover.
10. [ ] **Window lists and launching.** Test Start-menu shortcut launching and App Paths names on Windows. Test the system-UI filter on macOS. On both, measure the cost of polling the window list every 400 ms (CPU usage, stutter in the UI).
11. [ ] **Accessibility tree.** Runner: UI Automation snapshot of a Tk window on Windows (156 nodes); AX snapshot of a Tk window and of OpenDive's own window on macOS, and "not available" without the Accessibility permission. Still to do: a browser and native apps, on both systems; bounds must be screen pixels: click the centre of a reported button and verify it lands.
12. [ ] **Audio.** Runner: device listing only. Test microphone capture, playback, and barge-in through cpal. Test the local model download and a full offline speech round trip.
13. [ ] **Shell.** Runner: global shortcut press and release (Windows, macOS), the per-OS default shortcuts register and the default Stop press arrives, second-instance flags (`--hide`, `--toggle`, `--show`, `--settings`), transparent always-on-top panel, overlay, keychain (macOS Keychain, Windows Credential Manager), NSIS / MSI / dmg installers. Still to check:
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

Last 0.3.0 run, [50421470721](https://github.com/georgesmomo/opendive/actions/runs/50421470721): 9 of 10 jobs green
(macOS Intel built copy 23 of 24, focus hand-back, open issue 1).

### 0.4.0

| Run | What it showed |
|---|---|
| [50456507645](https://github.com/georgesmomo/opendive/actions/runs/50456507645) | 0.4.0 merged with the porting work, per-OS shortcuts: macOS Apple silicon compile and unit tests green; Linux sandbox 23 pass, 1 fail (`input.type-into-xterm`, the self-test race above), `system.default-shortcuts` passes on Linux. Cancelled by the next push. |
| [50457169917](https://github.com/georgesmomo/opendive/actions/runs/50457169917) | **All 10 jobs green** on commit `f0619c7`. Same results as below, except that the model's first click on Apple silicon was refused as "user took over" (open issue 2) and Launch Services gave 19 pass, 5 fail (no per-check deadline yet, `audio.devices` waited for the microphone dialog). |
| [50464829322](https://github.com/georgesmomo/opendive/actions/runs/50464829322) | With the shortcut freeze fix (`233a307`): 8 of 10 jobs green. Red: macOS install jobs, self-test timing with System Settings (Intel: pane not found within 5 s; Apple silicon: `input.cursor-move` hit by the script's late click). Fixed in the test tooling. |
| [50467054327](https://github.com/georgesmomo/opendive/actions/runs/50467054327) | `72a3519`: 9 of 10 green; red: `od-input` unit test `watcher_ignores_agent_and_reports_human` on Intel (fixed timing in the test). Every self-test of the built and installed copies 25 of 25. |
| [50468911862](https://github.com/georgesmomo/opendive/actions/runs/50468911862) | **All 10 jobs green** on commit `c09525e`. Details below. |

Run 50468911862, per system (runner images: Windows Server 2025 Datacenter 10.0.26100 with WebView2 158; macOS
26.7.3 on Apple silicon; macOS 15.8.3 on Intel):

- **Compile and unit tests** (`cargo check --workspace --all-targets`, `cargo test --workspace`, `npm test`): green on
  `windows-latest`, `macos-latest` and `macos-15-intel`.
- **Self-test** 25 of 25 on the built copy and on the installed copy of each system (Windows: NSIS per-user install;
  macOS: dmg copied to `/Applications`). Linux X11 sandbox: 24 pass, 1 skipped (no settings pane there).
- **End-to-end task**: passes on the three; the target window reads "Hello world 123" and
  "Café déjà vu, ça marche: 5€ ñ ü ö" exactly. Screenshots: Windows shows the target with both lines and no OpenDive
  panel (excluded from capture, open issue 4); both macOS show the panel with the five steps and "Typed both lines."
  next to the target; every step green, no false takeover this time.
- **Install / run / uninstall**: Windows NSIS silent install, self-test, silent uninstall (binary removed), then MSI
  install, app alive after 15 s, uninstall; macOS `codesign`: `Signature=adhoc`, Gatekeeper (`spctl`): rejected (as
  expected for an unsigned build). Started through Launch Services without permissions: 18 pass, 6 fail on both macOS
  (not a gating step): capture and input refused with the "permission missing" message, as intended;
  `focus.restore-previous` (the previous window has no title); and `audio.devices` "check timed out after 45 s":
  without the microphone permission, listing the audio devices waits on macOS's microphone dialog, which nobody
  answers on the runner (before the per-check deadline it simply waited longer). `system.default-shortcuts` passes.

Installers of run 50468911862 (CI test builds of 0.4.0, not releases):

| File | Size | SHA-256 |
|---|---|---|
| `OpenDive_0.4.0_x64-setup.exe` | 12 189 320 bytes (12.2 MB) | `3d8e0ce743a47a2e5db8d474bf1fbf7ffb203ebe92b5e7d9f2666b0deb8e5b08` |
| `OpenDive_0.4.0_x64_en-US.msi` | 16 883 712 bytes (16.9 MB) | `dc8630a429ce2cc928329238c2a03180a469aa73de36a589d429d310087ff6a4` |
| `OpenDive_0.4.0_aarch64.dmg` | 17 327 480 bytes (17.3 MB) | `3816af26bd2da7f2a27d7edacee21f5e34742d41c8989421f9a00ab3c5d5a687` |
| `OpenDive_0.4.0_x64.dmg` | 19 794 019 bytes (19.8 MB) | `09d2c627199cc07e4933c5c1672e487f04b51d64262e30cbf5f9cdb55791d9e3` |

## Reporting results

Open an issue with the "Platform or provider test report" form, or include:

- OS name and exact version (for example Windows 11 23H2, macOS 15.x)
- architecture (x86_64 or aarch64)
- display setup: number of displays, scaling factor of each, and their relative positions
- the self-test JSON produced with `OPENDIVE_SELFTEST`
- the app log from stderr
- the checklist items you ran, marked pass, fail, or not tested, with one line of detail per failure

Attach the self-test JSON and the log as files. Do not paste secrets or keychain contents into the issue.
