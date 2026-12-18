//! History: sessions + audit log in SQLite (`<app data dir>/history.sqlite3`).
//! WAL journal, schema migrations keyed on `PRAGMA user_version`, every call
//! runs on a blocking worker thread (never on the main/UI thread).

use crate::error::{CmdResult, blocking};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<i64>,
    pub at: f64,
    pub session_id: String,
    pub kind: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub id: String,
    pub started_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<f64>,
    pub title: String,
    pub mode: String,
    pub input_tokens: f64,
    pub output_tokens: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditQuery {
    pub session_id: Option<String>,
    pub limit: Option<u32>,
    /// Only entries strictly older than this timestamp (ms).
    pub before: Option<f64>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionsQuery {
    pub limit: Option<u32>,
}

const DEFAULT_LIMIT: u32 = 200;
const MAX_LIMIT: u32 = 10_000;

/// Ordered migrations; index + 1 = resulting `user_version`. Append only.
const MIGRATIONS: &[&str] = &[
    // v1
    "CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        title TEXT NOT NULL,
        mode TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL
     );
     CREATE INDEX sessions_started ON sessions(started_at DESC);
     CREATE TABLE audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail TEXT,
        model TEXT
     );
     CREATE INDEX audit_session_at ON audit(session_id, at DESC);
     CREATE INDEX audit_at ON audit(at DESC);",
];

pub struct History {
    conn: Mutex<Connection>,
}

pub type HistoryState = Arc<History>;

fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current.max(0) as usize) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (i + 1) as i64)?;
        tx.commit()?;
    }
    Ok(())
}

impl History {
    pub fn open(path: &Path) -> CmdResult<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let mut conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        migrate(&mut conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    #[cfg(test)]
    pub fn in_memory() -> Self {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        Self {
            conn: Mutex::new(conn),
        }
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn append_audit(&self, e: &AuditEntry) -> CmdResult<i64> {
        let detail = e.detail.as_ref().map(serde_json::to_string).transpose()?;
        let c = self.conn();
        c.execute(
            "INSERT INTO audit (at, session_id, kind, summary, detail, model) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![e.at as i64, e.session_id, e.kind, e.summary, detail, e.model],
        )?;
        Ok(c.last_insert_rowid())
    }

    pub fn audit(&self, q: &AuditQuery) -> CmdResult<Vec<AuditEntry>> {
        let limit = q.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let before = q.before.map(|b| b as i64).unwrap_or(i64::MAX);
        let c = self.conn();
        let mut st = c.prepare_cached(
            "SELECT id, at, session_id, kind, summary, detail, model FROM audit
             WHERE (?1 IS NULL OR session_id = ?1) AND at < ?2
             ORDER BY at DESC, id DESC LIMIT ?3",
        )?;
        let rows = st.query_map(params![q.session_id, before, limit], |r| {
            let detail: Option<String> = r.get(5)?;
            Ok(AuditEntry {
                id: Some(r.get(0)?),
                at: r.get::<_, i64>(1)? as f64,
                session_id: r.get(2)?,
                kind: r.get(3)?,
                summary: r.get(4)?,
                detail: detail.and_then(|d| serde_json::from_str(&d).ok()),
                model: r.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn upsert_session(&self, s: &SessionRecord) -> CmdResult<()> {
        self.conn().execute(
            "INSERT INTO sessions (id, started_at, ended_at, title, mode, input_tokens, output_tokens, cost_usd)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at, ended_at = excluded.ended_at,
               title = excluded.title, mode = excluded.mode, input_tokens = excluded.input_tokens,
               output_tokens = excluded.output_tokens, cost_usd = excluded.cost_usd",
            params![
                s.id,
                s.started_at as i64,
                s.ended_at.map(|v| v as i64),
                s.title,
                s.mode,
                s.input_tokens as i64,
                s.output_tokens as i64,
                s.cost_usd
            ],
        )?;
        Ok(())
    }

    pub fn sessions(&self, q: &SessionsQuery) -> CmdResult<Vec<SessionRecord>> {
        let limit = q.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let c = self.conn();
        let mut st = c.prepare_cached(
            "SELECT id, started_at, ended_at, title, mode, input_tokens, output_tokens, cost_usd
             FROM sessions ORDER BY started_at DESC LIMIT ?1",
        )?;
        let rows = st.query_map(params![limit], |r| {
            Ok(SessionRecord {
                id: r.get(0)?,
                started_at: r.get::<_, i64>(1)? as f64,
                ended_at: r.get::<_, Option<i64>>(2)?.map(|v| v as f64),
                title: r.get(3)?,
                mode: r.get(4)?,
                input_tokens: r.get::<_, i64>(5)? as f64,
                output_tokens: r.get::<_, i64>(6)? as f64,
                cost_usd: r.get(7)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub fn clear(&self) -> CmdResult<()> {
        let c = self.conn();
        c.execute_batch("DELETE FROM audit; DELETE FROM sessions;")?;
        // Shrink the file; ignore failure (e.g. another reader).
        let _ = c.execute_batch("VACUUM;");
        Ok(())
    }

    #[cfg(test)]
    fn user_version(&self) -> i64 {
        self.conn()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap()
    }
}

// ───────────────────────────── commands ─────────────────────────────

#[tauri::command]
pub async fn history_append_audit(
    state: State<'_, HistoryState>,
    entry: AuditEntry,
) -> CmdResult<()> {
    let h = state.inner().clone();
    blocking(move || h.append_audit(&entry).map(|_| ())).await
}

#[tauri::command]
pub async fn history_audit(
    state: State<'_, HistoryState>,
    query: Option<AuditQuery>,
) -> CmdResult<Vec<AuditEntry>> {
    let h = state.inner().clone();
    blocking(move || h.audit(&query.unwrap_or_default())).await
}

#[tauri::command]
pub async fn history_upsert_session(
    state: State<'_, HistoryState>,
    session: SessionRecord,
) -> CmdResult<()> {
    let h = state.inner().clone();
    blocking(move || h.upsert_session(&session)).await
}

#[tauri::command]
pub async fn history_sessions(
    state: State<'_, HistoryState>,
    query: Option<SessionsQuery>,
) -> CmdResult<Vec<SessionRecord>> {
    let h = state.inner().clone();
    blocking(move || h.sessions(&query.unwrap_or_default())).await
}

#[tauri::command]
pub async fn history_clear(state: State<'_, HistoryState>) -> CmdResult<()> {
    let h = state.inner().clone();
    blocking(move || h.clear()).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(at: f64, sid: &str, kind: &str) -> AuditEntry {
        AuditEntry {
            id: None,
            at,
            session_id: sid.into(),
            kind: kind.into(),
            summary: format!("{kind} at {at}"),
            detail: Some(serde_json::json!({ "x": at })),
            model: None,
        }
    }

    #[test]
    fn audit_roundtrip_filter_and_order() {
        let h = History::in_memory();
        assert_eq!(h.user_version(), MIGRATIONS.len() as i64);
        h.append_audit(&entry(1.0, "a", "tool-call")).unwrap();
        h.append_audit(&entry(2.0, "b", "error")).unwrap();
        h.append_audit(&entry(3.0, "a", "blocked")).unwrap();
        let all = h.audit(&AuditQuery::default()).unwrap();
        assert_eq!(
            all.iter().map(|e| e.at).collect::<Vec<_>>(),
            vec![3.0, 2.0, 1.0]
        );
        assert_eq!(all[0].detail, Some(serde_json::json!({ "x": 3.0 })));
        let a = h
            .audit(&AuditQuery {
                session_id: Some("a".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(a.len(), 2);
        let older = h
            .audit(&AuditQuery {
                before: Some(3.0),
                limit: Some(1),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(older.len(), 1);
        assert_eq!(older[0].at, 2.0);
    }

    #[test]
    fn sessions_upsert_and_clear() {
        let h = History::in_memory();
        let mut s = SessionRecord {
            id: "s1".into(),
            started_at: 10.0,
            ended_at: None,
            title: "t".into(),
            mode: "act".into(),
            input_tokens: 1.0,
            output_tokens: 2.0,
            cost_usd: None,
        };
        h.upsert_session(&s).unwrap();
        s.ended_at = Some(20.0);
        s.cost_usd = Some(0.5);
        h.upsert_session(&s).unwrap();
        let all = h.sessions(&SessionsQuery::default()).unwrap();
        assert_eq!(all, vec![s]);
        h.append_audit(&entry(1.0, "s1", "x")).unwrap();
        h.clear().unwrap();
        assert!(h.sessions(&SessionsQuery::default()).unwrap().is_empty());
        assert!(h.audit(&AuditQuery::default()).unwrap().is_empty());
    }

    #[test]
    fn reopen_file_keeps_data_and_version() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("h.sqlite3");
        History::open(&p)
            .unwrap()
            .append_audit(&entry(5.0, "z", "k"))
            .unwrap();
        let h = History::open(&p).unwrap();
        assert_eq!(h.user_version(), 1);
        assert_eq!(h.audit(&AuditQuery::default()).unwrap().len(), 1);
    }
}
