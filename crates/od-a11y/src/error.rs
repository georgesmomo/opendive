/// Errors returned by [`crate::snapshot`].
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// No accessibility backend on this OS / build.
    #[error("accessibility is not supported on this platform")]
    Unsupported,
    /// The backend exists but cannot be reached (no AT-SPI bus, UIA init failed, …).
    #[error("accessibility backend unavailable: {0}")]
    Unavailable(String),
    /// macOS: the process is not trusted for Accessibility (System Settings ›
    /// Privacy & Security › Accessibility).
    #[error("accessibility permission not granted: {0}")]
    PermissionDenied(String),
    /// Scope `active-window` but no focused top-level window could be found (or the
    /// focused application did not answer within the time budget).
    #[error("no active window found{0}")]
    NoActiveWindow(String),
    /// Any other backend failure.
    #[error("accessibility backend error: {0}")]
    Backend(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    /// Stable machine-readable code, handy for the Tauri layer.
    pub fn code(&self) -> &'static str {
        match self {
            Error::Unsupported => "unsupported",
            Error::Unavailable(_) => "unavailable",
            Error::PermissionDenied(_) => "permission-denied",
            Error::NoActiveWindow(_) => "no-active-window",
            Error::Backend(_) => "backend",
        }
    }
}

impl serde::Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}
