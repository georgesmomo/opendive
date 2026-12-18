//! One error type for every command: serialised as `{ message, code }` so the
//! TS bridge can surface a readable message (`err.message`) and branch on `code`.

use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CmdError {
    pub message: String,
    /// Stable machine code: `invalid-input`, `not-found`, `io`, `db`, `keychain`,
    /// `network`, `unsupported`, `not-available`, `permission`, `internal`, …
    pub code: String,
}

impl CmdError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: code.to_string(),
        }
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid-input", message)
    }
    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new("not-found", message)
    }
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("internal", message)
    }
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new("unsupported", message)
    }
    pub fn not_available(what: &str) -> Self {
        Self::new(
            "not-available",
            format!(
                "{what} is not available yet in this build of OpenDive (native module pending)"
            ),
        )
    }
}

impl std::fmt::Display for CmdError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({})", self.message, self.code)
    }
}

impl std::error::Error for CmdError {}

impl From<std::io::Error> for CmdError {
    fn from(e: std::io::Error) -> Self {
        let code = match e.kind() {
            std::io::ErrorKind::NotFound => "not-found",
            std::io::ErrorKind::PermissionDenied => "permission",
            _ => "io",
        };
        Self::new(code, e.to_string())
    }
}

impl From<rusqlite::Error> for CmdError {
    fn from(e: rusqlite::Error) -> Self {
        Self::new("db", e.to_string())
    }
}

impl From<serde_json::Error> for CmdError {
    fn from(e: serde_json::Error) -> Self {
        Self::new("invalid-input", e.to_string())
    }
}

impl From<tauri::Error> for CmdError {
    fn from(e: tauri::Error) -> Self {
        Self::internal(e.to_string())
    }
}

impl From<zip::result::ZipError> for CmdError {
    fn from(e: zip::result::ZipError) -> Self {
        Self::new("invalid-input", format!("zip: {e}"))
    }
}

pub type CmdResult<T> = Result<T, CmdError>;

/// Run blocking work off the async runtime's worker threads.
pub async fn blocking<T, F>(f: F) -> CmdResult<T>
where
    F: FnOnce() -> CmdResult<T> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| CmdError::internal(format!("worker thread failed: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_message_and_code() {
        let e = CmdError::invalid("bad id");
        assert_eq!(
            serde_json::to_string(&e).unwrap(),
            r#"{"message":"bad id","code":"invalid-input"}"#
        );
    }

    #[test]
    fn io_not_found_maps_code() {
        let e: CmdError = std::io::Error::from(std::io::ErrorKind::NotFound).into();
        assert_eq!(e.code, "not-found");
    }
}
