//! Process-environment tweaks that must be applied at the very start of
//! `main`, before GTK / WebKitGTK are initialised and before any other thread
//! is spawned (`std::env::set_var` is not thread-safe).

/// Window class / Wayland app id of every OpenDive window = `.desktop` file id = `StartupWMClass`.
pub const APP_ID: &str = "opendive";

/// Pins the X11 `WM_CLASS` class of every window to [`APP_ID`] (GDK would use `Opendive`).
/// A plugin because its setup runs after GTK is initialised and before the first window exists.
#[cfg(target_os = "linux")]
pub fn window_class_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("opendive-window-class")
        .setup(|_app, _api| {
            gtk::gdk::set_program_class(APP_ID);
            Ok(())
        })
        .build()
}

/// Apply platform environment defaults. No-op outside Linux.
pub fn apply() {
    #[cfg(target_os = "linux")]
    linux();
}

#[cfg(target_os = "linux")]
fn linux() {
    use std::env;

    let set_default = |key: &str, value: &str| {
        if env::var_os(key).is_none() {
            // SAFETY: called first thing in `main`, single-threaded.
            unsafe { env::set_var(key, value) };
        }
    };

    // Always-on-top, absolute window positioning and click-through overlays
    // do not work for native Wayland toplevels (GTK3). Run through XWayland
    // unless the user explicitly opts in to Wayland.
    let wayland_session = env::var("XDG_SESSION_TYPE").is_ok_and(|v| v == "wayland")
        || env::var_os("WAYLAND_DISPLAY").is_some();
    let want_wayland = env::var("OPENDIVE_BACKEND").is_ok_and(|v| v == "wayland");
    if wayland_session && !want_wayland && env::var_os("DISPLAY").is_some() {
        // SAFETY: see above.
        unsafe { env::set_var("GDK_BACKEND", "x11") };
    }

    // Window identity. GNOME (and every freedesktop shell) ties a window to its launcher
    // (dock icon, name, Alt-Tab) through the X11 WM_CLASS (`opendive`, XWayland included) or the
    // Wayland app id; both must equal the `.desktop` file id and its `StartupWMClass=opendive`.
    // GTK derives the instance name from argv[0] and the class from it too (capitalised, and
    // GDK recomputes it while initialising, so the class is pinned later, see `window_class_plugin`):
    // pin both so a renamed binary or an AppImage wrapper cannot break the link.
    gtk::glib::set_prgname(Some(APP_ID));

    // WebKitGTK's DMA-BUF renderer produces blank/white windows with many
    // GPU drivers under X11/XWayland and in Xvfb. Users can override by
    // setting the variable to 0 themselves.
    set_default("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
}
