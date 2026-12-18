//! Secrets (API keys): OS keychain via `keyring` (Secret Service on Linux,
//! Keychain on macOS, Credential Manager on Windows) under service `OpenDive`.
//!
//! When no keychain is reachable (headless sandbox, minimal desktops) secrets go
//! to `<app config dir>/secrets.json`, owner-only permissions (0600 on Unix).
//! That file is **plain text protected only by file permissions**, not encrypted.
//!
//! The backend is chosen once per machine and remembered in
//! `<app config dir>/secrets-backend` so it never flips silently between runs
//! (a keychain that is temporarily locked must not make keys "disappear").
//! `OPENDIVE_SECRETS=file|keychain` overrides the choice (tests, power users).

use crate::error::{CmdError, CmdResult, blocking};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tauri::State;

pub const SERVICE: &str = "OpenDive";
const BACKEND_FILE: &str = "secrets-backend";
const SECRETS_FILE: &str = "secrets.json";
const KEYCHAIN_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
    Keychain,
    File,
}

impl Backend {
    fn parse(s: &str) -> Option<Self> {
        match s.trim() {
            "keychain" => Some(Self::Keychain),
            "file" => Some(Self::File),
            _ => None,
        }
    }
    fn as_str(self) -> &'static str {
        match self {
            Self::Keychain => "keychain",
            Self::File => "file",
        }
    }
}

pub struct Secrets {
    dir: PathBuf,
    backend: OnceLock<Backend>,
    file_lock: Mutex<()>,
    /// Probe used to decide whether a keychain is reachable (swapped in tests).
    probe: Box<dyn Fn() -> bool + Send + Sync>,
}

pub type SecretsState = Arc<Secrets>;

fn validate_name(name: &str) -> CmdResult<()> {
    if name.is_empty() || name.len() > 256 || name.chars().any(|c| c.is_control()) {
        return Err(CmdError::invalid(
            "secret name must be 1..256 printable characters",
        ));
    }
    Ok(())
}

/// Run a keychain call on its own thread with a timeout: a Secret Service
/// daemon that is missing or stuck must not hang the command forever.
fn with_timeout<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(f());
    });
    rx.recv_timeout(KEYCHAIN_TIMEOUT).ok()
}

/// Read-only probe: looking up a missing entry needs no unlock prompt and
/// writes nothing, so it is safe on a real desktop.
fn keychain_reachable() -> bool {
    with_timeout(
        || match keyring::Entry::new(SERVICE, "__opendive_probe__") {
            Ok(e) => matches!(e.get_password(), Ok(_) | Err(keyring::Error::NoEntry)),
            Err(_) => false,
        },
    )
    .unwrap_or(false)
}

fn keychain_err(e: keyring::Error) -> CmdError {
    CmdError::new("keychain", format!("OS keychain error: {e}"))
}

impl Secrets {
    pub fn new(dir: PathBuf) -> Self {
        Self::with_probe(dir, Box::new(keychain_reachable))
    }

    pub fn with_probe(dir: PathBuf, probe: Box<dyn Fn() -> bool + Send + Sync>) -> Self {
        Self {
            dir,
            backend: OnceLock::new(),
            file_lock: Mutex::new(()),
            probe,
        }
    }

    pub fn backend(&self) -> Backend {
        *self.backend.get_or_init(|| self.choose_backend())
    }

    fn choose_backend(&self) -> Backend {
        if let Some(b) = std::env::var("OPENDIVE_SECRETS")
            .ok()
            .as_deref()
            .and_then(Backend::parse)
        {
            return b;
        }
        let marker = self.dir.join(BACKEND_FILE);
        if let Some(b) = std::fs::read_to_string(&marker)
            .ok()
            .as_deref()
            .and_then(Backend::parse)
        {
            return b;
        }
        // An existing secrets file means we already used the file backend.
        let b = if self.dir.join(SECRETS_FILE).exists() || !(self.probe)() {
            Backend::File
        } else {
            Backend::Keychain
        };
        let _ = std::fs::create_dir_all(&self.dir);
        if let Err(e) = std::fs::write(&marker, b.as_str()) {
            log::warn!("secrets: could not persist backend choice: {e}");
        }
        log::info!("secrets: using backend {}", b.as_str());
        b
    }

    pub fn get(&self, name: &str) -> CmdResult<Option<String>> {
        validate_name(name)?;
        match self.backend() {
            Backend::File => Ok(self.read_file()?.remove(name)),
            Backend::Keychain => {
                let name = name.to_string();
                with_timeout(move || {
                    let e = keyring::Entry::new(SERVICE, &name).map_err(keychain_err)?;
                    match e.get_password() {
                        Ok(v) => Ok(Some(v)),
                        Err(keyring::Error::NoEntry) => Ok(None),
                        Err(e) => Err(keychain_err(e)),
                    }
                })
                .unwrap_or_else(|| Err(CmdError::new("keychain", "OS keychain did not answer")))
            }
        }
    }

    pub fn set(&self, name: &str, value: &str) -> CmdResult<()> {
        validate_name(name)?;
        match self.backend() {
            Backend::File => {
                let _g = self.file_lock.lock().unwrap_or_else(|p| p.into_inner());
                let mut map = self.read_file()?;
                map.insert(name.to_string(), value.to_string());
                self.write_file(&map)
            }
            Backend::Keychain => {
                let (name, value) = (name.to_string(), value.to_string());
                with_timeout(move || {
                    keyring::Entry::new(SERVICE, &name)
                        .and_then(|e| e.set_password(&value))
                        .map_err(keychain_err)
                })
                .unwrap_or_else(|| Err(CmdError::new("keychain", "OS keychain did not answer")))
            }
        }
    }

    pub fn delete(&self, name: &str) -> CmdResult<()> {
        validate_name(name)?;
        match self.backend() {
            Backend::File => {
                let _g = self.file_lock.lock().unwrap_or_else(|p| p.into_inner());
                let mut map = self.read_file()?;
                if map.remove(name).is_some() {
                    self.write_file(&map)?;
                }
                Ok(())
            }
            Backend::Keychain => {
                let name = name.to_string();
                with_timeout(move || {
                    let e = keyring::Entry::new(SERVICE, &name).map_err(keychain_err)?;
                    match e.delete_credential() {
                        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                        Err(e) => Err(keychain_err(e)),
                    }
                })
                .unwrap_or_else(|| Err(CmdError::new("keychain", "OS keychain did not answer")))
            }
        }
    }

    fn file_path(&self) -> PathBuf {
        self.dir.join(SECRETS_FILE)
    }

    fn read_file(&self) -> CmdResult<BTreeMap<String, String>> {
        match std::fs::read(self.file_path()) {
            Ok(bytes) => {
                #[derive(serde::Deserialize)]
                struct F {
                    secrets: BTreeMap<String, String>,
                }
                Ok(serde_json::from_slice::<F>(&bytes)
                    .map_err(|e| CmdError::new("io", format!("secrets file is corrupt: {e}")))?
                    .secrets)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e.into()),
        }
    }

    fn write_file(&self, map: &BTreeMap<String, String>) -> CmdResult<()> {
        std::fs::create_dir_all(&self.dir)?;
        let body = serde_json::json!({
            "_note": "OpenDive secrets stored without an OS keychain. NOT encrypted: protected only by file permissions (owner read/write).",
            "secrets": map,
        });
        let tmp = self.dir.join(format!("{SECRETS_FILE}.tmp"));
        write_private(&tmp, serde_json::to_string_pretty(&body)?.as_bytes())?;
        std::fs::rename(&tmp, self.file_path())?;
        Ok(())
    }
}

/// Create/truncate a file readable and writable by the owner only.
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        f.set_permissions(std::fs::Permissions::from_mode(0o600))?;
    }
    f.write_all(bytes)?;
    f.sync_all()
}

// ───────────────────────────── commands ─────────────────────────────

#[tauri::command]
pub async fn secrets_get(
    state: State<'_, SecretsState>,
    name: String,
) -> CmdResult<Option<String>> {
    let s = state.inner().clone();
    blocking(move || s.get(&name)).await
}

#[tauri::command]
pub async fn secrets_set(
    state: State<'_, SecretsState>,
    name: String,
    value: String,
) -> CmdResult<()> {
    let s = state.inner().clone();
    blocking(move || s.set(&name, &value)).await
}

#[tauri::command]
pub async fn secrets_delete(state: State<'_, SecretsState>, name: String) -> CmdResult<()> {
    let s = state.inner().clone();
    blocking(move || s.delete(&name)).await
}

#[tauri::command]
pub async fn secrets_backend(state: State<'_, SecretsState>) -> CmdResult<Backend> {
    let s = state.inner().clone();
    blocking(move || Ok(s.backend())).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file_store(dir: &Path) -> Secrets {
        Secrets::with_probe(dir.to_path_buf(), Box::new(|| false))
    }

    #[test]
    fn file_backend_roundtrip_and_permissions() {
        let d = tempfile::tempdir().unwrap();
        let s = file_store(d.path());
        assert_eq!(s.backend(), Backend::File);
        assert_eq!(s.get("openai").unwrap(), None);
        s.set("openai", "sk-1").unwrap();
        s.set("anthropic", "sk-2").unwrap();
        assert_eq!(s.get("openai").unwrap().as_deref(), Some("sk-1"));
        s.delete("openai").unwrap();
        s.delete("missing").unwrap();
        assert_eq!(s.get("openai").unwrap(), None);
        assert_eq!(s.get("anthropic").unwrap().as_deref(), Some("sk-2"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let m = std::fs::metadata(d.path().join(SECRETS_FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(m & 0o777, 0o600);
        }
    }

    #[test]
    fn backend_choice_is_remembered() {
        if std::env::var_os("OPENDIVE_SECRETS").is_some() {
            return;
        }
        let d = tempfile::tempdir().unwrap();
        assert_eq!(file_store(d.path()).backend(), Backend::File);
        // A later run where a keychain *is* reachable keeps the file backend.
        let s = Secrets::with_probe(d.path().to_path_buf(), Box::new(|| true));
        assert_eq!(s.backend(), Backend::File);

        let d2 = tempfile::tempdir().unwrap();
        let s = Secrets::with_probe(d2.path().to_path_buf(), Box::new(|| true));
        assert_eq!(s.backend(), Backend::Keychain);
        assert_eq!(
            std::fs::read_to_string(d2.path().join(BACKEND_FILE)).unwrap(),
            "keychain"
        );
    }

    #[test]
    fn rejects_bad_names() {
        let d = tempfile::tempdir().unwrap();
        let s = file_store(d.path());
        assert!(s.get("").is_err());
        assert!(s.set("a\nb", "x").is_err());
    }
}
