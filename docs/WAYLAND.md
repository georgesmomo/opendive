# OpenDive on Wayland

Wayland deliberately forbids what a computer-use agent needs: seeing other windows and sending input to them. This page explains what OpenDive does on **GNOME Wayland** (the only Wayland desktop supported today), what you give up, how to set up the keyboard shortcuts, and how other compositors are expected to be supported.

Contents: [What works](#what-works) · [How the GNOME backend works](#how-the-gnome-backend-works) · [Limits](#limits) · [Keyboard shortcuts](#keyboard-shortcuts-on-gnome-wayland) · [Other compositors](#other-compositors) · [Environment variables](#environment-variables) · [How it is tested](#how-it-is-tested)

## What works

Verified in a private, headless gnome-shell session (see [How it is tested](#how-it-is-tested)) with a scripted mock model, not a real one:

- A request typed in the panel leads to clicks and accented typing in a **native Wayland window**; nothing is typed into the panel itself.
- Stop works (click the Stop button), and the native self-test passes.
- One short launch on a real GNOME desktop confirmed that screen capture works through the app.

Not verified: other GNOME versions than the one on the maintainer's machine (Ubuntu 26.04), multi-monitor setups, a real model driving a real Wayland session.

## How the GNOME backend works

OpenDive itself is a Tauri app and runs through **XWayland** on Wayland sessions (it forces `GDK_BACKEND=x11`). The *target* applications can be native Wayland or XWayland windows.

- **Capture and input** go through GNOME's compositor, Mutter, over D-Bus: `org.gnome.Mutter.RemoteDesktop` for the mouse and keyboard, linked to `org.gnome.Mutter.ScreenCast` for the picture (a PipeWire stream kept open, the latest frame is read when needed). For a normal, unsandboxed application this needs **no permission dialog**.
- **Typing** resolves keys against your current GNOME keyboard layout. Characters your layout cannot type (for example an accented capital on a US layout) are **pasted through the clipboard** with Ctrl+V. That replaces what is on your clipboard, and does not work in terminals.
- **Focus.** The panel is a window of its own, so it would steal the keyboard from the application being controlled. When you send a request, the panel becomes non-focusable and is hidden for about 150 ms so that Mutter gives the focus back to the previous window. It becomes focusable again when the task ends or waits for you, or as soon as you click its message box or its header.
- **Dock and Alt-Tab.** The panel is an XWayland window of class `opendive`; GNOME links it to the `opendive.desktop` launcher (`StartupWMClass=opendive`) to show the icon and name, so it can be minimised and restored from the dock like any application. "Keep the panel on top" and "Show in the dock" are settings, see [INSTALL.md](INSTALL.md#dock-taskbar-and-alt-tab-linux). A minimised panel is never restored by the focus handling below; `opendive --toggle` and `--show` restore it.
- **The panel is in the screenshots.** Mutter records the whole monitor and OpenDive's windows cannot be excluded, so the panel stays compact while the agent acts and the model is told to ignore it.
- **The sharing session** is closed after 60 seconds of inactivity (this timeout was not exercised on a real desktop).

## Limits

| Limit | Consequence |
|-------|-------------|
| **Primary monitor only** | Other monitors are invisible to the agent. |
| **No window list, no active window** (Mutter exposes no public API) | App allow/deny lists are **best effort**; the screenshot is always the **whole screen**, never just the active window; the agent cannot list or focus windows by name. The active window is taken from the accessibility tree: the app that reports itself active, with XWayland's own focus to rule out XWayland apps, and Chromium-based apps (Chrome, Brave, Electron), which never report it, counted as active only when no other app claims it and they are the only such app on screen. When that cannot be decided, the app of an action is left unknown rather than guessed. |
| **GNOME shows its "screen is being shared" indicator** while the agent works | Expected and not removable by OpenDive. |
| **OpenDive's own global shortcuts do not fire over native Wayland windows** | Bind GNOME custom shortcuts, see below. |
| **`Esc` `Esc` does not work while the agent acts and another app has the keyboard** | The panel gives the keyboard away while the agent acts. Click the panel's message box or header first (that gives it the keyboard back and holds the agent's next action), then `Esc` `Esc`; or click **Stop**, or run `opendive --stop` from a shortcut. |
| **No keyboard takeover detection** | Wayland offers no global key events. Moving the mouse still pauses the agent; typing does not. |
| **Native Wayland apps give window-relative accessibility coordinates** | The element list is used as context only, and the model clicks by screenshot coordinates. |
| **Other compositors** (KDE Plasma, Sway, Hyprland, ...) | Not supported yet, see [Other compositors](#other-compositors). |

If you need all of this to work today, log in to an **X11 session** if your distribution still offers one (recent GNOME releases no longer ship an Xorg session; KDE Plasma, Xfce and Cinnamon do).

## Keyboard shortcuts on GNOME Wayland

OpenDive registers its shortcuts as X11 key grabs, and under XWayland those only fire while one of OpenDive's own windows has the focus. A GNOME **custom shortcut** is handled by GNOME itself and works everywhere. OpenDive supports this through command-line flags: a second `opendive` process forwards the flag to the running app and exits.

1. Open **Settings → Keyboard → View and Customize Shortcuts → Custom Shortcuts** (on French GNOME: **Paramètres → Clavier → Voir et personnaliser les raccourcis → Raccourcis personnalisés**), then click **+**.
2. Name: `OpenDive`. Command: the **full path** of the binary followed by `--toggle`, for example `/home/you/.cache/opendive/target/debug/opendive --toggle` for a build from source, or the path of the installed `opendive`. Click **Set Shortcut** and press the combination you want (for example `Ctrl+Space`; if it clashes with an input-method shortcut, choose another).
3. Add a second one for `... --stop`, for example on `Ctrl+Shift+Escape`.
4. Optional: `... --ptt-down` and `... --ptt-up` on two keys for push-to-talk. GNOME custom shortcuts only report the key press, never the release, so push-to-talk from the command line is "press to start, press to stop", not "hold".

Other flags: `--show`, `--hide`, `--new` (new conversation; the panel asks first if a task is running), `--settings [page]` (pages: get-started, providers, models, capture, voice, shortcuts, safety, skills, instructions, history, about), `--shortcut <id>` (any shortcut id, such as `cycleMode`).

The settings also have a "make the shortcuts work everywhere" button (Shortcuts page) that binds them through the desktop's GlobalShortcuts portal. It was not exercised in the real app and depends on your GNOME version; the custom shortcuts above are the method that is known to work. The app also contains code to write the GNOME custom shortcut for you (`gnome_keys.rs`), but no button calls it yet.

## Other compositors

On a Wayland session, OpenDive picks the GNOME backend only when Mutter's D-Bus services are present. On KDE Plasma, Sway, Hyprland and others, native control is reported as unsupported with this message: use an X11 session, or start OpenDive with `OPENDIVE_NATIVE_BACKEND=x11` to control **XWayland applications only**.

The planned way to cover the rest is a backend built on the **xdg-desktop-portal** interfaces (`RemoteDesktop` and `ScreenCast`), which most desktops implement. The capture and input crates already select a backend at run time, so this would be a new backend behind the same interface rather than a rewrite. Expect a permission dialog from the portal (instead of GNOME's silent access) and compositor-specific differences. This is planned, not started; help and test reports on other compositors are welcome (see [CONTRIBUTING.md](../CONTRIBUTING.md)).

## Environment variables

| Variable | Effect |
|----------|--------|
| `OPENDIVE_NATIVE_BACKEND=x11\|gnome` | Force the capture and input backend for both crates (`OPENDIVE_SCREEN_BACKEND` and `OPENDIVE_INPUT_BACKEND` set them separately). |
| `OPENDIVE_BACKEND=wayland` | Run the OpenDive window itself as a native Wayland client instead of through XWayland. |
| `OPENDIVE_LOG=debug` | Verbose log on stderr. |

## How it is tested

- `scripts/wayland-sandbox.sh <command>` starts a **private headless gnome-shell** (own D-Bus, own Wayland socket, a 1280x800 virtual monitor). Injected input only reaches that virtual monitor, never your real desktop.
- `crates/od-input/tests/wayland.sh` tests the GNOME input backend in it: click, 200-character Unicode typing, keys, scroll, takeover.
- `scripts/wayland-e2e.sh [task|stop|selftest]` runs the real app in that sandbox with its own Xwayland, against a native Wayland target window and a scripted mock model. Artifacts, including what the model saw, land in `e2e/out/wayland-<name>/`.
- `scripts/wayland-e2e.sh windows` (panel collapse / expand, also after minimise + `--toggle` and hide + `--show`) and `scripts/wayland-e2e.sh settings` (the Settings window, title bar included, never under the panel, opened with `--settings voice`, the gear button and `--settings`) read the geometry from Mutter's side: the windows of the shell's own Xwayland and the frame extents Mutter sets. `OPENDIVE_WL_SANDBOX_SIZE=1920x1080` runs them on a full-HD monitor. To see what Mutter decides about a window, run any scenario with `MUTTER_DEBUG=x11,window-ops,focus` (the shell's log is then copied to `shell.log` by these two scenarios); `OPENDIVE_DEBUG_INPUT=1` (sandboxes only) logs every pointer press the page receives.
- `scripts/wayland-e2e.sh journey` walks the onboarding in the Settings window by accessible names (provider, key typed in the field, connection test, models, finish), then a task; `JOURNEY_PROVIDER=openai` uses the real API through a local relay.

Two GNOME-specific findings these scenarios cover: the panel must be mapped only after its decorations are removed (otherwise Mutter first manages it as decorated, its frames client creates a frame, and the panel could end up visible but click-through), and a synthetic move + press in the same instant on a window Mutter has just mapped can reach the window that was there before (the harness hovers 250 ms before every click, as a hand does).

These tests need `gnome-shell` and your user's PipeWire; they do not need a real display.
