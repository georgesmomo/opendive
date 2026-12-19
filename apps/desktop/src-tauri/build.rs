//! Build script: the Tauri build, plus the build metadata the app shows everywhere (`src/buildinfo.rs`).
//!
//! Emitted as `rustc-env` variables (read with `env!` / `option_env!`):
//! - `OPENDIVE_BUILD_UNIX`: build time, seconds since the epoch (`SOURCE_DATE_EPOCH` when set, for
//!   reproducible builds);
//! - `OPENDIVE_GIT_COMMIT`: short hash of `HEAD`, empty when there is no git, no repository or no commit;
//! - `OPENDIVE_GIT_DIRTY`: `1` when the working tree has uncommitted changes, otherwise `0`;
//! - `OPENDIVE_PROFILE`: `debug` or `release`;
//! - `OPENDIVE_CHANNEL`: `OPENDIVE_CHANNEL` of the environment (`beta`, `nightly`…), else `dev` for
//!   a debug build and `stable` for a release build;
//! - `OPENDIVE_TARGET`: the target triple.
//!
//! The build script re-runs when the sources of this crate, the `VERSION` file or the git `HEAD`
//! change. `scripts/bundle.sh` touches this file first, so an installer always carries a fresh
//! date and commit.

use std::path::{Path, PathBuf};
use std::process::Command;

fn git(root: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git")
        .arg("--no-optional-locks")
        .arg("-C")
        .arg(root)
        .args(args)
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn clean_channel(raw: &str) -> Option<String> {
    let c = raw.trim().to_ascii_lowercase();
    (!c.is_empty()
        && c.len() <= 16
        && c.chars()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-'))
    .then_some(c)
}

fn emit_build_info() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    let root = manifest.join("../../..");

    let unix = std::env::var("SOURCE_DATE_EPOCH")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok()
                .map(|d| d.as_secs())
        })
        .unwrap_or(0);

    let commit = git(&root, &["rev-parse", "--short=8", "HEAD"]).unwrap_or_default();
    let dirty =
        !commit.is_empty() && git(&root, &["status", "--porcelain"]).is_some_and(|s| !s.is_empty());

    let profile = std::env::var("PROFILE").unwrap_or_else(|_| "debug".into());
    let channel = std::env::var("OPENDIVE_CHANNEL")
        .ok()
        .and_then(|c| clean_channel(&c))
        .unwrap_or_else(|| {
            if profile == "release" {
                "stable"
            } else {
                "dev"
            }
            .into()
        });

    println!("cargo:rustc-env=OPENDIVE_BUILD_UNIX={unix}");
    println!("cargo:rustc-env=OPENDIVE_GIT_COMMIT={commit}");
    println!("cargo:rustc-env=OPENDIVE_GIT_DIRTY={}", u8::from(dirty));
    println!("cargo:rustc-env=OPENDIVE_PROFILE={profile}");
    println!("cargo:rustc-env=OPENDIVE_CHANNEL={channel}");
    println!(
        "cargo:rustc-env=OPENDIVE_TARGET={}",
        std::env::var("TARGET").unwrap_or_default()
    );

    // Re-run triggers. A path that does not exist makes cargo re-run the script on every build, so
    // only existing git files are listed (`HEAD` changes on a checkout, `logs/HEAD` on a commit).
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src");
    // the embedded web UI (frontendDist): a rebuilt UI is a new build too
    if manifest.join("../dist").exists() {
        println!("cargo:rerun-if-changed=../dist");
    }
    println!("cargo:rerun-if-env-changed=OPENDIVE_CHANNEL");
    println!("cargo:rerun-if-env-changed=SOURCE_DATE_EPOCH");
    // (`.git/index` is not listed: `git status` itself refreshes it, which would loop.)
    for rel in ["VERSION", ".git/HEAD", ".git/logs/HEAD"] {
        let p = root.join(rel);
        if p.exists() {
            println!("cargo:rerun-if-changed={}", p.display());
        }
    }
}

/// The language registry and each language's `common.json` (tray menu, launcher), embedded for the
/// native side (`src/i18n.rs`): `$OUT_DIR/locales.rs`. A language folder added under
/// `src/locales/` is picked up here, no code change.
fn emit_locales() {
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default());
    let locales = manifest.join("../src/locales");
    let registry = manifest.join("../../../packages/core/src/i18n/languages.json");
    println!("cargo:rerun-if-changed={}", locales.display());
    println!("cargo:rerun-if-changed={}", registry.display());
    let mut entries: Vec<(String, PathBuf)> = std::fs::read_dir(&locales)
        .map(|rd| {
            rd.flatten()
                .filter_map(|e| {
                    let common = e.path().join("common.json");
                    common.is_file().then(|| {
                        println!("cargo:rerun-if-changed={}", common.display());
                        (e.file_name().to_string_lossy().into_owned(), common)
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    entries.sort();
    let mut code = format!(
        "pub static LANGUAGE_REGISTRY: &str = include_str!({:?});\npub static COMMON_LOCALES: &[(&str, &str)] = &[\n",
        registry.display().to_string()
    );
    for (lang, path) in entries {
        code.push_str(&format!(
            "    ({lang:?}, include_str!({:?})),\n",
            path.display().to_string()
        ));
    }
    code.push_str("];\n");
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap_or_default()).join("locales.rs");
    if std::fs::read_to_string(&out).ok().as_deref() != Some(code.as_str()) {
        let _ = std::fs::write(out, code);
    }
}

fn main() {
    emit_build_info();
    emit_locales();
    tauri_build::build()
}
