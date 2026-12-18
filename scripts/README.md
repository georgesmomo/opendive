# scripts/

| Script | Purpose |
|---|---|
| `bootstrap-sysroot.sh` | **No-sudo** setup: downloads the needed `-dev` packages + test tools with `apt-get download` and unpacks them into `~/.local/share/opendive-sysroot` (idempotent; `--force` re-downloads). Only for machines where you cannot `sudo apt install`. |
| `dev-env.sh` | `source` it in every shell that builds Rust: adds `~/.cargo/bin` to `PATH`, sets `CARGO_TARGET_DIR=~/.cache/opendive/target`, and, *only if the sysroot exists*, wires `PKG_CONFIG*`, `LIBRARY_PATH`, `LD_LIBRARY_PATH`, `CPATH`, `LIBCLANG_PATH`, `BINDGEN_EXTRA_CLANG_ARGS`, `CMAKE`. Harmless on a normal machine. |
| `x11-sandbox.sh <cmd…>` | Runs a command in a headless X11 session (Xvfb + openbox + private D-Bus + AT-SPI bus, software rendering). Torn down on exit. Used by all end-to-end tests. |
| `x11-screenshot.sh <out.png>` | Screenshot of the sandbox display (inside or outside the sandbox command). |
| `wayland-sandbox.sh <cmd…>` | Runs a command in a private **headless GNOME Shell** Wayland session (private D-Bus bus + `gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800`, own Wayland socket; needs gnome-shell and the user's PipeWire). Injected input only reaches that virtual monitor, never the real desktop. Used by `crates/od-input/tests/wayland.sh` (GNOME backend e2e: click, 200-char Unicode typing, keys, scroll, takeover). Screenshot inside: `cargo run -p od-screen --example capture -- out.png`. |
| `wayland-e2e.sh [task\|selftest\|stop]` | Real-app GNOME Wayland E2E (`e2e/wayland/<name>.sh`) in the Wayland sandbox **with its own Xwayland** (`OPENDIVE_WL_SANDBOX_X11=1`): the app runs through XWayland like on a real GNOME session, the target (`e2e/wayland/target.py`) is native Wayland. `task`: request typed into the panel, mock model types without clicking (focus hand-back), clicks two buttons, types accented text, second request; `selftest`: native self-test + CLI flags; `stop`: Stop button works while the panel is non-focusable. Artifacts in `e2e/out/wayland-<name>/` (screenshots, `model-N.jpg` = what the model saw). |
| `e2e-smoke.sh [out-dir]` | Reference headless e2e: runs the built app (`OPENDIVE_BIN`, default debug binary) in the sandbox with the overlay shown, clicks "Ping Rust" *through* the click-through overlay, saves screenshots. |
| `bundle.sh [tauri build args]` | Release build + `.deb` + AppImage. With the sysroot it puts `lib/bundle-bin` (pkg-config wrapper mapping `--variable` paths back to host runtime dirs) first in `PATH` for linuxdeploy-plugin-gtk, and sets `APPIMAGE_EXTRACT_AND_RUN=1`. |
| `version.sh show\|check\|bump\|set\|notes\|changelog\|selftest` | **Versioning.** The `VERSION` file is the single source of truth; this tool writes it into every manifest (npm, Tauri, Cargo, both lock files, `CORE_VERSION`), turns `[Unreleased]` of `CHANGELOG.md` / `CHANGELOG.fr.md` into the dated section of the new version and regenerates the release notes bundled in the app (`apps/desktop/src/assets/release-notes.json`). `check` exits 1 when anything disagrees (used by `bundle.sh` and the release workflow). Implementation: `version.mjs` (Node, no dependency), tests `version.test.mjs`. See `docs/RELEASING.md`. |
| `lib/xwd2png.py` | Stdlib-only XWD → PNG converter used by the screenshot script. |

## Normal setup (with sudo) — Debian / Ubuntu

```sh
sudo apt install build-essential curl wget file pkg-config cmake clang libclang-dev \
  libssl-dev libwebkit2gtk-4.1-dev libgtk-3-dev libsoup-3.0-dev libjavascriptcoregtk-4.1-dev \
  librsvg2-dev libayatana-appindicator3-dev libxdo-dev \
  libasound2-dev libpipewire-0.3-dev libspa-0.2-dev libdbus-1-dev libatspi2.0-dev \
  libx11-dev libxcb1-dev libxcb-randr0-dev libxcb-shm0-dev libxcb-xfixes0-dev libxcb-shape0-dev \
  libxcb-xtest0-dev libxcb-xkb-dev libxrandr-dev libxtst-dev libxi-dev libxfixes-dev \
  libxkbcommon-dev libxkbcommon-x11-dev libwayland-dev libegl-dev libgbm-dev libdrm-dev \
  xvfb xdotool openbox x11-apps x11-utils x11-xserver-utils xterm dbus at-spi2-core
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
```

Then `source scripts/dev-env.sh` (only needed for `~/.cargo/bin` and the shared target dir).

## No-sudo setup

```sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --no-modify-path
scripts/bootstrap-sysroot.sh          # ~95 MB download, ~550 MB unpacked, ~20 s
source scripts/dev-env.sh
```

The OpenDive binary itself only links host libraries (WebKitGTK, GTK, …), so
it runs without `dev-env.sh`. The sysroot *tools* (Xvfb, xdotool, openbox,
clang, pkgconf) need the `LD_LIBRARY_PATH` that `dev-env.sh` sets; a feature
crate that links a library only present in the sysroot (e.g. `libxdo.so.3`)
would too.
