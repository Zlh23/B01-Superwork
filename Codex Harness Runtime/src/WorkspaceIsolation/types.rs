use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

pub type WorkspaceId = String;
pub type TicketId = String;

/// Ready for ToolHarness writes, or frozen after unknown side effects.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceState {
    /// Creation in progress; not yet mapped. Not writable.
    Creating,
    /// Successfully created and mapped. Writable unless PatchApplication freeze.
    Ready,
    /// Partial / unknown `git worktree add` (or dirt proof failed). Blocking; no auto-clean.
    BlockedPartial,
    /// Workspace marked frozen-unknown (writes denied via freeze / status).
    FrozenUnknown,
}

/// Safe remote sync observation — never implies an automatic push happened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteSyncState {
    /// No remote name configured; local branch only.
    NotConfigured,
    /// Remote configured but operator has not authorized push (default).
    PushNotAuthorized,
    /// Authorized and last observed remote tip matches local tip.
    Synced,
    /// Both tips known and differ.
    Diverged,
    /// Remote tip could not be proven (missing ref / query failure).
    RemoteUnknown,
}

/// Operator-configured roots. Model never supplies the worktree destination.
#[derive(Debug, Clone)]
pub struct WorkspaceIsolationConfig {
    /// Canonical Git repository root (main checkout). Absolute, non-symlink.
    pub repository_root: PathBuf,
    /// Managed parent directory for generated worktrees (outside the main checkout).
    pub managed_worktree_root: PathBuf,
    /// Durable SQLite manifest directory.
    pub data_dir: PathBuf,
    /// Default baseline ref when caller omits one (resolved to a commit hash).
    pub default_baseline_ref: String,
    /// Bound on each Git subprocess (kill on expiry). This phase has no async cancel token.
    pub git_timeout: Duration,
    /// Optional remote name (e.g. `origin`). Absence → [`RemoteSyncState::NotConfigured`].
    pub remote_name: Option<String>,
    /// Explicit operator authorization to push ticket branches. Default **false**.
    pub push_authorized: bool,
    /// Target main branch name used only for post-merge reachability checks (default `main`).
    pub main_branch_name: String,
}

impl WorkspaceIsolationConfig {
    pub fn with_defaults(
        repository_root: PathBuf,
        managed_worktree_root: PathBuf,
        data_dir: PathBuf,
    ) -> Self {
        Self {
            repository_root,
            managed_worktree_root,
            data_dir,
            default_baseline_ref: "HEAD".into(),
            git_timeout: Duration::from_secs(60),
            remote_name: None,
            push_authorized: false,
            main_branch_name: "main".into(),
        }
    }
}

/// Durable workspace manifest row (narrow public view).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceRecord {
    pub workspace_id: WorkspaceId,
    pub ticket_id: TicketId,
    /// Controlled local branch `ticket/<ticketId>` — never model-supplied.
    pub branch_name: String,
    pub baseline_commit: String,
    /// Tip of the ticket branch as last durably recorded (create / checkpoint / revert).
    pub last_local_commit: String,
    pub repository_root: PathBuf,
    pub worktree_root: PathBuf,
    pub created_at: OffsetDateTime,
    pub state: WorkspaceState,
    /// Diagnostic text retained on BlockedPartial / FrozenUnknown (no secrets).
    pub evidence: Option<String>,
}

/// Eligibility to delete a remote ticket branch after human merge (no push here).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteCleanupEligibility {
    pub branch_name: String,
    pub last_local_commit: String,
    pub main_branch_name: String,
    pub reachable_from_main: bool,
    pub push_authorized: bool,
    pub remote_configured: bool,
    /// True only when reachable + remote configured + push authorized.
    pub may_delete_remote_branch: bool,
    pub reason: String,
}

/// Status snapshot returned by [`crate::WorkspaceIsolationService::status`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceStatus {
    pub record: WorkspaceRecord,
    /// True when a PatchApplication freeze marker is present under the worktree.
    pub freeze_marker_present: bool,
    /// True when ToolHarness writes must be denied (FrozenUnknown or freeze marker).
    pub writes_denied: bool,
    pub last_local_commit: String,
    pub last_remote_commit: Option<String>,
    pub remote_sync: RemoteSyncState,
}
