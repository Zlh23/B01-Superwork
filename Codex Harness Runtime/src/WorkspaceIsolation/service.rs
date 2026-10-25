use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[cfg(feature = "test-support")]
use std::sync::Mutex;

use codex_harness_runtime::{
    ActorContext, ReviewGate, SessionContext, TicketService, TicketStatus,
};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::error::{WorkspaceIsolationError, WorkspaceIsolationResult};
use crate::git::{snapshots_equal, GitHelper};
use crate::paths::{
    assert_managed_outside_repo, ticket_branch_name, validate_canonical_root,
    validate_ticket_id_for_path, worktree_destination,
};
use crate::store::WorkspaceStore;
use crate::types::{
    RemoteCleanupEligibility, RemoteSyncState, WorkspaceIsolationConfig, WorkspaceRecord,
    WorkspaceState, WorkspaceStatus,
};

// CreateWorkspace now allocates ticket/<id> branches; checkpoint/revert are additive-only.

/// Create-path failpoints (test-support only). Never a default feature.
#[derive(Debug, Clone, Default)]
pub struct CreateFailpoints {
    /// Fail after worktree proofs, before/during durable Ready persist.
    /// Must leave Ticketing unmapped so ToolHarness cannot apply.
    pub fail_ready_persist: bool,
    /// After Ready is durably confirmed, fail before/instead of Ticketing mapping.
    /// Manifest must be demoted to BlockedPartial; ToolHarness must stay unmapped.
    pub fail_ticketing_mapping: bool,
    /// After Ticketing mapping TX has committed, fail the mapping response path.
    /// Demote must clear any published mapping so ToolHarness cannot write.
    pub fail_after_ticketing_mapping_commit: bool,
}

/// WorkspaceIsolation API: create / get / status / list / checkpoint / safe_undo /
/// remote-cleanup eligibility. Destinations and branch names are derived only from
/// validated ticket ids under the managed root.
///
/// # Create ordering (ToolHarness exposure)
/// After Git proofs succeed, this service **first** durably persists
/// [`WorkspaceState::Ready`] and re-reads it, **then** calls Ticketing
/// `set_workspace_mapping`. ToolHarness only becomes writable once the mapping
/// exists.
pub struct WorkspaceIsolationService {
    config: WorkspaceIsolationConfig,
    tickets: TicketService,
    store: WorkspaceStore,
    git: GitHelper,
    #[cfg(feature = "test-support")]
    create_failpoints: Arc<Mutex<CreateFailpoints>>,
}

impl WorkspaceIsolationService {
    /// Open (or create) the durable manifest and validate configured roots.
    pub fn open(
        config: WorkspaceIsolationConfig,
        tickets: TicketService,
    ) -> WorkspaceIsolationResult<Self> {
        let repo = validate_canonical_root(&config.repository_root, true, "repository_root")?;
        let managed =
            validate_canonical_root(&config.managed_worktree_root, true, "managed_worktree_root")?;
        assert_managed_outside_repo(&repo, &managed)?;
        let git = GitHelper::new();
        let _ = git.resolve_commit(&repo, "HEAD", config.git_timeout)?;
        let store = WorkspaceStore::open(&config.data_dir)?;
        Ok(Self {
            config: WorkspaceIsolationConfig {
                repository_root: repo,
                managed_worktree_root: managed,
                data_dir: config.data_dir,
                default_baseline_ref: config.default_baseline_ref,
                git_timeout: config.git_timeout,
                remote_name: config.remote_name,
                push_authorized: config.push_authorized,
                main_branch_name: config.main_branch_name,
            },
            tickets,
            store,
            git,
            #[cfg(feature = "test-support")]
            create_failpoints: Arc::new(Mutex::new(CreateFailpoints::default())),
        })
    }

    pub fn config(&self) -> &WorkspaceIsolationConfig {
        &self.config
    }

    #[cfg(feature = "test-support")]
    pub fn git_helper(&self) -> &GitHelper {
        &self.git
    }

    #[cfg(feature = "test-support")]
    pub fn set_create_failpoints(&self, fp: CreateFailpoints) {
        *self.create_failpoints.lock().expect("create failpoints") = fp;
    }

    #[cfg(feature = "test-support")]
    pub fn clear_create_failpoints(&self) {
        *self.create_failpoints.lock().expect("create failpoints") = CreateFailpoints::default();
    }

    /// Create one managed `ticket/<ticketId>` branch + worktree for the live session.
    pub fn create_workspace(
        &self,
        session: &SessionContext,
        baseline_ref: Option<&str>,
    ) -> WorkspaceIsolationResult<WorkspaceRecord> {
        let ctx = self
            .tickets
            .get_execution_context(session, None, None)
            .map_err(WorkspaceIsolationError::from)?;
        if ctx.binding.ticket_id != session.ticket_id
            || ctx.binding.agent_id != session.agent_id
            || ctx.binding.session_id != session.session_id
            || ctx.authz_epoch != session.authz_epoch
        {
            return Err(WorkspaceIsolationError::AuthDenied(
                "forged or stale session identity".into(),
            ));
        }
        if matches!(ctx.status, TicketStatus::Resolved | TicketStatus::Withdrawn) {
            return Err(WorkspaceIsolationError::InvalidTicket(format!(
                "ticket {} is terminal",
                session.ticket_id
            )));
        }
        if ctx.review_gate != ReviewGate::Open {
            return Err(WorkspaceIsolationError::ReviewGateClosed);
        }
        if ctx.workspace_hint.is_some() {
            return Err(WorkspaceIsolationError::DuplicateWorkspace(format!(
                "ticket {} already has a durable workspace mapping",
                session.ticket_id
            )));
        }

        let ticket_id = session.ticket_id.clone();
        validate_ticket_id_for_path(&ticket_id)?;
        let branch_name = ticket_branch_name(&ticket_id)?;

        self.store.with_transaction(|tx| {
            if let Some(existing) = self.store.get_by_ticket(tx, &ticket_id)? {
                return Err(WorkspaceIsolationError::AlreadyExists(format!(
                    "ticket {} already has workspace {} state={:?}; reopen reads manifest",
                    ticket_id, existing.workspace_id, existing.state
                )));
            }
            Ok(())
        })?;

        let baseline_ref = baseline_ref.unwrap_or(self.config.default_baseline_ref.as_str());
        let baseline_commit = self.git.resolve_commit(
            &self.config.repository_root,
            baseline_ref,
            self.config.git_timeout,
        )?;

        let dest = worktree_destination(&self.config.managed_worktree_root, &ticket_id)?;
        validate_canonical_root(&dest, false, "worktree destination")?;

        let workspace_id = format!("ws_{}", Uuid::new_v4());
        let created_at = OffsetDateTime::now_utc();
        let creating = WorkspaceRecord {
            workspace_id: workspace_id.clone(),
            ticket_id: ticket_id.clone(),
            branch_name: branch_name.clone(),
            baseline_commit: baseline_commit.clone(),
            last_local_commit: baseline_commit.clone(),
            repository_root: self.config.repository_root.clone(),
            worktree_root: dest.clone(),
            created_at,
            state: WorkspaceState::Creating,
            evidence: None,
        };
        self.store.with_transaction(|tx| {
            self.store.insert(tx, &creating)?;
            Ok(())
        })?;

        let before = match self
            .git
            .snapshot_main(&self.config.repository_root, self.config.git_timeout)
        {
            Ok(s) => s,
            Err(e) => {
                self.mark_blocked(
                    &workspace_id,
                    &format!("failed to snapshot main before worktree add: {e}"),
                )?;
                return Err(WorkspaceIsolationError::MainDirtUnchangedProofFailed(
                    e.to_string(),
                ));
            }
        };

        match self.git.worktree_add_branch(
            &self.config.repository_root,
            &dest,
            &branch_name,
            &baseline_commit,
            self.config.git_timeout,
        ) {
            Ok(()) => {}
            Err(e @ WorkspaceIsolationError::BranchConflict(_)) => {
                self.mark_blocked(&workspace_id, &e.to_string())?;
                return Err(e);
            }
            Err(e @ WorkspaceIsolationError::PartialUnknown(_))
            | Err(e @ WorkspaceIsolationError::GitFailed(_)) => {
                let evidence = format!(
                    "git worktree add -b failed or partial; dest_exists={}; err={e}",
                    dest.exists()
                );
                self.mark_blocked(&workspace_id, &evidence)?;
                return Err(match e {
                    WorkspaceIsolationError::PartialUnknown(msg) => {
                        WorkspaceIsolationError::PartialUnknown(format!("{msg}; {evidence}"))
                    }
                    other => WorkspaceIsolationError::PartialUnknown(format!(
                        "worktree add not proven clean: {other}; {evidence}"
                    )),
                });
            }
            Err(e) => {
                self.mark_blocked(&workspace_id, &e.to_string())?;
                return Err(e);
            }
        }

        let after = match self
            .git
            .snapshot_main(&self.config.repository_root, self.config.git_timeout)
        {
            Ok(s) => s,
            Err(e) => {
                let evidence = format!(
                    "post-add main snapshot failed; worktree may exist at {}; err={e}",
                    dest.display()
                );
                self.mark_blocked(&workspace_id, &evidence)?;
                return Err(WorkspaceIsolationError::MainDirtUnchangedProofFailed(
                    evidence,
                ));
            }
        };

        if !snapshots_equal(&before, &after) {
            let evidence = format!(
                "main HEAD/status changed during worktree add \
                 (before_head={}, after_head={}); worktree at {} retained; \
                 no reset/clean attempted",
                before.head,
                after.head,
                dest.display()
            );
            self.mark_blocked(&workspace_id, &evidence)?;
            return Err(WorkspaceIsolationError::MainDirtUnchangedProofFailed(
                evidence,
            ));
        }

        let wt_head = match self.git.worktree_head(&dest, self.config.git_timeout) {
            Ok(h) => h,
            Err(e) => {
                let evidence = format!("cannot read worktree HEAD after add: {e}");
                self.mark_blocked(&workspace_id, &evidence)?;
                return Err(WorkspaceIsolationError::PartialUnknown(evidence));
            }
        };
        if wt_head != baseline_commit {
            let evidence =
                format!("worktree HEAD {wt_head} != expected baseline {baseline_commit}");
            self.mark_blocked(&workspace_id, &evidence)?;
            return Err(WorkspaceIsolationError::PartialUnknown(evidence));
        }

        match self
            .git
            .current_branch_name(&dest, self.config.git_timeout)
        {
            Ok(name) if name == branch_name => {}
            Ok(name) => {
                let evidence = format!("worktree branch {name} != expected {branch_name}");
                self.mark_blocked(&workspace_id, &evidence)?;
                return Err(WorkspaceIsolationError::PartialUnknown(evidence));
            }
            Err(e) => {
                let evidence = format!("cannot read worktree branch after add: {e}");
                self.mark_blocked(&workspace_id, &evidence)?;
                return Err(WorkspaceIsolationError::PartialUnknown(evidence));
            }
        }

        #[cfg(feature = "test-support")]
        {
            let fp = self
                .create_failpoints
                .lock()
                .expect("create failpoints")
                .clone();
            if fp.fail_ready_persist {
                let evidence = "injected Ready manifest persist failure; \
                                Ticketing left unmapped"
                    .to_string();
                self.mark_blocked(&workspace_id, &evidence)?;
                return Err(WorkspaceIsolationError::Storage(evidence));
            }
        }

        if let Err(e) = self.store.with_transaction(|tx| {
            self.store.update_state(
                tx,
                &workspace_id,
                WorkspaceState::Ready,
                None,
                Some(&baseline_commit),
            )?;
            self.store
                .update_last_local_commit(tx, &workspace_id, &baseline_commit)?;
            Ok(())
        }) {
            let evidence = format!(
                "Ready manifest persist failed before Ticketing mapping: {e}; \
                 Ticketing left unmapped — no ToolHarness exposure"
            );
            let _ = self.mark_blocked(&workspace_id, &evidence);
            return Err(WorkspaceIsolationError::Storage(evidence));
        }

        let confirmed = match self.get_workspace_by_ticket(&ticket_id)? {
            Some(row) if row.state == WorkspaceState::Ready => row,
            Some(row) => {
                let evidence = format!(
                    "Ready persist not confirmed (state={:?}); refusing Ticketing mapping",
                    row.state
                );
                self.mark_blocked(&workspace_id, &evidence)?;
                return Err(WorkspaceIsolationError::Storage(evidence));
            }
            None => {
                let evidence =
                    "Ready persist not confirmed (row missing); refusing Ticketing mapping"
                        .to_string();
                let _ = self.mark_blocked(&workspace_id, &evidence);
                return Err(WorkspaceIsolationError::Storage(evidence));
            }
        };

        #[cfg(feature = "test-support")]
        {
            let fp = self
                .create_failpoints
                .lock()
                .expect("create failpoints")
                .clone();
            if fp.fail_ticketing_mapping {
                let evidence = "injected Ticketing mapping failure after Ready; \
                                demoting to BlockedPartial; no mapping published"
                    .to_string();
                self.demote_after_mapping_failure(&workspace_id, &ticket_id, &evidence)?;
                return Err(WorkspaceIsolationError::Ticketing(evidence));
            }
            if fp.fail_after_ticketing_mapping_commit {
                self.tickets.inject_mapping_response_failure_after_commit();
            }
        }

        if let Err(e) =
            self.tickets
                .set_workspace_mapping(&ActorContext::runtime(), &ticket_id, &dest)
        {
            let evidence = format!(
                "Ready was durable but Ticketing mapping failed: {e}; \
                 demoted to BlockedPartial — ToolHarness must not write; \
                 mapping cleared if previously published; no overwrite/cleanup of worktree"
            );
            self.demote_after_mapping_failure(&workspace_id, &ticket_id, &evidence)?;
            return Err(WorkspaceIsolationError::Ticketing(evidence));
        }

        Ok(confirmed)
    }

    /// Stage worktree changes and create a checkpoint commit on the ticket branch.
    pub fn checkpoint_commit(
        &self,
        ticket_id: &str,
        message: &str,
    ) -> WorkspaceIsolationResult<WorkspaceRecord> {
        let root = self.get_workspace_root_for_writes(ticket_id)?;
        let record = self
            .get_workspace_by_ticket(ticket_id)?
            .ok_or_else(|| WorkspaceIsolationError::NotFound(ticket_id.into()))?;
        let branch = self
            .git
            .current_branch_name(&root, self.config.git_timeout)?;
        if branch != record.branch_name {
            return Err(WorkspaceIsolationError::BranchConflict(format!(
                "worktree on {branch}, manifest expects {}",
                record.branch_name
            )));
        }
        let hash = self
            .git
            .checkpoint_commit(&root, message, self.config.git_timeout)?;
        self.store.with_transaction(|tx| {
            self.store
                .update_last_local_commit(tx, &record.workspace_id, &hash)?;
            Ok(())
        })?;
        self.get_workspace_by_ticket(ticket_id)?
            .ok_or_else(|| WorkspaceIsolationError::NotFound(ticket_id.into()))
    }

    /// Safe undo via `git revert` only — never reset / force-push.
    pub fn safe_undo_revert(
        &self,
        ticket_id: &str,
        commit_to_revert: &str,
    ) -> WorkspaceIsolationResult<WorkspaceRecord> {
        if commit_to_revert.contains("..")
            || commit_to_revert.starts_with('-')
            || commit_to_revert.split_whitespace().count() != 1
        {
            return Err(WorkspaceIsolationError::HistoryRewriteDenied(format!(
                "refuse unsafe revert target: {commit_to_revert}"
            )));
        }
        let root = self.get_workspace_root_for_writes(ticket_id)?;
        let record = self
            .get_workspace_by_ticket(ticket_id)?
            .ok_or_else(|| WorkspaceIsolationError::NotFound(ticket_id.into()))?;
        let branch = self
            .git
            .current_branch_name(&root, self.config.git_timeout)?;
        if branch != record.branch_name {
            return Err(WorkspaceIsolationError::BranchConflict(format!(
                "worktree on {branch}, manifest expects {}",
                record.branch_name
            )));
        }
        let hash = self
            .git
            .revert_commit(&root, commit_to_revert, self.config.git_timeout)?;
        self.store.with_transaction(|tx| {
            self.store
                .update_last_local_commit(tx, &record.workspace_id, &hash)?;
            Ok(())
        })?;
        self.get_workspace_by_ticket(ticket_id)?
            .ok_or_else(|| WorkspaceIsolationError::NotFound(ticket_id.into()))
    }

    /// Evaluate whether a remote ticket branch may be deleted after human merge.
    /// Does **not** perform push/delete; default config keeps `may_delete_remote_branch=false`.
    pub fn remote_cleanup_eligibility(
        &self,
        ticket_id: &str,
    ) -> WorkspaceIsolationResult<RemoteCleanupEligibility> {
        let record = self
            .get_workspace_by_ticket(ticket_id)?
            .ok_or_else(|| WorkspaceIsolationError::NotFound(ticket_id.into()))?;
        let main_ref = format!("refs/heads/{}", self.config.main_branch_name);
        let reachable = self.git.is_ancestor(
            &self.config.repository_root,
            &record.last_local_commit,
            &main_ref,
            self.config.git_timeout,
        )?;
        let remote_configured = self.config.remote_name.is_some();
        let may = reachable && remote_configured && self.config.push_authorized;
        let reason = if !reachable {
            "ticket tip not reachable from configured main branch; refuse remote cleanup".into()
        } else if !remote_configured {
            "remote not configured; local branch retained; no remote cleanup".into()
        } else if !self.config.push_authorized {
            "push not authorized; remote cleanup deferred (local branch retained)".into()
        } else {
            "eligible: tip reachable from main, remote configured, push authorized".into()
        };
        Ok(RemoteCleanupEligibility {
            branch_name: record.branch_name,
            last_local_commit: record.last_local_commit,
            main_branch_name: self.config.main_branch_name.clone(),
            reachable_from_main: reachable,
            push_authorized: self.config.push_authorized,
            remote_configured,
            may_delete_remote_branch: may,
            reason,
        })
    }

    fn demote_after_mapping_failure(
        &self,
        workspace_id: &str,
        ticket_id: &str,
        evidence: &str,
    ) -> WorkspaceIsolationResult<()> {
        let _ = self
            .tickets
            .clear_workspace_mapping(&ActorContext::runtime(), ticket_id);
        self.mark_blocked(workspace_id, evidence)?;
        let _ = self
            .tickets
            .clear_workspace_mapping(&ActorContext::runtime(), ticket_id);
        Ok(())
    }

    pub fn get_workspace_by_ticket(
        &self,
        ticket_id: &str,
    ) -> WorkspaceIsolationResult<Option<WorkspaceRecord>> {
        self.store
            .with_transaction(|tx| self.store.get_by_ticket(tx, ticket_id))
    }

    pub fn get_workspace_by_id(
        &self,
        workspace_id: &str,
    ) -> WorkspaceIsolationResult<Option<WorkspaceRecord>> {
        self.store
            .with_transaction(|tx| self.store.get_by_id(tx, workspace_id))
    }

    pub fn status_by_ticket(&self, ticket_id: &str) -> WorkspaceIsolationResult<WorkspaceStatus> {
        let record = self
            .get_workspace_by_ticket(ticket_id)?
            .ok_or_else(|| WorkspaceIsolationError::NotFound(ticket_id.into()))?;
        Ok(self.status_for(&record))
    }

    pub fn status_by_id(&self, workspace_id: &str) -> WorkspaceIsolationResult<WorkspaceStatus> {
        let record = self
            .get_workspace_by_id(workspace_id)?
            .ok_or_else(|| WorkspaceIsolationError::NotFound(workspace_id.into()))?;
        Ok(self.status_for(&record))
    }

    pub fn list_workspaces(&self) -> WorkspaceIsolationResult<Vec<WorkspaceRecord>> {
        self.store.with_transaction(|tx| self.store.list(tx))
    }

    pub fn get_workspace_root_for_writes(
        &self,
        ticket_id: &str,
    ) -> WorkspaceIsolationResult<PathBuf> {
        let status = self.status_by_ticket(ticket_id)?;
        if status.writes_denied || status.record.state != WorkspaceState::Ready {
            return Err(WorkspaceIsolationError::FrozenUnknown(format!(
                "workspace {} state={:?} writes_denied={}",
                status.record.workspace_id, status.record.state, status.writes_denied
            )));
        }
        Ok(status.record.worktree_root)
    }

    fn status_for(&self, record: &WorkspaceRecord) -> WorkspaceStatus {
        let freeze_marker_present = freeze_marker_present(&record.worktree_root);
        let writes_denied = matches!(
            record.state,
            WorkspaceState::FrozenUnknown
                | WorkspaceState::BlockedPartial
                | WorkspaceState::Creating
        ) || freeze_marker_present;

        let last_local = if record.worktree_root.is_dir() {
            self.git
                .worktree_head(&record.worktree_root, self.config.git_timeout)
                .unwrap_or_else(|_| record.last_local_commit.clone())
        } else {
            record.last_local_commit.clone()
        };

        let (last_remote, remote_sync) = match (
            self.config.remote_name.as_deref(),
            self.config.push_authorized,
        ) {
            (None, _) => (None, RemoteSyncState::NotConfigured),
            (Some(_), false) => (None, RemoteSyncState::PushNotAuthorized),
            (Some(remote), true) => {
                match self.git.remote_branch_commit(
                    &self.config.repository_root,
                    remote,
                    &record.branch_name,
                    self.config.git_timeout,
                ) {
                    Ok(Some(remote_tip)) if remote_tip == last_local => {
                        (Some(remote_tip), RemoteSyncState::Synced)
                    }
                    Ok(Some(remote_tip)) => (Some(remote_tip), RemoteSyncState::Diverged),
                    Ok(None) => (None, RemoteSyncState::RemoteUnknown),
                    Err(_) => (None, RemoteSyncState::RemoteUnknown),
                }
            }
        };

        WorkspaceStatus {
            record: record.clone(),
            freeze_marker_present,
            writes_denied,
            last_local_commit: last_local,
            last_remote_commit: last_remote,
            remote_sync,
        }
    }

    fn mark_blocked(&self, workspace_id: &str, evidence: &str) -> WorkspaceIsolationResult<()> {
        self.store.with_transaction(|tx| {
            self.store.update_state(
                tx,
                workspace_id,
                WorkspaceState::BlockedPartial,
                Some(evidence),
                None,
            )?;
            Ok(())
        })
    }
}

fn freeze_marker_present(worktree_root: &Path) -> bool {
    let marker = worktree_root
        .join(".harness-patch-journal")
        .join("WORKSPACE_FREEZE");
    match fs::symlink_metadata(&marker) {
        Ok(meta) => meta.is_file() && !meta.file_type().is_symlink(),
        Err(_) => false,
    }
}

/// Shared Arc helper for tests / future runtime wiring.
pub type SharedWorkspaceIsolation = Arc<WorkspaceIsolationService>;
