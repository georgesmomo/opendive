# Porting and validation: Windows and macOS

## Status

OpenDive was developed on Linux only. The Windows and macOS backends are written and type-check for `x86_64-pc-windows-gnu` and `aarch64-apple-darwin`, but **none of them has ever been executed**:

- screen capture and input: `crates/od-screen/src/native/`, `crates/od-input/src/native/`
- accessibility: `crates/od-a11y/src/{windows,macos}.rs`
- audio: `crates/od-audio` (through cpal)

The Tauri app crate has not been type-checked for Windows from Linux: the `aws-lc-sys` build script needs a mingw compiler that is not installed. The first CI run on Windows and macOS runners is expected to surface compile errors in the app crate.

## Building and self-test

Prerequisites: Rust 1.94 or newer, Node 22.

```sh
npm install
npm run tauri -w @opendive/desktop -- build --debug --no-bundle
```

Native self-test: start the app with `OPENDIVE_SELFTEST=<output.json>` set. The app writes per-check pass/fail results as JSON to that path. Attach this file to any report.

## Implemented per OS

### Windows

- Screen: displays in physical pixels with scale factor. Capture of the primary screen, all screens, one display, or the active window (multi-monitor regions are stitched). Window list front to back with lower-cased exe name. OpenDive's own windows are excluded from capture with `WDA_EXCLUDEFROMCAPTURE`.
- Input: `SetCursorPos` and `SendInput`. Clicks honour swapped buttons. Two-axis scroll. Key combos go through virtual keys resolved on the current layout (`VkKeyScanW`). Unicode text via `KEYEVENTF_UNICODE`. Keyboard and mouse takeover detection through low-level hooks.
- Focus: `SetForegroundWindow`, with `AttachThreadInput` as fallback. App launch from Start-menu shortcuts through `ShellExecuteW`.
- No permission prompt. Input into elevated (administrator) windows is blocked unless OpenDive runs elevated.

### macOS

- Screen: pixels with one desktop-wide scale factor (the main display's). Capture through `xcap` (`CGWindowListCreateImage`). Window list of normal windows, with system UI filtered out. Returns a `PermissionDenied` error when Screen Recording is not granted. Own windows rely on the Tauri layer's content protection.
- Input: `CGEvent` pointer events with click count and modifier flags. Keys and Unicode text through `enigo`. Every injection checks `AXIsProcessTrusted()`. Keyboard takeover is detected from hardware key-down idle time. Keys absent from Mac keyboards (PrintScreen, Menu, NumLock, ScrollLock, Pause, F21 to F24) return an `Unsupported` error.
- Focus: activates the owning app (`NSRunningApplication`, fallback `open -a`). App launch scans `.app` bundles, then falls back to `open -a`.
- Permissions required: Screen Recording, Accessibility, Microphone.

## Validation checklist (ordered by risk)

Work top to bottom. Record each result in the issue template below.

1. [ ] **macOS capture API.** `CGWindowListCreateImage` is obsolete from macOS 15. Check that capture works, and whether it fails silently or re-prompts for Screen Recording permission on every launch. If it breaks, the fallback is ScreenCaptureKit. Also confirm that content-protected OpenDive windows are absent from captures.
2. [ ] **macOS keyboard thread safety.** enigo's layout lookup for characters runs off the main thread and may crash or assert on macOS 14+. Run a combo such as cmd+c while an agent task is active. Look for crashes or assertion dialogs in the log.
3. [ ] **Windows focus.** Test foreground-lock behaviour when focusing another window. Test the "give focus back to the previous window" path after submitting a task from the panel. Look for focus stolen by the wrong window or left on OpenDive.
4. [ ] **macOS Retina and mixed-scale displays.** Test click accuracy and capture alignment, including displays placed left of or above the main display. Click a known target on each display and verify it lands.
5. [ ] **macOS focus.** Check that the frontmost application is reported correctly when queried from a background thread. Check app activation on macOS 14+ (activation may be ignored when the caller is not frontmost).
6. [ ] **Windows low-level hooks.** Measure input latency. Confirm there are no false "user took control" pauses caused by the agent's own injected events.
7. [ ] **Windows DPI.** Confirm per-monitor DPI awareness v2 is really active (check the reported scale factors). Test at 125 % and 150 % scaling with a monitor at negative coordinates.
8. [ ] **Windows capture exclusion.** Confirm GDI capture honours `WDA_EXCLUDEFROMCAPTURE`. Known side effect: OpenDive windows are also hidden from the user's own Teams or Zoom screen sharing. Record this as expected behaviour or file a fix.
9. [ ] **Text and key combos.** On Windows, test combos on an AZERTY layout and Unicode typing in consoles and Store apps. On macOS, check modifier flags on cmd+click and drags. Confirm that the agent's own keystrokes are not reported as user takeover.
10. [ ] **Window lists and launching.** Test Start-menu shortcut launching and App Paths names on Windows. Test the system-UI filter on macOS. On both, measure the cost of polling the window list every 400 ms (CPU usage, stutter in the UI).
11. [ ] **Accessibility tree (never executed).** On Windows, take a UI Automation snapshot of a browser and of a native app. On macOS, take an AXUIElement snapshot with and without the Accessibility permission. Bounds must be screen pixels: click the centre of a reported button and verify it lands.
12. [ ] **Audio (never executed).** Test microphone capture, playback, and barge-in through cpal. Test the local model download and a full offline speech round trip.
13. [ ] **Shell.** Check:
    - global shortcuts, including push-to-talk press and release
    - tray menu
    - transparent always-on-top panel and click-through overlay
    - launch at login
    - keychain backend (Keychain on macOS, Credential Manager on Windows)
    - installer (dmg on macOS, NSIS or MSI on Windows)
    - auto-start of the first-run onboarding

## Reporting results

Open an issue with:

- OS name and exact version (for example Windows 11 23H2, macOS 15.x)
- architecture (x86_64 or aarch64)
- display setup: number of displays, scaling factor of each, and their relative positions
- the self-test JSON produced with `OPENDIVE_SELFTEST`
- the app log from stderr
- the checklist items you ran, marked pass, fail, or not tested, with one line of detail per failure

Attach the self-test JSON and the log as files. Do not paste secrets or keychain contents into the issue.
