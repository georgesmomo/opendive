# @opendive/desktop

Tauri v2 shell + React 19 / TypeScript / Tailwind v4 / shadcn/ui (radix-nova preset).

## Windows

All three windows are declared in `src-tauri/tauri.conf.json` and load the
same Vite app. `src/main.tsx` picks the page with `currentWindowKind()`
(`src/windows.ts`): `?window=` query param first (each window's `url` sets
it), then the Tauri window label.

| label | page | config |
|---|---|---|
| `panel` | `src/pages/PanelPage.tsx` | 460x120, frameless, transparent, always-on-top, skip taskbar, visible; placed top-center of the work area in `setup` |
| `overlay` | `src/pages/OverlayPage.tsx` | frameless, transparent, always-on-top, no shadow, no focus, hidden; resized to the primary monitor + `set_ignore_cursor_events(true)` in `setup` |
| `settings` | `src/pages/SettingsPage.tsx` | 980x700, decorated, hidden; close = hide |

`<html data-window="…">` is set so CSS can make panel/overlay backgrounds
transparent (`src/index.css`). Browser-only UI dev: `npm run dev:web` (repo root) then
open `http://localhost:1420/?window=settings`.

## Rust side

- `src-tauri/src/main.rs` calls `platform_env::apply()` first: on Wayland
  sessions it forces `GDK_BACKEND=x11` (XWayland) unless `OPENDIVE_BACKEND=wayland`,
  and defaults `WEBKIT_DISABLE_DMABUF_RENDERER=1`.
- `src-tauri/src/lib.rs`: plugins (single-instance first), state, command registry, setup.
  Modules: `secrets` (keychain / 0600 file fallback), `history` (SQLite, WAL, `user_version`
  migrations), `skills_fs` (user + built-in skills, safe import), `system` (OS, permissions,
  clipboard, notifications), `shortcuts` (global shortcuts + Wayland portal), `cli` (flags below),
  `windows` (panel / overlay / settings / tray / launch at login), `focus` (give focus back),
  `native/*` (od-screen, od-input, od-a11y, od-audio), `selftest`.
- TS bridge: `src/platform/tauri.ts` (`createTauriPlatform()`) + `src/platform/tauri/*`.
- Commands from feature crates: add `#[tauri::command]` fns (ideally in a
  `src-tauri/src/commands/<feature>.rs` module) and register them in
  `generate_handler![…]`; add any new permission to `capabilities/default.json`.

## Plugins wired

single-instance, global-shortcut, http (`fetch` from `@tauri-apps/plugin-http`, streaming
bodies supported, scope: any `https://` + localhost; `unsafe-headers` feature on), store,
opener, dialog, notification, fs, os, process, clipboard-manager.

## Agent core

`@opendive/core` is consumed as TypeScript source (Vite alias in `vite.config.ts` +
npm workspace symlink); there is no build step for it.

## Global shortcuts and command-line control

Shortcuts set in Settings are registered with `tauri-plugin-global-shortcut` (pressed *and*
released, so push-to-talk works). On **X11, macOS and Windows** that is all you need.

**GNOME Wayland behaviour** (tested by `scripts/wayland-e2e.sh`): capture/input go through Mutter
(no dialog; GNOME's orange sharing indicator is shown while the agent works and the session is
closed after 60 s idle); only the primary monitor; no window list / active window (app allow/deny
lists cannot be enforced); OpenDive's windows appear in screenshots, so the panel stays compact
while the agent acts and the model is told to ignore it. Focus: on submit the panel becomes
non-focusable and is unmapped/remapped so Mutter re-focuses the previous app (`focus.rs`); it is
focusable again when the task ends or waits for you. While the agent acts, Escape-Escape in the
panel does not work (it has no keyboard focus): click Stop, or bind `opendive --stop`.

On **GNOME / KDE Wayland** OpenDive runs through XWayland, and X11 key grabs only fire while an
XWayland window has focus. Two ways to get shortcuts everywhere:

1. **Desktop portal** (`system_bind_portal_shortcuts`, offered in Settings → Shortcuts): binds the
   shortcuts through `org.freedesktop.portal.GlobalShortcuts`; the desktop shows a confirmation
   dialog once, afterwards OpenDive re-binds them at every start.
2. **Command-line flags** (always works): bind a custom shortcut in your desktop's keyboard
   settings to one of these commands (on GNOME the bridge command `system_gnome_shortcut`
   — `gnomeShortcut('install' | 'remove' | 'status')` in `platform/tauri/shell.ts` — writes the
   `opendive --toggle` custom shortcut for you, on explicit user action only). A second `opendive` process forwards the flag to the
   running one and exits; on first launch the flag applies at startup.

| command | effect |
|---|---|
| `opendive --toggle` / `--show` / `--hide` | panel visibility |
| `opendive --settings [page]` | open settings (pages: get-started, providers, models, capture, voice, shortcuts, safety, skills, instructions, history, about) |
| `opendive --stop` | stop the running task |
| `opendive --ptt-down` / `--ptt-up` | push-to-talk press / release |
| `opendive --shortcut <id>` | fire any shortcut id (`cycleMode`, `toggleVoiceText`, …) |

GNOME example: Settings → Keyboard → View and Customize Shortcuts → Custom Shortcuts → `+`,
command `opendive --toggle`. (GNOME custom shortcuts only fire on press, so push-to-talk from the
CLI is press-to-start / press-to-stop: bind `--ptt-down` and `--ptt-up` to two keys.)

## Self-test

`scripts/selftest.sh` runs the app in the headless X11 sandbox with `OPENDIVE_SELFTEST=<report>`:
the panel webview exercises every `Platform` area through the real bridge
(`src/platform/tauri/selftest.ts`), then the script checks the CLI flags with xdotool/xwininfo.
Isolated config/data dirs, `OPENDIVE_SECRETS=file`. `OPENDIVE_SELFTEST_INPUT=1` also types into an
xterm. Logs: `OPENDIVE_LOG=debug`.
