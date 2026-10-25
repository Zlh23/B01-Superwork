use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection};
use time::OffsetDateTime;

use crate::error::{WorkspaceIsolationError, WorkspaceIsolationResult};
use crate::types::{WorkspaceId, WorkspaceRecord, WorkspaceState};

// Schema persists branch_name + last_local_commit for ticket branches.

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS workspaces (
    workspace_id TEXT PRIMARY KEY NOT NULL,
    ticket_id TEXT NOT NULL UNIQUE,
    branch_name TEXT NOT NULL,
    baseline_commit TEXT NOT NULL,
    last_local_commit TEXT NOT NULL,
    repository_root TEXT NOT NULL,
    worktree_root TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    state TEXT NOT NULL,
    evidence TEXT
);
"#;

pub struct WorkspaceStore {
    conn: Mutex<Connection>,
}

impl WorkspaceStore {
    pub fn open(data_dir: &Path) -> WorkspaceIsolationResult<Self> {
        std::fs::create_dir_all(data_dir).map_err(|e| {
            WorkspaceIsolationError::Storage(format!("create data_dir {}: {e}", data_dir.display()))
        })?;
        let db_path = data_dir.join("workspace_isolation.sqlite");
        let conn = Connection::open(&db_path).map_err(|e| {
            WorkspaceIsolationError::Storage(format!("open {}: {e}", db_path.display()))
        })?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=FULL;
             PRAGMA foreign_keys=ON;",
        )?;
        conn.execute_batch(SCHEMA)?;
        migrate_schema(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn with_transaction<T>(
        &self,
        f: impl FnOnce(&Connection) -> WorkspaceIsolationResult<T>,
    ) -> WorkspaceIsolationResult<T> {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| WorkspaceIsolationError::Storage("store mutex poisoned".into()))?;
        let tx = guard
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| WorkspaceIsolationError::Storage(e.to_string()))?;
        let result = f(&tx)?;
        tx.commit()
            .map_err(|e| WorkspaceIsolationError::Storage(e.to_string()))?;
        Ok(result)
    }

    pub fn insert(&self, tx: &Connection, row: &WorkspaceRecord) -> WorkspaceIsolationResult<()> {
        tx.execute(
            "INSERT INTO workspaces (
                workspace_id, ticket_id, branch_name, baseline_commit, last_local_commit,
                repository_root, worktree_root, created_at, state, evidence
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
            params![
                row.workspace_id,
                row.ticket_id,
                row.branch_name,
                row.baseline_commit,
                row.last_local_commit,
                path_str(&row.repository_root)?,
                path_str(&row.worktree_root)?,
                row.created_at
                    .format(&time::format_description::well_known::Rfc3339)
                    .map_err(|e| WorkspaceIsolationError::Storage(e.to_string()))?,
                state_str(row.state),
                row.evidence,
            ],
        )?;
        Ok(())
    }

    pub fn update_state(
        &self,
        tx: &Connection,
        workspace_id: &str,
        state: WorkspaceState,
        evidence: Option<&str>,
        baseline_commit: Option<&str>,
    ) -> WorkspaceIsolationResult<()> {
        if let Some(baseline) = baseline_commit {
            tx.execute(
                "UPDATE workspaces SET state=?1, evidence=?2, baseline_commit=?3,
                 last_local_commit=COALESCE(NULLIF(last_local_commit,''), ?3)
                 WHERE workspace_id=?4",
                params![state_str(state), evidence, baseline, workspace_id],
            )?;
        } else {
            tx.execute(
                "UPDATE workspaces SET state=?1, evidence=?2 WHERE workspace_id=?3",
                params![state_str(state), evidence, workspace_id],
            )?;
        }
        Ok(())
    }

    pub fn update_last_local_commit(
        &self,
        tx: &Connection,
        workspace_id: &str,
        last_local_commit: &str,
    ) -> WorkspaceIsolationResult<()> {
        tx.execute(
            "UPDATE workspaces SET last_local_commit=?1 WHERE workspace_id=?2",
            params![last_local_commit, workspace_id],
        )?;
        Ok(())
    }

    pub fn get_by_ticket(
        &self,
        tx: &Connection,
        ticket_id: &str,
    ) -> WorkspaceIsolationResult<Option<WorkspaceRecord>> {
        let mut stmt = tx.prepare(
            "SELECT workspace_id, ticket_id, branch_name, baseline_commit, last_local_commit,
                    repository_root, worktree_root, created_at, state, evidence
             FROM workspaces WHERE ticket_id=?1",
        )?;
        let mut rows = stmt.query(params![ticket_id])?;
        match rows.next()? {
            Some(row) => Ok(Some(read_row(row)?)),
            None => Ok(None),
        }
    }

    pub fn get_by_id(
        &self,
        tx: &Connection,
        workspace_id: &str,
    ) -> WorkspaceIsolationResult<Option<WorkspaceRecord>> {
        let mut stmt = tx.prepare(
            "SELECT workspace_id, ticket_id, branch_name, baseline_commit, last_local_commit,
                    repository_root, worktree_root, created_at, state, evidence
             FROM workspaces WHERE workspace_id=?1",
        )?;
        let mut rows = stmt.query(params![workspace_id])?;
        match rows.next()? {
            Some(row) => Ok(Some(read_row(row)?)),
            None => Ok(None),
        }
    }

    pub fn list(&self, tx: &Connection) -> WorkspaceIsolationResult<Vec<WorkspaceRecord>> {
        let mut stmt = tx.prepare(
            "SELECT workspace_id, ticket_id, branch_name, baseline_commit, last_local_commit,
                    repository_root, worktree_root, created_at, state, evidence
             FROM workspaces ORDER BY created_at ASC",
        )?;
        let iter = stmt.query_map([], |row| Ok(read_row(row)))?;
        let mut out = Vec::new();
        for item in iter {
            out.push(item??);
        }
        Ok(out)
    }
}

fn migrate_schema(conn: &Connection) -> WorkspaceIsolationResult<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(workspaces)")?;
    let cols: Vec<String> = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<Result<Vec<_>, _>>()?;
    if !cols.iter().any(|c| c == "branch_name") {
        conn.execute(
            "ALTER TABLE workspaces ADD COLUMN branch_name TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    if !cols.iter().any(|c| c == "last_local_commit") {
        conn.execute(
            "ALTER TABLE workspaces ADD COLUMN last_local_commit TEXT NOT NULL DEFAULT ''",
            [],
        )?;
        // Backfill from baseline when possible.
        conn.execute(
            "UPDATE workspaces SET last_local_commit = baseline_commit
             WHERE last_local_commit = '' OR last_local_commit IS NULL",
            [],
        )?;
    }
    Ok(())
}

fn read_row(row: &rusqlite::Row<'_>) -> Result<WorkspaceRecord, WorkspaceIsolationError> {
    let created_raw: String = row.get(7)?;
    let created_at =
        OffsetDateTime::parse(&created_raw, &time::format_description::well_known::Rfc3339)
            .map_err(|e| WorkspaceIsolationError::Storage(format!("bad created_at: {e}")))?;
    let state_raw: String = row.get(8)?;
    let baseline: String = row.get(3)?;
    let mut last_local: String = row.get(4)?;
    if last_local.is_empty() {
        last_local = baseline.clone();
    }
    Ok(WorkspaceRecord {
        workspace_id: row.get(0)?,
        ticket_id: row.get(1)?,
        branch_name: row.get(2)?,
        baseline_commit: baseline,
        last_local_commit: last_local,
        repository_root: PathBuf::from(row.get::<_, String>(5)?),
        worktree_root: PathBuf::from(row.get::<_, String>(6)?),
        created_at,
        state: parse_state(&state_raw)?,
        evidence: row.get(9)?,
    })
}

fn path_str(path: &Path) -> WorkspaceIsolationResult<String> {
    path.to_str()
        .map(|s| s.to_string())
        .ok_or_else(|| WorkspaceIsolationError::UnsafePath("path is not valid UTF-8".into()))
}

fn state_str(s: WorkspaceState) -> &'static str {
    match s {
        WorkspaceState::Creating => "creating",
        WorkspaceState::Ready => "ready",
        WorkspaceState::BlockedPartial => "blocked_partial",
        WorkspaceState::FrozenUnknown => "frozen_unknown",
    }
}

fn parse_state(s: &str) -> WorkspaceIsolationResult<WorkspaceState> {
    match s {
        "creating" => Ok(WorkspaceState::Creating),
        "ready" => Ok(WorkspaceState::Ready),
        "blocked_partial" => Ok(WorkspaceState::BlockedPartial),
        "frozen_unknown" => Ok(WorkspaceState::FrozenUnknown),
        other => Err(WorkspaceIsolationError::Storage(format!(
            "unknown workspace state: {other}"
        ))),
    }
}

#[allow(dead_code)]
pub type WorkspaceIdRef = WorkspaceId;
