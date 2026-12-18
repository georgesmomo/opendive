//! What this binary is: version, build date, commit, channel, platform. One source for every place
//! that shows it (the web UI through `app_build_info`, `opendive --version`, the log header, the tray).
//!
//! The values are fixed at build time: the version is the workspace version (`VERSION` at the
//! repository root, kept in step by `scripts/version.sh`), the rest comes from `build.rs`.
//! `apps/desktop/src/lib/build-info.ts` formats the same facts the same way (the strings are
//! pinned by a test on each side).

use serde::Serialize;
use std::sync::OnceLock;

pub const NAME: &str = "OpenDive";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    pub name: String,
    pub version: String,
    /// `dev` (debug builds), `stable` (release builds), or `OPENDIVE_CHANNEL` given at build time.
    pub channel: String,
    /// `debug` or `release`.
    pub profile: String,
    /// UTC, `YYYY-MM-DDTHH:MM:SSZ`.
    pub build_date: String,
    /// Short git hash, `None` when built outside a git checkout or before the first commit.
    pub commit: Option<String>,
    /// Uncommitted changes when it was built.
    pub dirty: bool,
    pub os: String,
    pub arch: String,
    /// Target triple, e.g. `x86_64-unknown-linux-gnu`.
    pub target: String,
    /// `OpenDive 0.2.0 (dev, build 2026-12-18 10:23 UTC, a1b2c3d4+dirty, linux x86_64)`.
    pub line: String,
}

/// `YYYY-MM-DDTHH:MM:SSZ` for a Unix time (UTC, proleptic Gregorian).
pub fn format_utc(unix: u64) -> String {
    let secs = unix as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // civil-from-days (H. Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem / 60) % 60,
        rem % 60
    )
}

/// `2026-12-18T10:23:45Z` -> `2026-12-18 10:23 UTC` (anything shorter is returned as is).
pub fn short_date(iso: &str) -> String {
    if iso.len() >= 16 && iso.is_char_boundary(16) {
        format!("{} {} UTC", &iso[..10], &iso[11..16])
    } else {
        iso.to_string()
    }
}

/// The one-line build description, identical to `formatBuildLine` of the web app.
pub fn build_line(
    version: &str,
    channel: &str,
    build_date: &str,
    commit: Option<&str>,
    dirty: bool,
    os: &str,
    arch: &str,
) -> String {
    let commit = match commit {
        Some(c) if dirty => format!("{c}+dirty"),
        Some(c) => c.to_string(),
        None => "no commit".to_string(),
    };
    format!(
        "{NAME} {version} ({channel}, build {}, {commit}, {os} {arch})",
        short_date(build_date)
    )
}

fn compute() -> BuildInfo {
    let unix = option_env!("OPENDIVE_BUILD_UNIX")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let commit = option_env!("OPENDIVE_GIT_COMMIT")
        .filter(|c| !c.is_empty())
        .map(str::to_string);
    let dirty = commit.is_some() && option_env!("OPENDIVE_GIT_DIRTY") == Some("1");
    let channel = option_env!("OPENDIVE_CHANNEL").unwrap_or("dev").to_string();
    let build_date = format_utc(unix);
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let line = build_line(
        VERSION,
        &channel,
        &build_date,
        commit.as_deref(),
        dirty,
        os,
        arch,
    );
    BuildInfo {
        name: NAME.to_string(),
        version: VERSION.to_string(),
        channel,
        profile: option_env!("OPENDIVE_PROFILE")
            .unwrap_or("debug")
            .to_string(),
        build_date,
        commit,
        dirty,
        os: os.to_string(),
        arch: arch.to_string(),
        target: option_env!("OPENDIVE_TARGET").unwrap_or("").to_string(),
        line,
    }
}

/// The facts about this build, computed once.
pub fn get() -> &'static BuildInfo {
    static INFO: OnceLock<BuildInfo> = OnceLock::new();
    INFO.get_or_init(compute)
}

/// The version and build of this binary (the web UI shows the same facts).
#[tauri::command]
pub fn app_build_info() -> BuildInfo {
    get().clone()
}

/// What the app runs on, for Settings > About and bug reports. Nothing personal: no user name, no paths.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub tauri_version: String,
    /// WebKitGTK / WebView2 / WKWebView version, when the platform can tell.
    pub webview_version: Option<String>,
    /// `XDG_CURRENT_DESKTOP` (Linux), e.g. `ubuntu:GNOME`.
    pub desktop: Option<String>,
    /// `XDG_SESSION_TYPE` (Linux): `wayland` or `x11`.
    pub session_type: Option<String>,
    /// GDK backend the windows really use: OpenDive runs through XWayland on a Wayland session.
    pub display_backend: Option<String>,
}

fn env_nonempty(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.trim().is_empty())
}

#[tauri::command]
pub fn app_runtime_info() -> RuntimeInfo {
    RuntimeInfo {
        tauri_version: tauri::VERSION.to_string(),
        webview_version: tauri::webview_version().ok(),
        desktop: env_nonempty("XDG_CURRENT_DESKTOP"),
        session_type: env_nonempty("XDG_SESSION_TYPE"),
        display_backend: env_nonempty("GDK_BACKEND"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_utc_times() {
        assert_eq!(format_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_utc(1_797_589_425), "2026-12-18T10:23:45Z");
        // leap day, and the day after the year-end
        assert_eq!(format_utc(1_709_208_000), "2024-02-29T12:00:00Z");
        assert_eq!(format_utc(1_735_689_599), "2024-12-31T23:59:59Z");
        assert_eq!(format_utc(1_735_689_600), "2025-01-01T00:00:00Z");
    }

    #[test]
    fn short_dates() {
        assert_eq!(short_date("2026-12-18T10:23:45Z"), "2026-12-18 10:23 UTC");
        assert_eq!(short_date("soon"), "soon");
    }

    /// Pinned: `build-info.test.ts` checks the same strings for `formatBuildLine`.
    #[test]
    fn build_lines() {
        assert_eq!(
            build_line(
                "0.2.0",
                "dev",
                "2026-12-18T10:23:45Z",
                Some("a1b2c3d4"),
                true,
                "linux",
                "x86_64"
            ),
            "OpenDive 0.2.0 (dev, build 2026-12-18 10:23 UTC, a1b2c3d4+dirty, linux x86_64)"
        );
        assert_eq!(
            build_line(
                "0.2.0",
                "stable",
                "2026-12-18T10:23:45Z",
                Some("a1b2c3d4"),
                false,
                "windows",
                "aarch64"
            ),
            "OpenDive 0.2.0 (stable, build 2026-12-18 10:23 UTC, a1b2c3d4, windows aarch64)"
        );
        assert_eq!(
            build_line(
                "0.2.0",
                "dev",
                "2026-12-18T10:23:45Z",
                None,
                false,
                "linux",
                "x86_64"
            ),
            "OpenDive 0.2.0 (dev, build 2026-12-18 10:23 UTC, no commit, linux x86_64)"
        );
    }

    #[test]
    fn this_build_describes_itself() {
        let b = get();
        assert_eq!(b.version, env!("CARGO_PKG_VERSION"));
        assert!(b.line.starts_with(&format!("OpenDive {} (", b.version)));
        assert!(b.line.contains(&b.channel));
        assert!(
            b.channel == "dev" || b.channel == "stable" || !b.channel.is_empty(),
            "{b:?}"
        );
        assert!(b.build_date.ends_with('Z') && b.build_date.len() == 20);
        assert!(
            b.commit.is_some() || !b.dirty,
            "no commit means not dirty: {b:?}"
        );
    }

    #[test]
    fn serialises_camel_case() {
        let v = serde_json::to_value(get()).unwrap();
        for k in [
            "name",
            "version",
            "channel",
            "profile",
            "buildDate",
            "commit",
            "dirty",
            "os",
            "arch",
            "target",
            "line",
        ] {
            assert!(v.get(k).is_some(), "missing {k}: {v}");
        }
    }
}
