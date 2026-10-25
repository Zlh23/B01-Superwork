//! Codex Harness Runtime — WorkspaceIsolation.
//!
//! Creates one managed Git worktree **and** local branch `ticket/<ticketId>` per
//! live, bound ticket from an explicitly configured repository root and baseline
//! commit (default configured `HEAD`). Destinations and branch names are generated
//! under a managed root keyed by validated ticket id — **never** model-controlled.
//!
//! Public API: [`WorkspaceIsolationService::create_workspace`],
//! get/status/list, [`checkpoint_commit`](WorkspaceIsolationService::checkpoint_commit),
//! [`safe_undo_revert`](WorkspaceIsolationService::safe_undo_revert),
//! [`remote_cleanup_eligibility`](WorkspaceIsolationService::remote_cleanup_eligibility),
//! and [`get_workspace_root_for_writes`](WorkspaceIsolationService::get_workspace_root_for_writes).
//!
//! # Safety
//! - Authenticate via Ticketing live execution context + open review gate.
//! - Prove main HEAD + porcelain=v2 -z unchanged across create; never reset/clean main.
//! - Checkpoint commits only on the ticket branch; undo is `git revert` only
//!   (no reset / force-push). Local branches may be retained indefinitely.
//! - Remote sync is observation + config only by default (`push_authorized=false`).
//!   Remote branch cleanup is eligible only after the tip is reachable from the
//!   configured main branch **and** push is explicitly authorized.
//! - Partial/unknown Git outcomes → fail closed, retain evidence, no auto-clean.
//!
//! # Feature `test-support`
//! Non-default. Enables Git / create failpoints. Never enable in production.

#![deny(clippy::all)]
#![allow(clippy::module_inception)]

mod error;
mod git;
mod paths;
mod service;
mod store;
mod types;

pub use error::{WorkspaceIsolationError, WorkspaceIsolationResult};
pub use git::{GitFailpoints, GitHelper, MainCheckoutSnapshot};
pub use paths::{
    assert_managed_outside_repo, assert_paths_disjoint, prepare_operator_directory,
    ticket_branch_name, validate_canonical_root,
};
pub use service::{CreateFailpoints, SharedWorkspaceIsolation, WorkspaceIsolationService};
pub use types::{
    RemoteCleanupEligibility, RemoteSyncState, TicketId, WorkspaceId, WorkspaceIsolationConfig,
    WorkspaceRecord, WorkspaceState, WorkspaceStatus,
};
