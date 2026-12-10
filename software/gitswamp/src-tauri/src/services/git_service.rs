use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use git2::{BranchType, Repository, Sort, StatusOptions};

use crate::constants::{
    AUTH_USER_BITBUCKET, AUTH_USER_BITBUCKET_API, AUTH_USER_GITHUB, AUTH_USER_GITLAB, AZURE_HOST,
    AZURE_LEGACY_HOST, BITBUCKET_HOST, CONFLICT_END, CONFLICT_MID, CONFLICT_START, DEFAULT_BRANCH,
    DEFAULT_COMMIT_AUTHOR, DEFAULT_COMMIT_EMAIL, GITHUB_HOST,
};
use crate::models::{
    AzureRepo, BitbucketRepo, BranchInfo, CommitFileInfo, CommitInfo, ConflictHotspot,
    ConflictPair, FileStatusInfo, GhostBranchState, GithubRepo, GitlabRepo, LostCommitInfo,
    MergeRiskPreflight, RepoInfo, RepositoryOperationInfo, StagedDiffSummary, StashInfo, TagInfo,
};
use crate::repositories::git_repository::GitRepository;
use crate::services::diff_service::DiffService;
use crate::services::helpers::{
    ahead_behind, build_ref_map, build_remotes, index_status_label, split_bitbucket_credentials,
    time_ago, wt_status_label,
};
use crate::services::integration_service::IntegrationService;
use crate::services::remote_service::RemoteService;
use crate::services::stash_service::{StashService, PULL_SAFETY_STASH_PREFIX};

pub struct GitService;

fn clone_folder_from_path(path: &str) -> Option<&str> {
    let name = path
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()?;
    let name = name.strip_suffix(".git").unwrap_or(name);
    (!name.is_empty()).then_some(name)
}

/// Remote clone sources are normalised before they reach libgit2: a trailing
/// `/` (copied from the browser address bar) makes the smart-HTTP endpoint
/// `.../repo//info/refs`, which servers answer with misleading authentication
/// or "not found" errors (issue #27). Local paths are left untouched.
pub(crate) fn normalize_clone_source(source: &str) -> String {
    let trimmed = source.trim();
    let is_scp_like = !trimmed.contains("://")
        && trimmed
            .split_once(':')
            .is_some_and(|(prefix, rest)| {
                prefix.contains('@') && !prefix.contains(['/', '\\']) && !rest.is_empty()
            });
    let is_remote_url = trimmed.contains("://") && !trimmed.to_ascii_lowercase().starts_with("file://");
    if !is_remote_url && !is_scp_like {
        return trimmed.to_string();
    }
    if trimmed.contains(['?', '#']) {
        return trimmed.to_string();
    }
    let without_slashes = trimmed.trim_end_matches('/');
    // Keep at least "scheme://host" intact.
    if without_slashes.ends_with(':') || without_slashes.ends_with("://") || without_slashes.is_empty() {
        return trimmed.to_string();
    }
    without_slashes.to_string()
}

fn default_clone_folder(source: &str) -> Option<String> {
    if source.contains("://") {
        let url = url::Url::parse(source).ok()?;
        return clone_folder_from_path(url.path()).map(str::to_owned);
    }

    let path = source
        .rsplit_once(':')
        .filter(|(prefix, _)| !prefix.is_empty() && !prefix.contains(['/', '\\']))
        .map_or(source, |(_, path)| path);
    clone_folder_from_path(path).map(str::to_owned)
}

#[derive(Debug, serde::Serialize)]
pub struct CommitOperationResult {
    pub message: &'static str,
    pub sha: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetCommitResult {
    pub message: String,
    pub previous_sha: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct CloneProgressUpdate {
    pub url: String,
    pub destination: String,
    pub phase: String,
    pub percent: u8,
    pub message: String,
    pub received_objects: usize,
    pub total_objects: usize,
    pub indexed_objects: usize,
    pub received_bytes: usize,
    pub indexed_deltas: usize,
    pub total_deltas: usize,
}

const GHOST_ACTIVE_KEY: &str = "gitswamp.ghost.active";
const GHOST_BASE_KEY: &str = "gitswamp.ghost.base";
const GHOST_BRANCH_KEY: &str = "gitswamp.ghost.branch";
const REBASE_CONFLICT_PREFIX: &str = "REBASE_CONFLICT:";

enum RebaseRunState {
    Completed,
    Conflicts,
}

impl GitService {
    fn resolve_worktree_file_size(repo_root: &Path, repo_relative_path: &str) -> Option<u64> {
        if repo_relative_path.trim().is_empty() {
            return None;
        }

        let full_path = repo_root.join(repo_relative_path);
        let metadata = std::fs::metadata(full_path).ok()?;
        if metadata.is_file() {
            Some(metadata.len())
        } else {
            None
        }
    }

    fn sanitize_relative_path(input: &str) -> Result<PathBuf, String> {
        let mut out = PathBuf::new();

        for component in Path::new(input).components() {
            match component {
                std::path::Component::Normal(value) => out.push(value),
                std::path::Component::CurDir => {}
                _ => return Err("Invalid relative path.".to_string()),
            }
        }

        if out.as_os_str().is_empty() {
            return Err("Path cannot be empty.".to_string());
        }

        Ok(out)
    }

    fn normalize_relative_path(path: &Path) -> String {
        path.to_string_lossy()
            .replace('\\', "/")
            .trim_matches('/')
            .to_string()
    }

    fn infer_scope_from_path(path: &str) -> &'static str {
        if path.contains("/auth/") {
            return "auth";
        }
        if path.contains("/api/") || path.contains("/routes/") || path.contains("/controllers/") {
            return "api";
        }
        if path.contains("/ui/") || path.contains("/view/") || path.contains("/components/") {
            return "ui";
        }
        if path.contains("/styles/") || path.ends_with(".css") || path.ends_with(".scss") {
            return "style";
        }
        if path.contains("/docs/") || path.ends_with(".md") {
            return "docs";
        }
        if path.contains("/db/") || path.contains("migration") {
            return "data";
        }
        if path.contains("/test/")
            || path.contains("/tests/")
            || path.contains(".test.")
            || path.contains(".spec.")
        {
            return "tests";
        }
        "general"
    }

    fn should_skip_empty_scan_dir(name: &str) -> bool {
        matches!(
            name,
            ".git" | "node_modules" | "target" | "dist" | "build" | ".idea" | ".vscode"
        )
    }

    fn lookback_cutoff_seconds(lookback_months: Option<u32>) -> Option<i64> {
        let months = lookback_months?;
        if months == 0 {
            return None;
        }

        let seconds = (months as i64)
            .saturating_mul(30)
            .saturating_mul(24)
            .saturating_mul(3600);

        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;

        Some(now.saturating_sub(seconds))
    }

    fn is_in_lookback(timestamp: i64, cutoff: Option<i64>) -> bool {
        match cutoff {
            Some(min_ts) => timestamp >= min_ts,
            None => true,
        }
    }

    fn collect_diff_paths(diff: &git2::Diff) -> HashSet<String> {
        let mut paths = HashSet::new();

        for delta in diff.deltas() {
            let candidate = delta.new_file().path().or_else(|| delta.old_file().path());

            let Some(path) = candidate else {
                continue;
            };

            let normalized = Self::normalize_relative_path(path);
            if !normalized.is_empty() {
                paths.insert(normalized);
            }
        }

        paths
    }

    fn merge_risk_level(score: usize) -> String {
        if score >= 170 {
            return "critical".to_string();
        }
        if score >= 95 {
            return "high".to_string();
        }
        if score >= 45 {
            return "moderate".to_string();
        }
        "low".to_string()
    }

    fn read_repo_config(repo: &Repository, key: &str) -> Option<String> {
        repo.config()
            .ok()
            .and_then(|cfg| cfg.get_string(key).ok())
            .and_then(|value| {
                if value.trim().is_empty() {
                    None
                } else {
                    Some(value)
                }
            })
    }

    fn write_repo_config(repo: &Repository, key: &str, value: &str) -> Result<(), String> {
        let mut cfg = repo.config().map_err(|e| e.message().to_string())?;
        cfg.set_str(key, value).map_err(|e| e.message().to_string())
    }

    fn clear_repo_config(repo: &Repository, key: &str) {
        if let Ok(mut cfg) = repo.config() {
            let _ = cfg.remove(key);
        }
    }

    fn sanitize_ghost_segment(value: &str) -> String {
        let mut out = String::new();
        for ch in value.chars() {
            if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                out.push(ch);
            } else {
                out.push('-');
            }
        }
        out.trim_matches('-').to_string()
    }

    fn ghost_branch_name(base_branch: &str) -> String {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let safe_base = Self::sanitize_ghost_segment(base_branch);
        if safe_base.is_empty() {
            format!("ghost/session-{}", stamp)
        } else {
            format!("ghost/{}-{}", safe_base, stamp)
        }
    }

    fn current_branch_name(repo: &Repository) -> Result<String, String> {
        let head = repo.head().map_err(|e| e.message().to_string())?;
        if !head.is_branch() {
            return Err("Cannot run this operation in detached HEAD state.".to_string());
        }
        let current = head.shorthand().unwrap_or_default().trim().to_string();
        if current.is_empty() || current == "HEAD" {
            return Err("Cannot run this operation in detached HEAD state.".to_string());
        }
        Ok(current)
    }

    fn unborn_branch_name(repo: &Repository) -> String {
        repo.find_reference("HEAD")
            .ok()
            .and_then(|head| head.symbolic_target().map(|target| target.to_string()))
            .and_then(|target| {
                target
                    .strip_prefix("refs/heads/")
                    .map(|name| name.to_string())
            })
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| DEFAULT_BRANCH.to_string())
    }

    fn is_worktree_clean(repo: &Repository) -> Result<bool, String> {
        let mut opts = StatusOptions::new();
        opts.include_untracked(true)
            .recurse_untracked_dirs(true)
            .include_ignored(false);

        let statuses = repo
            .statuses(Some(&mut opts))
            .map_err(|e| e.message().to_string())?;
        Ok(statuses.is_empty())
    }

    fn rebase_conflict_error(message: &str) -> String {
        format!("{} {}", REBASE_CONFLICT_PREFIX, message)
    }

    fn rebase_signature(repo: &Repository) -> Result<git2::Signature<'_>, String> {
        repo.signature()
            .or_else(|_| git2::Signature::now(DEFAULT_COMMIT_AUTHOR, DEFAULT_COMMIT_EMAIL))
            .map_err(|e| e.message().to_string())
    }

    fn branch_annotated_commit<'repo>(
        repo: &'repo Repository,
        ref_name: &str,
    ) -> Result<git2::AnnotatedCommit<'repo>, String> {
        let reference = repo
            .find_reference(ref_name)
            .map_err(|e| e.message().to_string())?;
        repo.reference_to_annotated_commit(&reference)
            .map_err(|e| e.message().to_string())
    }

    fn resolve_target_annotated_commit<'repo>(
        repo: &'repo Repository,
        target_branch: &str,
    ) -> Result<git2::AnnotatedCommit<'repo>, String> {
        let trimmed = target_branch.trim();
        if trimmed.is_empty() {
            return Err("Target branch cannot be empty.".to_string());
        }

        if trimmed.starts_with("refs/") {
            return Self::branch_annotated_commit(repo, trimmed)
                .map_err(|_| format!("Target ref '{}' was not found.", trimmed));
        }

        let local_ref = format!("refs/heads/{}", trimmed);
        if let Ok(commit) = Self::branch_annotated_commit(repo, &local_ref) {
            return Ok(commit);
        }

        let remote_ref = format!("refs/remotes/origin/{}", trimmed);
        if let Ok(commit) = Self::branch_annotated_commit(repo, &remote_ref) {
            return Ok(commit);
        }

        if let Ok(object) = repo.revparse_single(trimmed) {
            return repo
                .find_annotated_commit(object.id())
                .map_err(|e| e.message().to_string());
        }

        Err(format!(
            "Target branch '{}' was not found locally or on origin.",
            trimmed
        ))
    }

    fn ensure_local_branch_from_origin(repo: &Repository, branch_name: &str) -> Result<(), String> {
        if repo.find_branch(branch_name, BranchType::Local).is_ok() {
            return Ok(());
        }

        let remote_ref_name = format!("refs/remotes/origin/{}", branch_name);
        let remote_ref = repo
            .find_reference(&remote_ref_name)
            .map_err(|_| format!("Remote branch 'origin/{}' was not found.", branch_name))?;

        let target_oid = remote_ref.target().ok_or_else(|| {
            format!(
                "Remote branch 'origin/{}' has no target commit.",
                branch_name
            )
        })?;
        let target_commit = repo
            .find_commit(target_oid)
            .map_err(|e| e.message().to_string())?;

        let mut local_branch = repo
            .branch(branch_name, &target_commit, false)
            .map_err(|e| e.message().to_string())?;
        local_branch
            .set_upstream(Some(&format!("origin/{}", branch_name)))
            .map_err(|e| e.message().to_string())?;
        Ok(())
    }

    fn checkout_local_branch(repo: &Repository, branch_name: &str) -> Result<(), String> {
        let branch_name = branch_name.trim();
        if branch_name.is_empty() {
            return Err("Branch name cannot be empty.".to_string());
        }

        let ref_name = format!("refs/heads/{}", branch_name);
        let reference = repo
            .find_reference(&ref_name)
            .map_err(|_| format!("Local branch '{}' was not found.", branch_name))?;
        crate::services::worktree_service::ensure_branch_available(repo, branch_name)?;
        let object = reference
            .peel(git2::ObjectType::Commit)
            .map_err(|e| e.message().to_string())?;

        repo.checkout_tree(&object, None)
            .map_err(|e| e.message().to_string())?;
        repo.set_head(&ref_name)
            .map_err(|e| e.message().to_string())?;
        Ok(())
    }

    fn checkout_remote_branch(
        repo: &Repository,
        remote_name: &str,
        branch_name: &str,
    ) -> Result<(), String> {
        let remote_name = remote_name.trim();
        let branch_name = branch_name.trim();
        if remote_name.is_empty() || branch_name.is_empty() || branch_name == "HEAD" {
            return Err("Remote branch name is invalid.".to_string());
        }

        let remote_ref_name = format!("refs/remotes/{}/{}", remote_name, branch_name);
        let remote_reference = repo.find_reference(&remote_ref_name).map_err(|_| {
            format!(
                "Remote branch '{}/{}' was not found.",
                remote_name, branch_name
            )
        })?;
        let target_oid = remote_reference.target().ok_or_else(|| {
            format!(
                "Remote branch '{}/{}' has no target commit.",
                remote_name, branch_name
            )
        })?;
        let target_commit = repo
            .find_commit(target_oid)
            .map_err(|e| e.message().to_string())?;

        if repo.find_branch(branch_name, BranchType::Local).is_ok() {
            crate::services::worktree_service::ensure_branch_available(repo, branch_name)?;
            let mut local_reference = repo
                .find_reference(&format!("refs/heads/{}", branch_name))
                .map_err(|e| e.message().to_string())?;
            let local_oid = local_reference
                .target()
                .ok_or_else(|| format!("Local branch '{}' has no target commit.", branch_name))?;

            if local_oid != target_oid && !repo.graph_descendant_of(target_oid, local_oid).map_err(|e| e.message().to_string())? {
                return Err(format!("Local branch '{}' contains commits not on '{}/{}'. Remote checkout will not reset or discard them. Push your local commits, check out the local branch, or inspect the remote commit explicitly. No files were changed.", branch_name, remote_name, branch_name));
            }

            if local_oid != target_oid
                && repo
                    .graph_descendant_of(target_oid, local_oid)
                    .map_err(|e| e.message().to_string())?
            {
                let mut options = StatusOptions::new();
                options.include_untracked(true).recurse_untracked_dirs(true);
                if repo.state() != git2::RepositoryState::Clean
                    || !repo.statuses(Some(&mut options)).map_err(|e| e.message().to_string())?.is_empty()
                {
                    return Err("Remote checkout would update the local branch. Commit or stash your local changes first; no changes were discarded.".to_string());
                }
                let mut checkout = git2::build::CheckoutBuilder::new();
                checkout.safe();
                repo.checkout_tree(target_commit.as_object(), Some(&mut checkout))
                    .map_err(|e| e.message().to_string())?;
                local_reference.set_target(target_oid, "checkout: safe remote fast-forward")
                    .map_err(|e| e.message().to_string())?;
                repo.set_head(&format!("refs/heads/{}", branch_name))
                    .map_err(|e| e.message().to_string())?;
            } else {
                Self::checkout_local_branch(repo, branch_name)?;
            }
            return Ok(());
        }

        repo.checkout_tree(target_commit.as_object(), None)
            .map_err(|e| e.message().to_string())?;

        let mut local_branch = repo
            .branch(branch_name, &target_commit, false)
            .map_err(|e| e.message().to_string())?;
        local_branch
            .set_upstream(Some(&format!("{}/{}", remote_name, branch_name)))
            .map_err(|e| e.message().to_string())?;
        repo.set_head(&format!("refs/heads/{}", branch_name))
            .map_err(|e| e.message().to_string())?;
        Ok(())
    }

    fn finish_rebase(repo: &Repository, rebase: &mut git2::Rebase<'_>) -> Result<(), String> {
        let sig = Self::rebase_signature(repo)?;
        rebase
            .finish(Some(&sig))
            .map_err(|e| e.message().to_string())?;
        repo.cleanup_state().map_err(|e| e.message().to_string())?;
        Ok(())
    }

    fn rebase_step_is_noop(repo: &Repository) -> Result<bool, String> {
        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        if index.has_conflicts() {
            return Ok(false);
        }

        let index_tree = index
            .write_tree_to(repo)
            .map_err(|e| e.message().to_string())?;
        let head_commit = repo
            .head()
            .map_err(|e| e.message().to_string())?
            .peel_to_commit()
            .map_err(|e| e.message().to_string())?;
        let head_tree = head_commit.tree().map_err(|e| e.message().to_string())?;

        Ok(index_tree == head_tree.id())
    }

    fn commit_rebase_step(repo: &Repository, rebase: &mut git2::Rebase<'_>) -> Result<(), String> {
        if Self::rebase_step_is_noop(repo)? {
            return Ok(());
        }

        let sig = Self::rebase_signature(repo)?;
        match rebase.commit(None, &sig, None) {
            Ok(_) => Ok(()),
            Err(e) if e.code() == git2::ErrorCode::Applied => Ok(()),
            Err(e) => Err(e.message().to_string()),
        }
    }

    fn advance_rebase_operations(
        repo: &Repository,
        rebase: &mut git2::Rebase<'_>,
    ) -> Result<RebaseRunState, String> {
        while let Some(step) = rebase.next() {
            step.map_err(|e| e.message().to_string())?;

            let index = repo.index().map_err(|e| e.message().to_string())?;
            if index.has_conflicts() {
                return Ok(RebaseRunState::Conflicts);
            }

            Self::commit_rebase_step(repo, rebase)?;
        }

        Self::finish_rebase(repo, rebase)?;
        Ok(RebaseRunState::Completed)
    }

    fn unique_ghost_branch_name(repo: &Repository, base_branch: &str) -> String {
        let base = Self::ghost_branch_name(base_branch);
        if repo.find_branch(&base, BranchType::Local).is_err() {
            return base;
        }

        let mut counter = 2usize;
        loop {
            let candidate = format!("{}-{}", base, counter);
            if repo.find_branch(&candidate, BranchType::Local).is_err() {
                return candidate;
            }
            counter += 1;
        }
    }

    pub fn get_git_path() -> String {
        RemoteService::get_git_path()
    }

    pub fn ghost_branch_state(path: &str) -> Result<GhostBranchState, String> {
        let repo = GitRepository::open(path)?;

        let active = Self::read_repo_config(&repo, GHOST_ACTIVE_KEY)
            .map(|value| value.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        let base_branch = Self::read_repo_config(&repo, GHOST_BASE_KEY).unwrap_or_default();
        let ghost_branch = Self::read_repo_config(&repo, GHOST_BRANCH_KEY).unwrap_or_default();
        let branch_exists =
            !ghost_branch.is_empty() && repo.find_branch(&ghost_branch, BranchType::Local).is_ok();

        Ok(GhostBranchState {
            active: active && !ghost_branch.is_empty() && branch_exists,
            base_branch,
            ghost_branch,
        })
    }

    pub fn start_ghost_branch(path: &str) -> Result<GhostBranchState, String> {
        let repo = GitRepository::open(path)?;
        let existing = Self::ghost_branch_state(path)?;
        if existing.active {
            return Err(format!(
                "Ghost branch is already active: {}",
                existing.ghost_branch
            ));
        }

        if !Self::is_worktree_clean(&repo)? {
            return Err(
                "Ghost mode requires a clean working tree. Commit, stash, or discard pending changes first."
                    .to_string(),
            );
        }

        let base_branch = Self::current_branch_name(&repo)?;
        let ghost_branch = Self::unique_ghost_branch_name(&repo, &base_branch);

        let head_commit = repo
            .head()
            .map_err(|e| e.message().to_string())?
            .peel_to_commit()
            .map_err(|e| e.message().to_string())?;

        repo.branch(&ghost_branch, &head_commit, false)
            .map_err(|e| e.message().to_string())?;

        Self::checkout_branch(path, &ghost_branch)?;

        let repo_after = GitRepository::open(path)?;
        Self::write_repo_config(&repo_after, GHOST_ACTIVE_KEY, "true")?;
        Self::write_repo_config(&repo_after, GHOST_BASE_KEY, &base_branch)?;
        Self::write_repo_config(&repo_after, GHOST_BRANCH_KEY, &ghost_branch)?;

        Ok(GhostBranchState {
            active: true,
            base_branch,
            ghost_branch,
        })
    }

    pub fn materialize_ghost_branch(path: &str, name: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        let branch_name = name.trim();
        if branch_name.is_empty() {
            return Err("Materialize target branch name is required.".to_string());
        }

        let state = Self::ghost_branch_state(path)?;
        if !state.active {
            return Err("Ghost mode is not active.".to_string());
        }

        if repo.find_branch(branch_name, BranchType::Local).is_ok() {
            return Err(format!("Branch '{}' already exists.", branch_name));
        }

        let current = Self::current_branch_name(&repo)?;
        if current != state.ghost_branch {
            Self::checkout_branch(path, &state.ghost_branch)?;
        }

        let repo_after = GitRepository::open(path)?;
        let mut ghost = repo_after
            .find_branch(&state.ghost_branch, BranchType::Local)
            .map_err(|e| e.message().to_string())?;
        ghost
            .rename(branch_name, false)
            .map_err(|e| e.message().to_string())?;

        Self::clear_repo_config(&repo_after, GHOST_ACTIVE_KEY);
        Self::clear_repo_config(&repo_after, GHOST_BASE_KEY);
        Self::clear_repo_config(&repo_after, GHOST_BRANCH_KEY);

        Ok(format!("Ghost branch materialized as '{}'.", branch_name))
    }

    pub fn discard_ghost_branch(path: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        let state = Self::ghost_branch_state(path)?;
        if !state.active {
            return Err("Ghost mode is not active.".to_string());
        }
        if state.base_branch.trim().is_empty() {
            return Err("Ghost mode state is missing base branch metadata.".to_string());
        }

        let current = Self::current_branch_name(&repo)?;
        if current != state.ghost_branch {
            Self::checkout_branch(path, &state.ghost_branch)?;
        }

        let repo_ghost = GitRepository::open(path)?;
        let head_commit = repo_ghost
            .head()
            .map_err(|e| e.message().to_string())?
            .peel_to_commit()
            .map_err(|e| e.message().to_string())?;
        let mut checkout = git2::build::CheckoutBuilder::new();
        checkout.force().remove_untracked(true);
        repo_ghost
            .reset(
                head_commit.as_object(),
                git2::ResetType::Hard,
                Some(&mut checkout),
            )
            .map_err(|e| e.message().to_string())?;

        Self::checkout_branch(path, &state.base_branch)?;

        let repo_after = GitRepository::open(path)?;
        if let Ok(mut ghost_branch) = repo_after.find_branch(&state.ghost_branch, BranchType::Local)
        {
            ghost_branch.delete().map_err(|e| e.message().to_string())?;
        }

        Self::clear_repo_config(&repo_after, GHOST_ACTIVE_KEY);
        Self::clear_repo_config(&repo_after, GHOST_BASE_KEY);
        Self::clear_repo_config(&repo_after, GHOST_BRANCH_KEY);

        Ok(format!(
            "Discarded ghost branch '{}' and restored '{}'.",
            state.ghost_branch, state.base_branch
        ))
    }

    pub(super) fn repository_operation(
        repo: &Repository,
        current_branch: &str,
    ) -> Option<RepositoryOperationInfo> {
        let (kind, fallback_message, message_paths): (&str, String, &[&str]) = match repo.state() {
            git2::RepositoryState::Clean => return None,
            git2::RepositoryState::Merge => (
                "merge",
                format!("Merge into {}", current_branch),
                &["MERGE_MSG"],
            ),
            git2::RepositoryState::Rebase
            | git2::RepositoryState::RebaseInteractive
            | git2::RepositoryState::RebaseMerge => (
                "rebase",
                "Continue rebase".to_string(),
                &["rebase-merge/message", "rebase-apply/message"],
            ),
            git2::RepositoryState::CherryPick | git2::RepositoryState::CherryPickSequence => (
                "cherry-pick",
                "Continue cherry-pick".to_string(),
                &["MERGE_MSG"],
            ),
            git2::RepositoryState::Revert | git2::RepositoryState::RevertSequence => {
                ("revert", "Continue revert".to_string(), &["MERGE_MSG"])
            }
            git2::RepositoryState::Bisect => ("bisect", "Bisect in progress".to_string(), &[]),
            git2::RepositoryState::ApplyMailbox | git2::RepositoryState::ApplyMailboxOrRebase => (
                "apply-mailbox",
                "Apply mailbox in progress".to_string(),
                &["rebase-apply/message"],
            ),
        };

        let message = message_paths
            .iter()
            .find_map(|relative_path| {
                std::fs::read_to_string(repo.path().join(relative_path))
                    .ok()
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
            })
            .unwrap_or(fallback_message);

        let visual_rebase = kind == "rebase" && super::interactive_rebase::is_active(repo);
        Some(RepositoryOperationInfo {
            kind: kind.to_string(),
            message,
            visual_rebase,
            visual_rebase_editing: visual_rebase && super::interactive_rebase::can_amend(repo),
        })
    }

    pub fn repo_info(path: &str) -> Result<RepoInfo, String> {
        let repo = GitRepository::open(path)?;
        let (branch_name, head_sha) = match repo.head() {
            Ok(head) => {
                let branch = if head.is_branch() {
                    head.shorthand().unwrap_or("HEAD").to_string()
                } else {
                    "HEAD".to_string()
                };
                (branch, head.target().map(|oid| oid.to_string()))
            }
            Err(error)
                if error.code() == git2::ErrorCode::UnbornBranch
                    || error.code() == git2::ErrorCode::NotFound =>
            {
                (Self::unborn_branch_name(&repo), None)
            }
            Err(error) => return Err(error.message().to_string()),
        };
        let statuses = repo.statuses(None).map_err(|e| e.message().to_string())?;

        let name = Path::new(path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| path.to_string());

        let remotes = build_remotes(&repo);
        let operation = Self::repository_operation(&repo, &branch_name);

        Ok(RepoInfo {
            path: path.to_string(),
            name,
            current_branch: branch_name,
            is_clean: statuses.is_empty(),
            head_sha,
            remotes,
            operation,
        })
    }

    pub fn commits(path: &str, max_count: usize) -> Result<Vec<CommitInfo>, String> {
        Self::commits_with_options(path, max_count, false)
    }

    pub fn commits_with_options(
        path: &str,
        max_count: usize,
        quick: bool,
    ) -> Result<Vec<CommitInfo>, String> {
        let repo = GitRepository::open(path)?;
        let mut revwalk = repo.revwalk().map_err(|e| e.message().to_string())?;

        let mut quick_tip_oids = Vec::new();
        if quick {
            let _ = revwalk.push_head();
            for branch_type in [BranchType::Local, BranchType::Remote] {
                if let Ok(branches) = repo.branches(Some(branch_type)) {
                    for item in branches.flatten() {
                        if let Some(oid) = item.0.get().target() {
                            quick_tip_oids.push(oid);
                        }
                    }
                }
            }
        } else {
            if let Ok(branches) = repo.branches(Some(BranchType::Local)) {
                for item in branches.flatten() {
                    if let Some(oid) = item.0.get().target() {
                        let _ = revwalk.push(oid);
                    }
                }
            }
            if let Ok(branches) = repo.branches(Some(BranchType::Remote)) {
                for item in branches.flatten() {
                    if let Some(oid) = item.0.get().target() {
                        let _ = revwalk.push(oid);
                    }
                }
            }
            let _ = revwalk.push_head();
        }
        revwalk
            .set_sorting(Sort::TIME | Sort::TOPOLOGICAL)
            .map_err(|e| e.message().to_string())?;

        let mut ref_map = build_ref_map(&repo);
        if let Ok(head) = repo.head() {
            if let Some(head_target) = head.target() {
                let refs = ref_map.entry(head_target.to_string()).or_default();
                if !head.is_branch() && !refs.iter().any(|value| value == "HEAD") {
                    refs.push("HEAD".to_string());
                }
            }
        }

        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;

        let mut result = Vec::new();
        let mut seen = HashSet::new();

        let mut candidate_oids: Vec<git2::Oid> = revwalk.flatten().take(max_count).collect();
        if quick {
            candidate_oids.extend(quick_tip_oids);
        }

        for oid in candidate_oids {
            if !seen.insert(oid) {
                continue;
            }
            let commit = match repo.find_commit(oid) {
                Ok(c) => c,
                Err(_) => continue,
            };

            let sha = oid.to_string();
            let short_sha = sha[..7.min(sha.len())].to_string();
            let timestamp = commit.time().seconds();
            let parent_shas: Vec<String> = commit.parent_ids().map(|id| id.to_string()).collect();
            let refs = ref_map.get(&sha).cloned().unwrap_or_default();

            result.push(CommitInfo {
                sha,
                short_sha,
                message: commit.message().unwrap_or("").trim().to_string(),
                author_name: commit.author().name().unwrap_or("Unknown").to_string(),
                author_email: commit.author().email().unwrap_or("").to_string(),
                committer_name: commit.committer().name().unwrap_or("Unknown").to_string(),
                committer_email: commit.committer().email().unwrap_or("").to_string(),
                timestamp,
                time_ago: time_ago(now, timestamp),
                parent_shas,
                refs,
            });
        }

        if quick {
            result.sort_by(|left, right| right.timestamp.cmp(&left.timestamp));
        }

        Ok(result)
    }

    pub fn author_deletion_stats(
        path: &str,
        max_count: usize,
    ) -> Result<Vec<(String, usize, usize)>, String> {
        let repo = GitRepository::open(path)?;
        if max_count == 0 {
            return Ok(Vec::new());
        }

        let mut revwalk = repo.revwalk().map_err(|e| e.message().to_string())?;
        revwalk.push_head().map_err(|e| e.message().to_string())?;
        revwalk
            .set_sorting(Sort::TOPOLOGICAL | Sort::TIME)
            .map_err(|e| e.message().to_string())?;

        let mut by_author: HashMap<String, (usize, usize)> = HashMap::new();

        for oid in revwalk.flatten().take(max_count) {
            let commit_object = match repo.find_commit(oid) {
                Ok(value) => value,
                Err(_) => continue,
            };

            let tree = match commit_object.tree() {
                Ok(value) => value,
                Err(_) => continue,
            };

            let parent_tree = if commit_object.parent_count() > 0 {
                commit_object
                    .parent(0)
                    .ok()
                    .and_then(|parent| parent.tree().ok())
            } else {
                None
            };

            let diff = match repo.diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None) {
                Ok(value) => value,
                Err(_) => continue,
            };

            let deletion_sum = match diff.stats() {
                Ok(stats) => stats.deletions(),
                Err(_) => 0,
            };

            if deletion_sum == 0 {
                continue;
            }

            let author = commit_object
                .author()
                .name()
                .unwrap_or("Unknown")
                .trim()
                .to_string();
            let author = if author.is_empty() {
                "Unknown".to_string()
            } else {
                author
            };

            let entry = by_author.entry(author).or_insert((0, 0));
            entry.0 += deletion_sum;
            entry.1 += 1;
        }

        let mut rows: Vec<(String, usize, usize)> = by_author
            .into_iter()
            .map(|(author, (deletions, commits_count))| (author, deletions, commits_count))
            .collect();

        rows.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| a.0.cmp(&b.0))
        });

        Ok(rows)
    }

    pub fn conflict_hotspots(
        path: &str,
        max_count: usize,
        lookback_months: Option<u32>,
    ) -> Result<Vec<ConflictHotspot>, String> {
        if max_count == 0 {
            return Ok(Vec::new());
        }

        let scan_limit = if max_count > 5000 {
            max_count
        } else {
            max_count.saturating_mul(8).max(800)
        };
        let commits = Self::commits(path, scan_limit)?;
        let cutoff = Self::lookback_cutoff_seconds(lookback_months);

        let mut by_path: HashMap<String, (usize, usize, usize)> = HashMap::new();
        let mut inspected_merges = 0usize;

        for commit in commits {
            if commit.parent_shas.len() < 2 {
                continue;
            }
            if !Self::is_in_lookback(commit.timestamp, cutoff) {
                continue;
            }
            if inspected_merges >= max_count {
                break;
            }

            inspected_merges += 1;
            let mentions_conflict = commit.message.to_lowercase().contains("conflict");

            let files = match Self::commit_files(path, &commit.sha) {
                Ok(value) => value,
                Err(_) => continue,
            };

            let mut seen_paths = HashSet::new();

            for file in files {
                let file_path = file.path.trim();
                if file_path.is_empty() {
                    continue;
                }
                if !seen_paths.insert(file_path.to_string()) {
                    continue;
                }

                let entry = by_path.entry(file_path.to_string()).or_insert((0, 0, 0));
                entry.0 += 1;
                entry.1 += 1;
                if mentions_conflict {
                    entry.0 += 2;
                    entry.2 += 1;
                }
            }
        }

        let mut hotspots: Vec<ConflictHotspot> = by_path
            .into_iter()
            .map(
                |(path, (score, merge_touches, conflict_mentions))| ConflictHotspot {
                    path,
                    score,
                    merge_touches,
                    conflict_mentions,
                    collision_index: conflict_mentions,
                },
            )
            .collect();

        hotspots.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| b.merge_touches.cmp(&a.merge_touches))
                .then_with(|| b.conflict_mentions.cmp(&a.conflict_mentions))
                .then_with(|| a.path.cmp(&b.path))
        });

        Ok(hotspots)
    }

    pub fn conflict_pairs(
        path: &str,
        max_count: usize,
        lookback_months: Option<u32>,
    ) -> Result<Vec<ConflictPair>, String> {
        if max_count == 0 {
            return Ok(Vec::new());
        }

        let scan_limit = if max_count > 5000 {
            max_count
        } else {
            max_count.saturating_mul(8).max(800)
        };

        let commits = Self::commits(path, scan_limit)?;
        let cutoff = Self::lookback_cutoff_seconds(lookback_months);
        let mut by_pair: HashMap<(String, String), (usize, usize, usize)> = HashMap::new();
        let mut inspected_merges = 0usize;

        for commit in commits {
            if commit.parent_shas.len() < 2 {
                continue;
            }
            if !Self::is_in_lookback(commit.timestamp, cutoff) {
                continue;
            }
            if inspected_merges >= max_count {
                break;
            }

            inspected_merges += 1;
            let mentions_conflict = commit.message.to_lowercase().contains("conflict");
            let files = match Self::commit_files(path, &commit.sha) {
                Ok(value) => value,
                Err(_) => continue,
            };

            let mut unique_paths: Vec<String> = files
                .into_iter()
                .map(|file| file.path.trim().to_string())
                .filter(|path_value| !path_value.is_empty())
                .collect();

            unique_paths.sort();
            unique_paths.dedup();

            if unique_paths.len() > 40 {
                unique_paths.truncate(40);
            }

            if unique_paths.len() < 2 {
                continue;
            }

            for left_idx in 0..unique_paths.len() {
                for right_idx in (left_idx + 1)..unique_paths.len() {
                    let left = unique_paths[left_idx].clone();
                    let right = unique_paths[right_idx].clone();
                    let entry = by_pair.entry((left, right)).or_insert((0, 0, 0));

                    entry.0 += 1;
                    entry.1 += 1;
                    if mentions_conflict {
                        entry.0 += 2;
                        entry.2 += 1;
                    }
                }
            }
        }

        let mut pairs: Vec<ConflictPair> = by_pair
            .into_iter()
            .map(
                |((left_path, right_path), (score, co_touches, conflict_touches))| ConflictPair {
                    left_path,
                    right_path,
                    co_touches,
                    conflict_touches,
                    score,
                },
            )
            .collect();

        pairs.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| b.conflict_touches.cmp(&a.conflict_touches))
                .then_with(|| b.co_touches.cmp(&a.co_touches))
                .then_with(|| a.left_path.cmp(&b.left_path))
                .then_with(|| a.right_path.cmp(&b.right_path))
        });

        if pairs.len() > 250 {
            pairs.truncate(250);
        }

        Ok(pairs)
    }

    pub fn repository_tree_paths(path: &str, max_count: usize) -> Result<Vec<String>, String> {
        if max_count == 0 {
            return Ok(Vec::new());
        }

        let repo_root = Path::new(path)
            .canonicalize()
            .map_err(|e| format!("Failed to access repository root: {}", e))?;

        let mut stack = vec![repo_root.clone()];
        let mut files = Vec::new();

        while let Some(current) = stack.pop() {
            if files.len() >= max_count {
                break;
            }

            let entries = match std::fs::read_dir(&current) {
                Ok(value) => value,
                Err(_) => continue,
            };

            for entry in entries {
                let entry = match entry {
                    Ok(value) => value,
                    Err(_) => continue,
                };

                let file_type = match entry.file_type() {
                    Ok(value) => value,
                    Err(_) => continue,
                };

                if file_type.is_dir() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if Self::should_skip_empty_scan_dir(&name) {
                        continue;
                    }
                    stack.push(entry.path());
                    continue;
                }

                if !file_type.is_file() {
                    continue;
                }

                if let Ok(relative) = entry.path().strip_prefix(&repo_root) {
                    let normalized = Self::normalize_relative_path(relative);
                    if !normalized.is_empty() {
                        files.push(normalized);
                    }
                }

                if files.len() >= max_count {
                    break;
                }
            }
        }

        files.sort();
        Ok(files)
    }

    fn resolve_branch_oid(
        repo: &Repository,
        branch_name: &str,
        remote: bool,
    ) -> Result<git2::Oid, String> {
        let trimmed = branch_name.trim();
        if trimmed.is_empty() {
            return Err("Branch name cannot be empty.".to_string());
        }

        let mut candidates: Vec<String> = Vec::new();
        if trimmed.starts_with("refs/") {
            candidates.push(trimmed.to_string());
        }

        if remote {
            let without_origin = trimmed.strip_prefix("origin/").unwrap_or(trimmed);
            candidates.push(format!("refs/remotes/origin/{}", without_origin));
            candidates.push(format!("origin/{}", without_origin));
        }

        let local_name = trimmed.strip_prefix("refs/heads/").unwrap_or(trimmed);
        candidates.push(format!("refs/heads/{}", local_name));
        candidates.push(local_name.to_string());

        let mut seen = HashSet::new();
        for candidate in candidates {
            if !seen.insert(candidate.clone()) {
                continue;
            }

            let object = match repo.revparse_single(&candidate) {
                Ok(value) => value,
                Err(_) => continue,
            };

            if let Ok(commit) = object.peel_to_commit() {
                return Ok(commit.id());
            }
        }

        Err(format!("Could not resolve branch reference: {}", trimmed))
    }

    pub fn merge_preflight_risk(
        path: &str,
        source_branch: &str,
        source_remote: bool,
        target_branch: &str,
        max_count: usize,
        lookback_months: Option<u32>,
    ) -> Result<MergeRiskPreflight, String> {
        let repo = GitRepository::open(path)?;

        let source_oid = Self::resolve_branch_oid(&repo, source_branch, source_remote)?;
        let target_oid = Self::resolve_branch_oid(&repo, target_branch, false)?;

        let source_commit = repo
            .find_commit(source_oid)
            .map_err(|e| e.message().to_string())?;
        let target_commit = repo
            .find_commit(target_oid)
            .map_err(|e| e.message().to_string())?;
        let base_oid = repo
            .merge_base(source_oid, target_oid)
            .map_err(|e| format!("Could not compute merge-base: {}", e.message()))?;
        let base_commit = repo
            .find_commit(base_oid)
            .map_err(|e| e.message().to_string())?;

        let source_tree = source_commit.tree().map_err(|e| e.message().to_string())?;
        let target_tree = target_commit.tree().map_err(|e| e.message().to_string())?;
        let base_tree = base_commit.tree().map_err(|e| e.message().to_string())?;

        let source_diff = repo
            .diff_tree_to_tree(Some(&base_tree), Some(&source_tree), None)
            .map_err(|e| e.message().to_string())?;
        let target_diff = repo
            .diff_tree_to_tree(Some(&base_tree), Some(&target_tree), None)
            .map_err(|e| e.message().to_string())?;

        let source_paths = Self::collect_diff_paths(&source_diff);
        let target_paths = Self::collect_diff_paths(&target_diff);

        let shared_paths: HashSet<String> =
            source_paths.intersection(&target_paths).cloned().collect();

        let hotspots = Self::conflict_hotspots(path, max_count, lookback_months)?;
        let hotspots_by_path: HashMap<String, ConflictHotspot> = hotspots
            .into_iter()
            .map(|item| (item.path.clone(), item))
            .collect();

        let mut suspect_files: Vec<ConflictHotspot> = shared_paths
            .iter()
            .filter_map(|path_value| hotspots_by_path.get(path_value).cloned())
            .collect();

        suspect_files.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| b.merge_touches.cmp(&a.merge_touches))
                .then_with(|| b.collision_index.cmp(&a.collision_index))
                .then_with(|| a.path.cmp(&b.path))
        });

        if suspect_files.len() > 20 {
            suspect_files.truncate(20);
        }

        let shared_count = shared_paths.len();
        let suspect_score_sum: usize = suspect_files.iter().map(|item| item.score).sum();
        let overlap_density_bonus = if source_paths.is_empty() {
            0
        } else {
            (shared_count.saturating_mul(100) / source_paths.len()).min(35)
        };
        let risk_score = suspect_score_sum
            .saturating_add(shared_count.saturating_mul(3))
            .saturating_add(overlap_density_bonus);

        Ok(MergeRiskPreflight {
            source_ref: if source_remote {
                format!(
                    "origin/{}",
                    source_branch.trim().trim_start_matches("origin/")
                )
            } else {
                source_branch.trim().to_string()
            },
            target_ref: target_branch.trim().to_string(),
            lookback_months,
            inspected_merges: max_count,
            risk_level: Self::merge_risk_level(risk_score),
            risk_score,
            shared_change_count: shared_count,
            suspect_count: suspect_files.len(),
            suspect_files,
        })
    }

    pub fn commit_tree_paths(path: &str, sha: &str) -> Result<Vec<String>, String> {
        let repo = GitRepository::open(path)?;
        let oid = git2::Oid::from_str(sha).map_err(|e| e.message().to_string())?;
        let commit = repo.find_commit(oid).map_err(|e| e.message().to_string())?;
        let tree = commit.tree().map_err(|e| e.message().to_string())?;

        let mut files = Vec::new();
        Self::collect_commit_tree_paths(&repo, &tree, "", &mut files)?;
        files.sort();
        Ok(files)
    }

    fn collect_commit_tree_paths(
        repo: &Repository,
        tree: &git2::Tree,
        prefix: &str,
        files: &mut Vec<String>,
    ) -> Result<(), String> {
        for entry in tree.iter() {
            let name = match entry.name() {
                Some(value) if !value.is_empty() => value,
                _ => continue,
            };

            let next_path = if prefix.is_empty() {
                name.to_string()
            } else {
                format!("{}/{}", prefix, name)
            };

            match entry.kind() {
                Some(git2::ObjectType::Blob) => {
                    files.push(next_path);
                }
                Some(git2::ObjectType::Tree) => {
                    let subtree = repo
                        .find_tree(entry.id())
                        .map_err(|e| e.message().to_string())?;
                    Self::collect_commit_tree_paths(repo, &subtree, &next_path, files)?;
                }
                _ => {}
            }
        }

        Ok(())
    }

    pub fn branches(path: &str) -> Result<Vec<BranchInfo>, String> {
        let repo = GitRepository::open(path)?;
        let head = repo.head().ok();
        let head_name = head.as_ref().and_then(|h| {
            if h.is_branch() {
                h.shorthand().map(|s| s.to_string())
            } else {
                None
            }
        });

        let mut result = Vec::new();

        for branch_type in [BranchType::Local, BranchType::Remote] {
            let Ok(iter) = repo.branches(Some(branch_type)) else {
                continue;
            };
            for item in iter.flatten() {
                let (branch, bt) = item;
                let Ok(Some(name)) = branch.name() else {
                    continue;
                };

                let is_head = head_name.as_deref() == Some(name);
                let is_remote = bt == BranchType::Remote;

                let upstream = branch
                    .upstream()
                    .ok()
                    .and_then(|u| u.name().ok().flatten().map(|s| s.to_string()));

                let (ahead, behind) = ahead_behind(&repo, &branch, &upstream);

                result.push(BranchInfo {
                    name: name.to_string(),
                    is_head,
                    is_remote,
                    upstream,
                    ahead,
                    behind,
                });
            }
        }

        Ok(result)
    }

    pub fn status(path: &str) -> Result<Vec<FileStatusInfo>, String> {
        let repo = GitRepository::open(path)?;
        if super::lfs::configured_repository(&repo) {
            return super::lfs::status(repo.workdir().and_then(Path::to_str).unwrap_or(path));
        }
        let repo_root = Path::new(path);
        let mut opts = StatusOptions::new();
        opts.include_untracked(true)
            .recurse_untracked_dirs(true)
            .include_ignored(false);

        let statuses = repo
            .statuses(Some(&mut opts))
            .map_err(|e| e.message().to_string())?;

        let mut files = Vec::new();
        let mut size_cache: HashMap<String, Option<u64>> = HashMap::new();

        for entry in statuses.iter() {
            let s = entry.status();
            let file_path = entry.path().unwrap_or("").to_string();
            let file_size_bytes = size_cache
                .entry(file_path.clone())
                .or_insert_with(|| Self::resolve_worktree_file_size(repo_root, &file_path))
                .to_owned();

            if s.is_index_new()
                || s.is_index_modified()
                || s.is_index_deleted()
                || s.is_index_renamed()
                || s.is_index_typechange()
            {
                files.push(FileStatusInfo {
                    path: file_path.clone(),
                    status: index_status_label(s),
                    staged: true,
                    conflicted: s.is_conflicted(),
                    file_size_bytes,
                });
            }

            if s.is_wt_new()
                || s.is_wt_modified()
                || s.is_wt_deleted()
                || s.is_wt_renamed()
                || s.is_wt_typechange()
            {
                files.push(FileStatusInfo {
                    path: file_path.clone(),
                    status: wt_status_label(s),
                    staged: false,
                    conflicted: s.is_conflicted(),
                    file_size_bytes,
                });
            }

            if s.is_conflicted() && !files.iter().any(|f| f.path == file_path) {
                files.push(FileStatusInfo {
                    path: file_path,
                    status: "conflicted".to_string(),
                    staged: false,
                    conflicted: true,
                    file_size_bytes,
                });
            }
        }

        Ok(files)
    }

    pub fn staged_diff_summary(path: &str) -> Result<StagedDiffSummary, String> {
        let repo = GitRepository::open(path)?;
        let head_tree = repo.head().ok().and_then(|head| head.peel_to_tree().ok());

        let diff = repo
            .diff_tree_to_index(head_tree.as_ref(), None, None)
            .map_err(|e| e.message().to_string())?;

        let mut total_lines_added = 0usize;
        let mut total_lines_removed = 0usize;
        let mut file_types = HashSet::new();
        let mut has_test_changes = false;
        let mut has_migration_changes = false;
        let mut scope_hits: HashMap<String, usize> = HashMap::new();

        let files_changed = diff.deltas().len();
        for idx in 0..files_changed {
            let Some(delta) = diff.get_delta(idx) else {
                continue;
            };

            let file_path = delta
                .new_file()
                .path()
                .or_else(|| delta.old_file().path())
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();

            if !file_path.is_empty() {
                let normalized = file_path.replace('\\', "/").to_lowercase();

                if normalized.contains("/test/")
                    || normalized.contains("/tests/")
                    || normalized.contains(".test.")
                    || normalized.contains(".spec.")
                {
                    has_test_changes = true;
                }

                if normalized.contains("/migration/")
                    || normalized.contains("/migrations/")
                    || normalized.contains("migrate")
                {
                    has_migration_changes = true;
                }

                let scope = Self::infer_scope_from_path(&normalized).to_string();
                let current = scope_hits.entry(scope).or_insert(0);
                *current += 1;

                if let Some(ext) = Path::new(&file_path)
                    .extension()
                    .and_then(|value| value.to_str())
                {
                    let cleaned = ext.trim().to_lowercase();
                    if !cleaned.is_empty() {
                        file_types.insert(format!(".{}", cleaned));
                    }
                }
            }

            if let Ok(Some(patch)) = git2::Patch::from_diff(&diff, idx) {
                if let Ok((_, additions, deletions)) = patch.line_stats() {
                    total_lines_added += additions;
                    total_lines_removed += deletions;
                }
            }
        }

        let inferred_scope = scope_hits
            .into_iter()
            .max_by_key(|(_, count)| *count)
            .map(|(scope, _)| scope)
            .unwrap_or_else(|| "general".to_string());

        let mut file_types_vec: Vec<String> = file_types.into_iter().collect();
        file_types_vec.sort();

        Ok(StagedDiffSummary {
            total_lines_added,
            total_lines_removed,
            files_changed,
            file_types: file_types_vec,
            has_test_changes,
            has_migration_changes,
            inferred_scope,
        })
    }

    pub fn get_empty_directories(path: &str, max_count: usize) -> Result<Vec<String>, String> {
        if max_count == 0 {
            return Ok(Vec::new());
        }

        let repo_root = Path::new(path)
            .canonicalize()
            .map_err(|e| format!("Failed to access repository root: {}", e))?;

        let mut stack = vec![repo_root.clone()];
        let mut result = Vec::new();

        while let Some(current) = stack.pop() {
            if result.len() >= max_count {
                break;
            }

            let mut has_any_entry = false;
            let entries = match std::fs::read_dir(&current) {
                Ok(v) => v,
                Err(_) => continue,
            };

            for entry in entries {
                let entry = match entry {
                    Ok(v) => v,
                    Err(_) => continue,
                };

                has_any_entry = true;
                let file_type = match entry.file_type() {
                    Ok(v) => v,
                    Err(_) => continue,
                };

                if file_type.is_dir() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if Self::should_skip_empty_scan_dir(&name) {
                        continue;
                    }
                    stack.push(entry.path());
                }
            }

            if current == repo_root || has_any_entry {
                continue;
            }

            if let Ok(relative) = current.strip_prefix(&repo_root) {
                let normalized = Self::normalize_relative_path(relative);
                if !normalized.is_empty() {
                    result.push(normalized);
                }
            }
        }

        result.sort();
        Ok(result)
    }

    pub fn add_gitkeep(path: &str, directory_path: &str, stage: bool) -> Result<String, String> {
        let repo_root = Path::new(path)
            .canonicalize()
            .map_err(|e| format!("Failed to access repository root: {}", e))?;

        let relative = Self::sanitize_relative_path(directory_path)?;
        let target_directory = repo_root.join(&relative);

        if !target_directory.exists() {
            std::fs::create_dir_all(&target_directory)
                .map_err(|e| format!("Failed to create target directory: {}", e))?;
        }

        if !target_directory.is_dir() {
            return Err("Target path is not a directory.".to_string());
        }

        let gitkeep_path = target_directory.join(".gitkeep");
        if !gitkeep_path.exists() {
            std::fs::write(&gitkeep_path, "")
                .map_err(|e| format!("Failed to create .gitkeep: {}", e))?;
        }

        let relative_gitkeep = format!("{}/.gitkeep", Self::normalize_relative_path(&relative));

        if stage {
            Self::stage_file(path, &relative_gitkeep)?;
        }

        Ok(relative_gitkeep)
    }

    pub fn stage_file(path: &str, file_path: &str) -> Result<(), String> {
        Self::stage_files(path, &[file_path.to_string()])
    }

    pub fn stage_files(path: &str, file_paths: &[String]) -> Result<(), String> {
        if file_paths.is_empty() {
            return Ok(());
        }

        let repo = GitRepository::open(path)?;
        if super::lfs::stage_if_lfs(&repo, file_paths)? { return Ok(()); }
        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        let pathspec: Vec<&Path> = file_paths.iter().map(Path::new).collect();
        index
            .add_all(pathspec.iter(), git2::IndexAddOption::DEFAULT, None)
            .map_err(|e| e.message().to_string())?;
        index.write().map_err(|e| e.message().to_string())?;
        Ok(())
    }

    pub fn unstage_file(path: &str, file_path: &str) -> Result<(), String> {
        Self::unstage_files(path, &[file_path.to_string()])
    }

    pub fn unstage_files(path: &str, file_paths: &[String]) -> Result<(), String> {
        if file_paths.is_empty() {
            return Ok(());
        }

        let repo = GitRepository::open(path)?;
        let paths: Vec<&Path> = file_paths.iter().map(Path::new).collect();

        if let Ok(head_obj) = repo.revparse_single("HEAD") {
            repo.reset_default(Some(&head_obj), paths)
                .map_err(|e| e.message().to_string())?;
            return Ok(());
        }

        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        for file in file_paths {
            let _ = index.remove_path(Path::new(file));
        }
        index.write().map_err(|e| e.message().to_string())?;
        Ok(())
    }

    #[allow(dead_code)]
    pub fn create_commit(path: &str, message: &str) -> Result<String, String> {
        Self::create_commit_with_options(path, message, false)
    }

    pub fn create_commit_with_options(
        path: &str,
        message: &str,
        allow_empty: bool,
    ) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        if super::interactive_rebase::is_active(&repo) {
            return Err("Use Amend Last Commit while editing, or Continue rebase after resolving conflicts.".into());
        }
        if matches!(
            repo.state(),
            git2::RepositoryState::Rebase
                | git2::RepositoryState::RebaseInteractive
                | git2::RepositoryState::RebaseMerge
        ) {
            return Err("A rebase is in progress. Resolve conflicts, then use Continue rebase in the toolbar.".into());
        }
        let is_merge = repo.state() == git2::RepositoryState::Merge;
        let is_cherry_pick = repo.state() == git2::RepositoryState::CherryPick;
        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        if index.has_conflicts() {
            return Err("Resolve all conflicts before committing.".to_string());
        }
        let tree_oid = index.write_tree().map_err(|e| e.message().to_string())?;
        let tree = repo
            .find_tree(tree_oid)
            .map_err(|e| e.message().to_string())?;
        let sig = repo.signature().map_err(|e| e.message().to_string())?;
        let head_parent = match repo.head() {
            Ok(head) => Some(head.peel_to_commit().map_err(|e| e.message().to_string())?),
            Err(error) if error.code() == git2::ErrorCode::UnbornBranch && !is_merge && !is_cherry_pick => None,
            Err(error) => return Err(error.message().to_string()),
        };

        let unchanged = head_parent.as_ref().map_or_else(|| tree.is_empty(), |parent| tree_oid == parent.tree_id());
        if !allow_empty && !is_merge && unchanged {
            return Err("No changes staged for commit.".to_string());
        }

        let mut parent_ids = HashSet::new();
        let mut parents: Vec<_> = head_parent.into_iter().collect();
        parent_ids.extend(parents.iter().map(|parent| parent.id()));

        if is_merge {
            let merge_head = std::fs::read_to_string(repo.path().join("MERGE_HEAD"))
                .map_err(|error| format!("Merge metadata could not be read: {}", error))?;
            for raw_oid in merge_head
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
            {
                let oid = git2::Oid::from_str(raw_oid)
                    .map_err(|error| format!("Invalid MERGE_HEAD '{}': {}", raw_oid, error))?;
                if parent_ids.insert(oid) {
                    parents.push(repo.find_commit(oid).map_err(|error| {
                        format!("Merge parent {} could not be loaded: {}", oid, error)
                    })?);
                }
            }

            if parents.len() < 2 {
                return Err(
                    "Merge cannot be completed because its second parent is missing.".to_string(),
                );
            }
        }

        let parent_refs: Vec<&git2::Commit<'_>> = parents.iter().collect();

        let oid = repo
            .commit(Some("HEAD"), &sig, &sig, message, &tree, &parent_refs)
            .map_err(|e| e.message().to_string())?;

        if is_merge || is_cherry_pick {
            repo.cleanup_state().map_err(|e| e.message().to_string())?;
        }

        Ok(oid.to_string())
    }

    fn restore_latest_pull_safety_stash(path: &str) -> Result<Option<String>, String> {
        let Some(stash_oid) =
            StashService::latest_stash_oid_with_message_prefix(path, PULL_SAFETY_STASH_PREFIX)?
        else {
            return Ok(None);
        };

        StashService::restore_stash_with_index(path, stash_oid).map(Some)
    }

    pub fn restore_pull_safety_stash(path: &str) -> Result<String, String> {
        Ok(Self::restore_latest_pull_safety_stash(path)?
            .unwrap_or_else(|| "No GitSwamp pull safety stash was found.".to_string()))
    }

    pub fn abort_merge(path: &str, restore_pull_safety_stash: bool) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        if repo.state() != git2::RepositoryState::Merge {
            return Err("No merge is currently in progress.".to_string());
        }
        let pre_merge_head = repo.head().ok().and_then(|head| head.target());
        let matching_safety_stash = if restore_pull_safety_stash {
            StashService::latest_stash_oid_with_message_prefix(path, PULL_SAFETY_STASH_PREFIX)?
                .filter(|stash_oid| {
                    let Some(head_oid) = pre_merge_head else {
                        return false;
                    };
                    repo.find_commit(*stash_oid)
                        .ok()
                        .and_then(|commit| commit.parent_id(0).ok())
                        == Some(head_oid)
                })
        } else {
            None
        };
        drop(repo);

        let abort_result = RemoteService::run_git_command(path, &["merge", "--abort"])?;
        let restored = matching_safety_stash
            .map(|stash_oid| StashService::restore_stash_with_index(path, stash_oid))
            .transpose()?;

        let mut result = if abort_result.trim().is_empty() {
            "Merge aborted.".to_string()
        } else {
            abort_result
        };
        if let Some(restored_message) = restored {
            result.push(' ');
            result.push_str(&restored_message);
        }
        Ok(result)
    }

    pub fn checkout_branch(path: &str, branch_name: &str) -> Result<(), String> {
        let repo = GitRepository::open(path)?;
        super::interactive_rebase::require_inactive(&repo)?;
        let trimmed = branch_name.trim();
        if trimmed.is_empty() {
            return Err("Branch name cannot be empty.".to_string());
        }

        if let Some(local_name) = trimmed.strip_prefix("refs/heads/") {
            return Self::checkout_local_branch(&repo, local_name);
        }

        if let Some(remote_ref) = trimmed.strip_prefix("refs/remotes/") {
            let (remote_name, remote_branch) = remote_ref
                .split_once('/')
                .ok_or_else(|| "Remote branch reference is invalid.".to_string())?;
            return Self::checkout_remote_branch(&repo, remote_name, remote_branch);
        }

        Self::checkout_local_branch(&repo, trimmed)
    }
    pub fn pull(path: &str, token: Option<&str>, auto_stash: bool) -> Result<String, String> {
        RemoteService::pull(path, token, auto_stash)
    }

    pub fn push(path: &str, token: Option<&str>) -> Result<String, String> {
        RemoteService::push(path, token)
    }

    pub fn push_force(path: &str, token: Option<&str>) -> Result<String, String> {
        RemoteService::push_force(path, token)
    }

    pub fn fetch_all(path: &str, token: Option<&str>) -> Result<String, String> {
        RemoteService::fetch_all(path, token)
    }

    pub fn fetch_remote(path: &str, token: Option<&str>, remote_name: &str) -> Result<String, String> {
        RemoteService::fetch_remote(path, token, remote_name)
    }

    pub fn run_git_command(path: &str, args: &[&str]) -> Result<String, String> {
        RemoteService::run_git_command(path, args)
    }

    pub fn run_shell_command(path: &str, command: &str) -> Result<String, String> {
        RemoteService::run_shell_command(path, command)
    }

    pub fn run_fast_script(path: &str, script_type: &str, body: &str) -> Result<String, String> {
        RemoteService::run_fast_script(path, script_type, body)
    }

    pub fn remove_cached_all(path: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        let pathspec = [Path::new(".")];

        index
            .remove_all(pathspec.iter(), None)
            .map_err(|e| e.message().to_string())?;
        index.write().map_err(|e| e.message().to_string())?;

        Ok("Removed tracked files from index (equivalent to git rm -r --cached .).".to_string())
    }

    pub fn cherry_pick(path: &str, sha: &str) -> Result<CommitOperationResult, String> {
        let repo = GitRepository::open(path)?;
        super::interactive_rebase::require_inactive(&repo)?;
        let oid = git2::Oid::from_str(sha).map_err(|e| e.message().to_string())?;
        let commit = repo.find_commit(oid).map_err(|e| e.message().to_string())?;
        repo.cherrypick(&commit, None)
            .map_err(|e| e.message().to_string())?;
        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        if index.has_conflicts() {
            return Err("Cherry-pick has conflicts. Resolve them manually.".to_string());
        }
        let tree_oid = index.write_tree().map_err(|e| e.message().to_string())?;
        let tree = repo
            .find_tree(tree_oid)
            .map_err(|e| e.message().to_string())?;
        let sig = repo.signature().map_err(|e| e.message().to_string())?;
        let head = repo.head().map_err(|e| e.message().to_string())?;
        let parent = head.peel_to_commit().map_err(|e| e.message().to_string())?;
        let msg = commit.message().unwrap_or("cherry-pick");
        let result = repo.commit(Some("HEAD"), &sig, &sig, msg, &tree, &[&parent])
            .map_err(|e| e.message().to_string())?;
        repo.cleanup_state().map_err(|e| e.message().to_string())?;
        Ok(CommitOperationResult { message: "Cherry-pick complete.", sha: result.to_string() })
    }

    pub fn abort_cherry_pick(path: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        if !matches!(repo.state(), git2::RepositoryState::CherryPick | git2::RepositoryState::CherryPickSequence) {
            return Err("No cherry-pick is currently in progress.".to_string());
        }
        drop(repo);
        RemoteService::run_git_command(path, &["cherry-pick", "--abort"])?;
        Ok("Cherry-pick aborted.".to_string())
    }

    pub fn revert_commit(path: &str, sha: &str) -> Result<CommitOperationResult, String> {
        let repo = GitRepository::open(path)?;
        super::interactive_rebase::require_inactive(&repo)?;
        let oid = git2::Oid::from_str(sha).map_err(|e| e.message().to_string())?;
        let commit = repo.find_commit(oid).map_err(|e| e.message().to_string())?;
        repo.revert(&commit, None)
            .map_err(|e| e.message().to_string())?;
        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        if index.has_conflicts() {
            return Err("Revert has conflicts. Resolve them manually.".to_string());
        }
        let tree_oid = index.write_tree().map_err(|e| e.message().to_string())?;
        let tree = repo
            .find_tree(tree_oid)
            .map_err(|e| e.message().to_string())?;
        let sig = repo.signature().map_err(|e| e.message().to_string())?;
        let head = repo.head().map_err(|e| e.message().to_string())?;
        let parent = head.peel_to_commit().map_err(|e| e.message().to_string())?;
        let msg = format!(
            "Revert \"{}\"",
            commit.message().unwrap_or("").lines().next().unwrap_or("")
        );
        let result = repo.commit(Some("HEAD"), &sig, &sig, &msg, &tree, &[&parent])
            .map_err(|e| e.message().to_string())?;
        repo.cleanup_state().map_err(|e| e.message().to_string())?;
        Ok(CommitOperationResult { message: "Revert complete.", sha: result.to_string() })
    }

    pub fn reset_to_commit(path: &str, sha: &str, mode: &str, visualise: bool) -> Result<ResetCommitResult, String> {
        let repo = GitRepository::open(path)?;
        super::interactive_rebase::require_inactive(&repo)?;
        let oid = git2::Oid::from_str(sha).map_err(|e| e.message().to_string())?;
        let commit = repo
            .find_commit(oid)
            .map_err(|e| e.message().to_string())?
            .into_object();
        let reset_type = match mode {
            "soft" => git2::ResetType::Soft,
            "hard" => git2::ResetType::Hard,
            _ => git2::ResetType::Mixed,
        };
        let previous_sha = if visualise {
            repo.head().ok().and_then(|head| head.target()).map(|id| id.to_string())
        } else {
            None
        };
        repo.reset(&commit, reset_type, None)
            .map_err(|e| e.message().to_string())?;
        Ok(ResetCommitResult {
            message: format!("Reset ({}) to {}.", mode, &sha[..7.min(sha.len())]),
            previous_sha,
        })
    }

    pub fn rebase_branch_onto(
        path: &str,
        source_branch: &str,
        source_remote: bool,
        target_branch: &str,
    ) -> Result<String, String> {
        let source = source_branch.trim();
        let target = target_branch.trim();

        if source.is_empty() {
            return Err("Source branch cannot be empty.".to_string());
        }
        if target.is_empty() {
            return Err("Target branch cannot be empty.".to_string());
        }
        if source == target {
            return Err("Source and target branches are the same.".to_string());
        }

        let repo = GitRepository::open(path)?;
        if source_remote {
            Self::ensure_local_branch_from_origin(&repo, source)?;
        }
        drop(repo);

        Self::checkout_branch(path, source)?;

        let repo = GitRepository::open(path)?;
        let target_annotated = Self::resolve_target_annotated_commit(&repo, target)?;
        let mut rebase = repo
            .rebase(None, Some(&target_annotated), None, None)
            .map_err(|e| e.message().to_string())?;

        match Self::advance_rebase_operations(&repo, &mut rebase)? {
            RebaseRunState::Completed => Ok(format!("Rebased '{}' onto '{}'.", source, target)),
            RebaseRunState::Conflicts => Err(Self::rebase_conflict_error(
                "Rebase has conflicts. Resolve files, then use Continue, Skip, or Abort.",
            )),
        }
    }

    pub fn rebase_continue(path: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        let mut rebase = repo
            .open_rebase(None)
            .map_err(|_| "No active rebase operation.".to_string())?;

        let index = repo.index().map_err(|e| e.message().to_string())?;
        if index.has_conflicts() {
            return Err(Self::rebase_conflict_error(
                "Resolve all rebase conflicts before continuing.",
            ));
        }

        if rebase.operation_current().is_some() {
            Self::commit_rebase_step(&repo, &mut rebase)?;
        }

        match Self::advance_rebase_operations(&repo, &mut rebase)? {
            RebaseRunState::Completed => Ok("Rebase continue completed.".to_string()),
            RebaseRunState::Conflicts => Err(Self::rebase_conflict_error(
                "Rebase stopped on another conflicting patch.",
            )),
        }
    }

    pub fn rebase_abort(path: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        let mut rebase = repo
            .open_rebase(None)
            .map_err(|_| "No active rebase operation.".to_string())?;

        rebase.abort().map_err(|e| e.message().to_string())?;
        let _ = repo.cleanup_state();
        Ok("Rebase aborted.".to_string())
    }

    pub fn rebase_skip(path: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        let mut rebase = repo
            .open_rebase(None)
            .map_err(|_| "No active rebase operation.".to_string())?;

        repo.checkout_head(Some(git2::build::CheckoutBuilder::default().force()))
            .map_err(|e| e.message().to_string())?;

        let current_before = rebase.operation_current();
        match rebase.next() {
            Some(Ok(_)) => {
                if current_before == rebase.operation_current() {
                    return Err("Unable to advance rebase operation while skipping.".to_string());
                }

                let index = repo.index().map_err(|e| e.message().to_string())?;
                if index.has_conflicts() {
                    return Err(Self::rebase_conflict_error(
                        "Skip moved to the next patch, but it also has conflicts.",
                    ));
                }

                Self::commit_rebase_step(&repo, &mut rebase)?;
            }
            Some(Err(e)) => return Err(e.message().to_string()),
            None => {
                Self::finish_rebase(&repo, &mut rebase)?;
                return Ok("Rebase finished after skipping the current patch.".to_string());
            }
        }

        match Self::advance_rebase_operations(&repo, &mut rebase)? {
            RebaseRunState::Completed => {
                Ok("Skipped current patch and continued rebase.".to_string())
            }
            RebaseRunState::Conflicts => Err(Self::rebase_conflict_error(
                "Rebase stopped on another conflicting patch.",
            )),
        }
    }

    pub fn checkout_commit(path: &str, sha: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        super::interactive_rebase::require_inactive(&repo)?;
        let oid = git2::Oid::from_str(sha).map_err(|e| e.message().to_string())?;
        let commit = repo.find_commit(oid).map_err(|e| e.message().to_string())?;
        let obj = commit.as_object();
        repo.checkout_tree(obj, Some(git2::build::CheckoutBuilder::default().safe()))
            .map_err(|e| e.message().to_string())?;
        repo.set_head_detached(oid)
            .map_err(|e| e.message().to_string())?;
        Ok(format!("Checked out {}.", &sha[..7.min(sha.len())]))
    }

    pub fn create_tag_at(path: &str, name: &str, sha: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        let oid = git2::Oid::from_str(sha).map_err(|e| e.message().to_string())?;
        let obj = repo
            .find_object(oid, None)
            .map_err(|e| e.message().to_string())?;
        repo.tag_lightweight(name, &obj, false)
            .map_err(|e| e.message().to_string())?;
        Ok(format!("Tag '{}' created.", name))
    }

    pub fn clone_repo_with_progress<F>(
        url: &str,
        path: &str,
        shallow: bool,
        folder_name: Option<&str>,
        token: Option<&str>,
        mut progress: F,
    ) -> Result<String, String>
    where
        F: FnMut(CloneProgressUpdate),
    {
        let normalized_url = normalize_clone_source(url);
        let url = normalized_url.as_str();
        if url.is_empty() {
            return Err("Enter a repository URL or path to clone.".to_string());
        }
        let default_folder;
        let selected_name = folder_name
            .map(str::trim)
            .filter(|name| !name.is_empty());
        let selected_name = match selected_name {
            Some(name) => name,
            None => {
                default_folder = default_clone_folder(url).ok_or_else(|| {
                    "Could not determine a repository folder from the clone URL. Enter a repository URL or specify a folder name.".to_string()
                })?;
                &default_folder
            }
        };

        if selected_name.contains('/') || selected_name.contains('\\') {
            return Err("Folder name cannot contain path separators.".to_string());
        }
        if Path::new(selected_name).file_name() != Some(std::ffi::OsStr::new(selected_name)) {
            return Err("Folder name is invalid.".to_string());
        }

        let base = Path::new(path.trim());
        if base.as_os_str().is_empty() {
            return Err("Choose a folder to clone into.".to_string());
        }
        // The default clone folder (e.g. ~/Repozitoriji) may not exist yet on a
        // fresh machine; create it instead of failing with an IO error.
        if !base.exists() {
            std::fs::create_dir_all(base)
                .map_err(|e| format!("Could not create clone folder {}: {e}", base.display()))?;
        }
        let dest = base.join(selected_name);
        if dest.exists()
            && std::fs::read_dir(&dest)
                .map(|mut entries| entries.next().is_some())
                .unwrap_or(true)
        {
            return Err(format!(
                "A folder named \"{selected_name}\" already exists in {} and is not empty. Pick another folder name or location.",
                base.display()
            ));
        }

        let clone_url = url.to_string();
        let destination = dest.to_string_lossy().to_string();

        progress(CloneProgressUpdate {
            url: clone_url.clone(),
            destination: destination.clone(),
            phase: "preparing".to_string(),
            percent: 0,
            message: "Preparing clone...".to_string(),
            received_objects: 0,
            total_objects: 0,
            indexed_objects: 0,
            received_bytes: 0,
            indexed_deltas: 0,
            total_deltas: 0,
        });

        let progress_url = clone_url.clone();
        let progress_destination = destination.clone();
        let mut last_emit = Instant::now()
            .checked_sub(Duration::from_secs(1))
            .unwrap_or_else(Instant::now);

        let mut callbacks = git2::RemoteCallbacks::new();
        callbacks.transfer_progress(move |stats| {
            let total_objects = stats.total_objects();
            let received_objects = stats.received_objects();
            let indexed_objects = stats.indexed_objects();
            let received_bytes = stats.received_bytes();
            let indexed_deltas = stats.indexed_deltas();
            let total_deltas = stats.total_deltas();

            let now = Instant::now();
            let completed = total_objects > 0 && indexed_objects >= total_objects;
            if !completed && now.duration_since(last_emit) < Duration::from_millis(120) {
                return true;
            }
            last_emit = now;

            let phase = if total_objects == 0 || received_objects < total_objects {
                "receiving"
            } else if indexed_objects < total_objects {
                "indexing"
            } else {
                "finalizing"
            };

            let mut percent = if total_objects > 0 {
                (((received_objects.max(indexed_objects)) as f64 / total_objects as f64) * 100.0)
                    .round()
                    .clamp(0.0, 100.0) as u8
            } else {
                0
            };

            if phase != "finalizing" {
                percent = percent.min(99);
            }

            let message = if total_objects > 0 {
                format!(
                    "{} objects: {}/{}",
                    phase,
                    received_objects.max(indexed_objects),
                    total_objects
                )
            } else {
                "Receiving objects...".to_string()
            };

            progress(CloneProgressUpdate {
                url: progress_url.clone(),
                destination: progress_destination.clone(),
                phase: phase.to_string(),
                percent,
                message,
                received_objects,
                total_objects,
                indexed_objects,
                received_bytes,
                indexed_deltas,
                total_deltas,
            });

            true
        });

        if let Some(t) = token {
            let tok = t.to_string();
            let mut https_attempt = 0usize;
            callbacks.credentials(move |remote_url, username_from_url, allowed| {
                let remote_url_lower = remote_url.to_lowercase();
                let is_bitbucket = remote_url_lower.contains(BITBUCKET_HOST);
                let auth_user = if remote_url_lower.contains(GITHUB_HOST) {
                    AUTH_USER_GITHUB
                } else if is_bitbucket {
                    AUTH_USER_BITBUCKET
                } else if remote_url_lower.contains(AZURE_HOST)
                    || remote_url_lower.contains(AZURE_LEGACY_HOST)
                {
                    "pat"
                } else {
                    AUTH_USER_GITLAB
                };

                let bitbucket_split = split_bitbucket_credentials(remote_url, &tok);
                let secret = bitbucket_split
                    .as_ref()
                    .map(|(_, secret)| secret.clone())
                    .unwrap_or_else(|| tok.clone());

                let mut users: Vec<String> = Vec::new();
                if let Some((user, _)) = &bitbucket_split {
                    users.push(user.clone());
                }
                if is_bitbucket {
                    users.push(AUTH_USER_BITBUCKET_API.to_string());
                    users.push(AUTH_USER_BITBUCKET.to_string());
                }
                if users.is_empty() {
                    users.push(
                        username_from_url
                            .map(|value| value.to_string())
                            .unwrap_or_else(|| auth_user.to_string()),
                    );
                }

                if allowed.contains(git2::CredentialType::USER_PASS_PLAINTEXT) {
                    let user = users
                        .get(https_attempt)
                        .or_else(|| users.last())
                        .cloned()
                        .unwrap_or_else(|| auth_user.to_string());
                    https_attempt = https_attempt.saturating_add(1);
                    return git2::Cred::userpass_plaintext(&user, &secret);
                }
                if allowed.contains(git2::CredentialType::USERNAME) {
                    let user = users.get(https_attempt).or_else(|| users.last()).cloned();
                    if let Some(user) = user {
                        return git2::Cred::username(&user);
                    }
                    return git2::Cred::username(auth_user);
                }
                git2::Cred::default()
            });
        }
        let mut fetch_opts = git2::FetchOptions::new();
        fetch_opts.remote_callbacks(callbacks);
        if shallow {
            fetch_opts.depth(1);
        }

        let mut builder = git2::build::RepoBuilder::new();
        builder.fetch_options(fetch_opts);

        builder
            .clone(&clone_url, &dest)
            .map_err(|e| e.message().to_string())?;
        Ok(destination)
    }

    pub fn init_repo(path: &str, branch_name: Option<&str>) -> Result<String, String> {
        std::fs::create_dir_all(path).map_err(|e| e.to_string())?;
        let repo = Repository::init(path).map_err(|e| e.message().to_string())?;
        let branch = branch_name.unwrap_or(DEFAULT_BRANCH);

        let sig = repo
            .signature()
            .or_else(|_| git2::Signature::now(DEFAULT_COMMIT_AUTHOR, DEFAULT_COMMIT_EMAIL))
            .map_err(|e| e.message().to_string())?;

        let tree_id = repo
            .index()
            .map_err(|e| e.message().to_string())?
            .write_tree()
            .map_err(|e| e.message().to_string())?;
        let tree = repo
            .find_tree(tree_id)
            .map_err(|e| e.message().to_string())?;

        repo.commit(
            Some(&format!("refs/heads/{}", branch)),
            &sig,
            &sig,
            "Initial commit",
            &tree,
            &[],
        )
        .map_err(|e| e.message().to_string())?;

        drop(tree);

        repo.set_head(&format!("refs/heads/{}", branch))
            .map_err(|e| e.message().to_string())?;

        Ok(format!("Initialized repository with branch '{}'.", branch))
    }

    pub fn initialize_empty_repo(path: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;

        let branch = match repo.head() {
            Ok(head) if head.is_branch() => head
                .shorthand()
                .map(|name| name.to_string())
                .filter(|name| !name.is_empty() && name != "HEAD")
                .unwrap_or_else(|| Self::unborn_branch_name(&repo)),
            _ => Self::unborn_branch_name(&repo),
        };

        let name = Path::new(path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| branch.clone());

        let readme_path = Path::new(path).join("README.md");
        if !readme_path.exists() {
            std::fs::write(&readme_path, format!("# {}\n", name)).map_err(|e| e.to_string())?;
        }

        Self::stage_files(path, &["README.md".to_string()])?;

        let sig = repo
            .signature()
            .or_else(|_| git2::Signature::now(DEFAULT_COMMIT_AUTHOR, DEFAULT_COMMIT_EMAIL))
            .map_err(|e| e.message().to_string())?;

        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        let tree_id = index.write_tree().map_err(|e| e.message().to_string())?;
        let tree = repo
            .find_tree(tree_id)
            .map_err(|e| e.message().to_string())?;

        repo.commit(
            Some(&format!("refs/heads/{}", branch)),
            &sig,
            &sig,
            "Initial commit",
            &tree,
            &[],
        )
        .map_err(|e| e.message().to_string())?;

        drop(tree);

        repo.set_head(&format!("refs/heads/{}", branch))
            .map_err(|e| e.message().to_string())?;

        Ok(format!("Initialized repository '{}' with README.md.", name))
    }

    pub fn search_commits(
        path: &str,
        query: &str,
        max_count: usize,
    ) -> Result<Vec<CommitInfo>, String> {
        let repo = GitRepository::open(path)?;
        let q = query.trim().to_lowercase();
        let coauthor = q.strip_prefix("coauthor:").or_else(|| q.strip_prefix("co-author:")).map(str::trim);
        if q.is_empty() || coauthor == Some("") || max_count == 0 {
            return Ok(Vec::new());
        }
        let search_sha = coauthor.is_none() && q.len() <= 40 && q.bytes().all(|byte| byte.is_ascii_hexdigit());

        let mut revwalk = repo.revwalk().map_err(|e| e.message().to_string())?;
        if let Ok(branches) = repo.branches(Some(BranchType::Local)) {
            for item in branches.flatten() {
                if let Some(oid) = item.0.get().target() {
                    let _ = revwalk.push(oid);
                }
            }
        }
        if let Ok(branches) = repo.branches(Some(BranchType::Remote)) {
            for item in branches.flatten() {
                if let Some(oid) = item.0.get().target() {
                    let _ = revwalk.push(oid);
                }
            }
        }
        let _ = revwalk.push_head();
        revwalk
            .set_sorting(Sort::TIME | Sort::TOPOLOGICAL)
            .map_err(|e| e.message().to_string())?;

        let ref_map = build_ref_map(&repo);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;

        let mut result = Vec::new();
        for oid in revwalk.flatten() {
            let commit = match repo.find_commit(oid) {
                Ok(c) => c,
                Err(_) => continue,
            };

            if let Some(query) = coauthor {
                if !super::commit_coauthors::matches(&commit, query) { continue; }
            }
            let message = commit.message().unwrap_or("").trim();
            let author = commit.author();
            let author_name = author.name().unwrap_or("Unknown");
            let author_email = author.email().unwrap_or("");
            // Ordinary message search already includes the literal Co-authored-by trailers.
            if coauthor.is_none()
                && !message.to_lowercase().contains(&q)
                && !author_name.to_lowercase().contains(&q)
                && !author_email.to_lowercase().contains(&q)
                && !(search_sha && oid.to_string().starts_with(&q))
            {
                continue;
            }

            let sha = oid.to_string();
            let short_sha = sha[..7.min(sha.len())].to_string();
            let timestamp = commit.time().seconds();
            let parent_shas: Vec<String> = commit.parent_ids().map(|id| id.to_string()).collect();
            let refs = ref_map.get(&sha).cloned().unwrap_or_default();

            result.push(CommitInfo {
                sha,
                short_sha,
                message: message.to_owned(),
                author_name: author_name.to_owned(),
                author_email: author_email.to_owned(),
                committer_name: commit.committer().name().unwrap_or("Unknown").to_string(),
                committer_email: commit.committer().email().unwrap_or("").to_string(),
                timestamp,
                time_ago: time_ago(now, timestamp),
                parent_shas,
                refs,
            });

            if result.len() >= max_count {
                break;
            }
        }

        Ok(result)
    }

    pub fn commit_files(path: &str, sha: &str) -> Result<Vec<CommitFileInfo>, String> {
        let repo = GitRepository::open(path)?;
        let oid = git2::Oid::from_str(sha).map_err(|e| e.message().to_string())?;
        let commit = repo.find_commit(oid).map_err(|e| e.message().to_string())?;
        let tree = commit.tree().map_err(|e| e.message().to_string())?;

        let parent_tree = if commit.parent_count() > 0 {
            Some(
                commit
                    .parent(0)
                    .map_err(|e| e.message().to_string())?
                    .tree()
                    .map_err(|e| e.message().to_string())?,
            )
        } else {
            None
        };

        let diff = repo
            .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
            .map_err(|e| e.message().to_string())?;

        let n = diff.deltas().len();
        let mut files = Vec::with_capacity(n);
        for idx in 0..n {
            let delta = diff.get_delta(idx).unwrap();
            let file_path = delta
                .new_file()
                .path()
                .or_else(|| delta.old_file().path())
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_default();
            let status = match delta.status() {
                git2::Delta::Added => "added",
                git2::Delta::Deleted => "deleted",
                git2::Delta::Modified => "modified",
                git2::Delta::Renamed => "renamed",
                git2::Delta::Copied => "copied",
                _ => "changed",
            };
            let (additions, deletions) = match git2::Patch::from_diff(&diff, idx) {
                Ok(Some(patch)) => patch.line_stats().map(|(_, a, d)| (a, d)).unwrap_or((0, 0)),
                _ => (0, 0),
            };
            files.push(CommitFileInfo {
                path: file_path,
                status: status.to_string(),
                additions,
                deletions,
            });
        }
        Ok(files)
    }

    fn remember_lost_commit(
        commits: &mut Vec<LostCommitInfo>,
        candidate: LostCommitInfo,
        max_count: usize,
    ) {
        if commits.len() < max_count {
            commits.push(candidate);
            return;
        }

        let Some((oldest_index, oldest)) =
            commits.iter().enumerate().min_by(|(_, left), (_, right)| {
                left.timestamp
                    .cmp(&right.timestamp)
                    .then_with(|| right.sha.cmp(&left.sha))
            })
        else {
            return;
        };

        if candidate.timestamp > oldest.timestamp
            || (candidate.timestamp == oldest.timestamp && candidate.sha < oldest.sha)
        {
            commits[oldest_index] = candidate;
        }
    }

    pub fn lost_commits(path: &str, max_count: usize) -> Result<Vec<LostCommitInfo>, String> {
        let repo = GitRepository::open(path)?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;
        let max_count = max_count.clamp(1, 200);
        let mut reachable = HashSet::new();
        let mut revwalk = repo.revwalk().map_err(|e| e.message().to_string())?;
        let _ = revwalk.set_sorting(Sort::NONE);

        if let Ok(head) = repo.head() {
            if let Ok(head_commit) = head.peel(git2::ObjectType::Commit) {
                let _ = revwalk.push(head_commit.id());
            }
        }

        if let Ok(references) = repo.references() {
            for reference_result in references {
                let Ok(reference) = reference_result else {
                    continue;
                };
                let Ok(commit_object) = reference.peel(git2::ObjectType::Commit) else {
                    continue;
                };
                let _ = revwalk.push(commit_object.id());
            }
        }

        for oid_result in revwalk {
            if let Ok(oid) = oid_result {
                reachable.insert(oid);
            }
        }

        let odb = repo.odb().map_err(|e| e.message().to_string())?;
        let mut commits = Vec::with_capacity(max_count.min(32));
        odb.foreach(|oid| {
            if reachable.contains(oid) {
                return true;
            }

            let Ok((_, git2::ObjectType::Commit)) = odb.read_header(*oid) else {
                return true;
            };
            let Ok(commit) = repo.find_commit(*oid) else {
                return true;
            };

            let sha = oid.to_string();
            let short_sha = sha[..7.min(sha.len())].to_string();
            let timestamp = commit.time().seconds();
            let parent_shas: Vec<String> = commit.parent_ids().map(|id| id.to_string()).collect();
            Self::remember_lost_commit(
                &mut commits,
                LostCommitInfo {
                    sha,
                    short_sha,
                    message: commit.message().unwrap_or("").trim().to_string(),
                    author_name: commit.author().name().unwrap_or("Unknown").to_string(),
                    author_email: commit.author().email().unwrap_or("").to_string(),
                    timestamp,
                    time_ago: time_ago(now, timestamp),
                    parent_shas,
                    source: "unreachable".to_string(),
                },
                max_count,
            );
            true
        })
        .map_err(|e| e.message().to_string())?;

        commits.sort_by(|a, b| {
            b.timestamp
                .cmp(&a.timestamp)
                .then_with(|| a.sha.cmp(&b.sha))
        });
        Ok(commits)
    }

    pub fn create_branch(path: &str, name: &str, start_point: Option<&str>) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        let commit = if let Some(sp) = start_point {
            let obj = repo
                .revparse_single(sp)
                .map_err(|e| e.message().to_string())?;
            obj.peel_to_commit().map_err(|e| e.message().to_string())?
        } else {
            let head = repo.head().map_err(|e| e.message().to_string())?;
            head.peel_to_commit().map_err(|e| e.message().to_string())?
        };
        repo.branch(name, &commit, false)
            .map_err(|e| e.message().to_string())?;

        Ok(commit.id().to_string())
    }

    pub fn delete_branch(path: &str, name: &str) -> Result<(), String> {
        let repo = GitRepository::open(path)?;
        let mut branch = repo
            .find_branch(name, BranchType::Local)
            .map_err(|e| e.message().to_string())?;
        branch.delete().map_err(|e| e.message().to_string())?;
        Ok(())
    }

    pub fn stash_list(path: &str) -> Result<Vec<StashInfo>, String> {
        StashService::stash_list(path)
    }

    pub fn stash_push(
        path: &str,
        message: Option<&str>,
        include_untracked: bool,
    ) -> Result<String, String> {
        StashService::stash_push(path, message, include_untracked)
    }

    pub fn stash_pop(path: &str, index: usize) -> Result<String, String> {
        StashService::stash_pop(path, index)
    }

    pub fn stash_apply(path: &str, index: usize) -> Result<String, String> {
        StashService::stash_apply(path, index)
    }

    pub fn stash_drop(path: &str, index: usize) -> Result<String, String> {
        StashService::stash_drop(path, index)
    }

    pub fn stash_files(path: &str, index: usize, sha: Option<&str>) -> Result<Vec<CommitFileInfo>, String> {
        StashService::stash_files(path, index, sha)
    }

    pub fn tags(path: &str) -> Result<Vec<TagInfo>, String> {
        let repo = GitRepository::open(path)?;
        let mut result = Vec::new();
        let tag_names = repo.tag_names(None).map_err(|e| e.message().to_string())?;
        for name in tag_names.iter().flatten() {
            let refname = format!("refs/tags/{}", name);
            if let Ok(reference) = repo.find_reference(&refname) {
                let object = match repo.revparse_single(&refname) {
                    Ok(o) => o,
                    Err(_) => continue,
                };

                let target = object
                    .peel(git2::ObjectType::Commit)
                    .map(|o| o.id().to_string())
                    .unwrap_or_else(|_| object.id().to_string());

                let (message, is_annotated) = if let Some(tag_oid) = reference.target() {
                    if let Ok(tag) = repo.find_tag(tag_oid) {
                        (tag.message().map(|m| m.to_string()), true)
                    } else {
                        (None, false)
                    }
                } else {
                    (None, false)
                };

                result.push(TagInfo {
                    name: name.to_string(),
                    sha: target,
                    message,
                    is_annotated,
                });
            }
        }
        Ok(result)
    }

    pub fn delete_tag(path: &str, name: &str) -> Result<String, String> {
        GitRepository::git_cli(path, &["tag", "-d", name])
    }

    fn remove_worktree_path(repo_root: &Path, file_path: &str) -> Result<(), String> {
        let relative = Self::sanitize_relative_path(file_path)?;
        let full = repo_root.join(relative);
        if full.is_dir() {
            std::fs::remove_dir_all(&full).map_err(|e| e.to_string())?;
        } else if full.exists() {
            std::fs::remove_file(&full).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn discard_file_with_statuses(
        repo: &Repository,
        repo_root: &Path,
        statuses: &git2::Statuses<'_>,
        file_path: &str,
    ) -> Result<(), String> {
        let is_conflicted = statuses
            .iter()
            .any(|s| s.path() == Some(file_path) && s.status().is_conflicted());
        if is_conflicted {
            return Self::resolve_conflict_file(&repo_root.to_string_lossy(), file_path, "ours");
        }

        let is_untracked = statuses
            .iter()
            .any(|s| s.path() == Some(file_path) && s.status().contains(git2::Status::WT_NEW));
        let has_index_entry = repo
            .index()
            .map_err(|e| e.message().to_string())?
            .get_path(Path::new(file_path), 0)
            .is_some();

        if is_untracked || !has_index_entry {
            Self::remove_worktree_path(repo_root, file_path)?;
        } else {
            repo.checkout_index(
                None,
                Some(
                    git2::build::CheckoutBuilder::default()
                        .path(file_path)
                        .force(),
                ),
            )
            .map_err(|e| e.message().to_string())?;
        }
        Ok(())
    }

    pub fn discard_file(path: &str, file_path: &str) -> Result<(), String> {
        let repo = GitRepository::open(path)?;
        let repo_root = Path::new(path);
        let statuses = repo.statuses(None).map_err(|e| e.message().to_string())?;
        Self::discard_file_with_statuses(&repo, repo_root, &statuses, file_path)
    }

    pub fn discard_files(path: &str, file_paths: &[String]) -> Result<(), String> {
        let repo = GitRepository::open(path)?;
        let repo_root = Path::new(path);
        let statuses = repo.statuses(None).map_err(|e| e.message().to_string())?;
        for file_path in file_paths {
            Self::discard_file_with_statuses(&repo, repo_root, &statuses, file_path)?;
        }
        Ok(())
    }

    pub fn resolve_conflict_file(
        path: &str,
        file_path: &str,
        strategy: &str,
    ) -> Result<(), String> {
        let repo = GitRepository::open(path)?;
        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        let visual_rebase = super::interactive_rebase::is_active(&repo);
        let strategy = match (strategy, visual_rebase) {
            ("keep-base", true) | ("keep-modified", false) => "ours",
            ("keep-modified", true) | ("keep-base", false) => "theirs",
            _ => strategy,
        };

        if visual_rebase {
            let file = Path::new(file_path);
            if !(1..=3).any(|stage| index.get_path(file, stage).is_some()) {
                return Err("The file no longer has a conflict. Refresh Working Changes.".into());
            }
            let take = match strategy {
                "ours" => index.get_path(file, 2).map(|_| "--ours"),
                "theirs" => index.get_path(file, 3).map(|_| "--theirs"),
                "delete" => None,
                _ => return Err("Invalid resolve strategy".into()),
            };
            drop(index);
            let env = [("GIT_LITERAL_PATHSPECS", std::ffi::OsStr::new("1"))];
            if let Some(side) = take {
                GitRepository::git_cli_with_env(path, &["checkout", side, "--", file_path], &env)?;
                GitRepository::git_cli_with_env(path, &["add", "--", file_path], &env)?;
            } else {
                GitRepository::git_cli_with_env(path, &["rm", "-f", "--", file_path], &env)?;
            }
            return Ok(());
        }

        let full_path = Path::new(path).join(file_path);

        match strategy {
            "ours" | "theirs" => {
                let content = std::fs::read_to_string(&full_path)
                    .map_err(|e| format!("Failed to read file: {}", e))?;

                let lines: Vec<&str> = content.lines().collect();
                let mut resolved_content = Vec::new();
                let mut i = 0;

                while i < lines.len() {
                    if lines[i].starts_with(CONFLICT_START) {
                        let mut our_lines = Vec::new();
                        let mut their_lines = Vec::new();

                        i += 1;
                        while i < lines.len() {
                            if lines[i].starts_with(CONFLICT_MID) {
                                i += 1;
                                break;
                            }
                            our_lines.push(lines[i]);
                            i += 1;
                        }

                        while i < lines.len() && !lines[i].starts_with(CONFLICT_END) {
                            their_lines.push(lines[i]);
                            i += 1;
                        }

                        if i < lines.len() && lines[i].starts_with(CONFLICT_END) {
                            i += 1;
                        }

                        if strategy == "ours" {
                            resolved_content.extend(our_lines);
                        } else {
                            resolved_content.extend(their_lines);
                        }
                    } else {
                        resolved_content.push(lines[i]);
                        i += 1;
                    }
                }

                let resolved = resolved_content.join("\n");
                std::fs::write(&full_path, resolved).map_err(|e| e.to_string())?;
                index
                    .add_path(Path::new(file_path))
                    .map_err(|e| e.message().to_string())?;
            }
            "delete" => {
                if full_path.exists() {
                    std::fs::remove_file(&full_path).map_err(|e| e.to_string())?;
                }
                index
                    .remove_path(Path::new(file_path))
                    .map_err(|e| e.message().to_string())?;
            }
            _ => return Err("Invalid resolve strategy".to_string()),
        }

        index.write().map_err(|e| e.message().to_string())?;
        Ok(())
    }

    pub fn resolve_all_conflicts(path: &str, strategy: &str) -> Result<(), String> {
        let conflicts = Self::status(path)?
            .into_iter()
            .filter(|f| f.conflicted)
            .map(|f| f.path)
            .collect::<Vec<_>>();
        for file_path in conflicts {
            Self::resolve_conflict_file(path, &file_path, strategy)?;
        }
        Ok(())
    }

    pub fn rename_branch(path: &str, old_name: &str, new_name: &str) -> Result<String, String> {
        RemoteService::rename_branch(path, old_name, new_name)
    }

    pub fn delete_remote_branch(
        path: &str,
        remote: &str,
        branch: &str,
        token: Option<&str>,
    ) -> Result<String, String> {
        RemoteService::delete_remote_branch(path, remote, branch, token)
    }

    pub fn set_upstream(path: &str, branch: &str, remote_branch: &str) -> Result<String, String> {
        RemoteService::set_upstream(path, branch, remote_branch)
    }

    pub fn edit_commit_message(path: &str, sha: &str, new_message: &str) -> Result<String, String> {
        let repo = GitRepository::open(path)?;
        let head = repo.head().map_err(|e| e.message().to_string())?;
        let head_commit = head.peel_to_commit().map_err(|e| e.message().to_string())?;
        if head_commit.id().to_string() == sha {
            drop(head_commit);
            drop(head);
            drop(repo);
            Self::amend_commit_internal(path, new_message, false, false, false, None)
        } else {
            Err("Can only edit the message of the HEAD commit.".to_string())
        }
    }

    fn append_signoff(message: &str, signature: &git2::Signature<'_>) -> Result<String, String> {
        let name = signature
            .name()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Git user.name is required to add Signed-off-by.".to_string())?;
        let email = signature
            .email()
            .filter(|value| !value.trim().is_empty())
            .ok_or_else(|| "Git user.email is required to add Signed-off-by.".to_string())?;
        let trailer = format!("Signed-off-by: {} <{}>", name.trim(), email.trim());
        let trimmed = message.trim_end();

        if trimmed
            .lines()
            .any(|line| line.trim().eq_ignore_ascii_case(&trailer))
        {
            return Ok(trimmed.to_string());
        }

        Ok(format!("{}\n\n{}", trimmed, trailer))
    }

    pub fn amend_commit(
        path: &str,
        message: &str,
        reset_author: bool,
        signoff: bool,
    ) -> Result<String, String> {
        Self::amend_commit_internal(path, message, reset_author, signoff, true, None)
    }

    pub fn amend_with_removal(path: &str, message: &str, reset_author: bool, signoff: bool, removal: super::amend_selection::Removal, secret_check: bool, secret_approval: Option<&str>) -> Result<String, String> {
        Self::amend_commit_internal(path, message, reset_author, signoff, true, Some((removal, secret_check, secret_approval)))
    }

    fn amend_commit_internal(
        path: &str,
        message: &str,
        reset_author: bool,
        signoff: bool,
        include_staged_snapshot: bool,
        removal: Option<(super::amend_selection::Removal, bool, Option<&str>)>,
    ) -> Result<String, String> {
        let clean_message = message.trim();
        if clean_message.is_empty() {
            return Err("Commit message cannot be empty.".to_string());
        }

        let repo = GitRepository::open(path)?;
        let head = repo.head().map_err(|e| e.message().to_string())?;
        let head_reference_name = head.name().map(str::to_string);
        if super::interactive_rebase::is_active(&repo) && !super::interactive_rebase::can_amend(&repo) {
            return Err("Use Continue rebase to apply the resolved commit.".into());
        }
        let head_is_branch = head.is_branch();
        let head_commit = head.peel_to_commit().map_err(|e| e.message().to_string())?;
        let mut index = repo.index().map_err(|e| e.message().to_string())?;
        if index.has_conflicts() {
            return Err("Cannot amend while unresolved conflicts exist.".to_string());
        }

        let selection = removal.map(|(removal, secret_check, approval)| {
            if repo.state() != git2::RepositoryState::Clean && !super::interactive_rebase::can_amend(&repo) {
                return Err("Finish the current Git operation before moving files out of a commit.".into());
            }
            super::amend_selection::Prepared::new(path, &repo, &head_commit, removal, secret_check, approval)
        }).transpose()?;
        let tree_oid = if let Some(prepared) = &selection {
            prepared.tree
        } else if include_staged_snapshot {
            index.write_tree().map_err(|e| e.message().to_string())?
        } else {
            head_commit.tree_id()
        };
        let tree = repo
            .find_tree(tree_oid)
            .map_err(|e| e.message().to_string())?;
        let configured_signature = repo.signature().map_err(|e| {
            format!(
                "Git identity is not configured. Set user.name and user.email before amending: {}",
                e.message()
            )
        })?;
        let author = if reset_author {
            configured_signature.clone()
        } else {
            head_commit.author()
        };
        let final_message = if signoff {
            Self::append_signoff(clean_message, &configured_signature)?
        } else {
            clean_message.to_string()
        };

        let parents = (0..head_commit.parent_count())
            .map(|index| {
                head_commit
                    .parent(index)
                    .map_err(|e| e.message().to_string())
            })
            .collect::<Result<Vec<_>, _>>()?;
        let parent_refs: Vec<&git2::Commit<'_>> = parents.iter().collect();

        if tree_oid == head_commit.tree_id()
            && final_message == head_commit.message().unwrap_or_default().trim_end()
            && !reset_author
        {
            return Err("Nothing changed in the staged snapshot or commit message.".to_string());
        }

        let oid = repo
            .commit(
                None,
                &author,
                &configured_signature,
                &final_message,
                &tree,
                &parent_refs,
            )
            .map_err(|e| e.message().to_string())?;

        if let Some(prepared) = selection {
            prepared.publish(&repo, oid, &configured_signature)?;
        } else if head_is_branch {
            let reference_name = head_reference_name
                .ok_or_else(|| "Current branch reference is not available.".to_string())?;
            repo.find_reference(&reference_name)
                .map_err(|e| e.message().to_string())?
                .set_target(oid, "commit: amend")
                .map_err(|e| e.message().to_string())?;
            repo.set_head(&reference_name)
                .map_err(|e| e.message().to_string())?;
        } else {
            repo.set_head_detached(oid)
                .map_err(|e| e.message().to_string())?;
        }

        Ok(oid.to_string())
    }

    pub fn create_annotated_tag(
        path: &str,
        name: &str,
        sha: &str,
        message: &str,
    ) -> Result<String, String> {
        GitRepository::git_cli(path, &["tag", "-a", name, sha, "-m", message])
    }

    pub fn reset_branch_to_remote(path: &str, branch: &str) -> Result<String, String> {
        RemoteService::reset_branch_to_remote(path, branch)
    }

    pub fn search_github_repos(
        token: &str,
        query: &str,
        include_public: bool,
        force_refresh: bool,
    ) -> Result<Vec<GithubRepo>, String> {
        IntegrationService::search_github_repos(token, query, include_public, force_refresh)
    }

    pub fn search_github_enterprise_repos(
        domain: &str,
        token: &str,
        query: &str,
        include_public: bool,
        force_refresh: bool,
    ) -> Result<Vec<GithubRepo>, String> {
        IntegrationService::search_github_enterprise_repos(domain, token, query, include_public, force_refresh)
    }

    pub fn verify_github_enterprise_token(domain: &str, token: &str) -> Result<String, String> {
        IntegrationService::verify_github_enterprise_token(domain, token)
    }

    pub fn search_gitlab_repos(
        domain: &str,
        token: &str,
        query: &str,
    ) -> Result<Vec<GitlabRepo>, String> {
        IntegrationService::search_gitlab_repos(domain, token, query)
    }

    pub fn search_bitbucket_repos(token: &str, query: &str) -> Result<Vec<BitbucketRepo>, String> {
        IntegrationService::search_bitbucket_repos(token, query)
    }

    pub fn search_bitbucket_dc_repos(
        domain: &str,
        token: &str,
        query: &str,
    ) -> Result<Vec<BitbucketRepo>, String> {
        IntegrationService::search_bitbucket_dc_repos(domain, token, query)
    }

    pub fn search_azure_repos(
        domain: &str,
        token: &str,
        query: &str,
    ) -> Result<Vec<AzureRepo>, String> {
        IntegrationService::search_azure_repos(domain, token, query)
    }

    pub fn generate_ssh_key(email: &str, key_name: &str) -> Result<(String, String), String> {
        IntegrationService::generate_ssh_key(email, key_name)
    }

    pub fn add_gitlab_ssh_key(
        domain: &str,
        token: &str,
        title: &str,
        key: &str,
    ) -> Result<(), String> {
        IntegrationService::add_gitlab_ssh_key(domain, token, title, key)
    }

    pub fn add_github_ssh_key(token: &str, title: &str, key: &str) -> Result<(), String> {
        IntegrationService::add_github_ssh_key(token, title, key)
    }

    pub fn list_github_ssh_keys(token: &str) -> Result<Vec<crate::models::GithubSshKey>, String> {
        IntegrationService::list_github_ssh_keys(token)
    }

    pub fn delete_github_ssh_key(token: &str, key_id: u64) -> Result<(), String> {
        IntegrationService::delete_github_ssh_key(token, key_id)
    }

    pub fn add_bitbucket_ssh_key(token: &str, title: &str, key: &str) -> Result<(), String> {
        IntegrationService::add_bitbucket_ssh_key(token, title, key)
    }

    pub fn list_bitbucket_ssh_keys(
        token: &str,
    ) -> Result<Vec<crate::models::BitbucketSshKey>, String> {
        IntegrationService::list_bitbucket_ssh_keys(token)
    }

    pub fn delete_bitbucket_ssh_key(token: &str, key_id: &str) -> Result<(), String> {
        IntegrationService::delete_bitbucket_ssh_key(token, key_id)
    }

    pub fn verify_github_token(token: &str) -> Result<String, String> {
        IntegrationService::verify_github_token(token)
    }

    pub fn load_ssh_public_key_from_file(file_path: &str) -> Result<String, String> {
        IntegrationService::load_ssh_public_key_from_file(file_path)
    }

    pub fn github_oauth_start() -> Result<crate::models::GithubDeviceAuth, String> {
        IntegrationService::github_oauth_start()
    }

    pub fn github_oauth_poll(device_code: &str) -> Result<Option<String>, String> {
        IntegrationService::github_oauth_poll(device_code)
    }

    pub fn verify_gitlab_token(domain: &str, token: &str) -> Result<String, String> {
        IntegrationService::verify_gitlab_token(domain, token)
    }

    pub fn verify_bitbucket_token(token: &str) -> Result<String, String> {
        IntegrationService::verify_bitbucket_token(token)
    }

    pub fn verify_bitbucket_dc_token(domain: &str, token: &str) -> Result<String, String> {
        IntegrationService::verify_bitbucket_dc_token(domain, token)
    }
    pub fn get_available_external_editors() -> Vec<String> {
        IntegrationService::available_external_editors()
    }

    pub fn get_available_external_tools() -> Vec<String> {
        IntegrationService::available_external_tools()
    }

    pub fn open_file_with_editor(path: &str, file_path: &str, editor: &str) -> Result<(), String> {
        IntegrationService::open_file_with_editor(path, file_path, editor)
    }

    pub fn find_file_location(path: &str, file_path: &str) -> Result<(), String> {
        let repo = GitRepository::open(path)?;
        let worktree = repo.workdir().ok_or("This repository has no working directory.")?;
        IntegrationService::reveal_worktree_file(worktree, Path::new(file_path))
    }

    pub fn open_path_with_tool(path: &str, tool: &str) -> Result<(), String> {
        IntegrationService::open_path_with_tool(path, tool)
    }

    pub fn get_working_diff(
        path: &str,
        file_path: &str,
        staged: bool,
    ) -> Result<crate::models::FileDiff, String> {
        DiffService::get_working_diff(path, file_path, staged)
    }

    pub fn get_commit_diff(
        path: &str,
        sha: &str,
        file_path: &str,
    ) -> Result<crate::models::FileDiff, String> {
        DiffService::get_commit_diff(path, sha, file_path)
    }

    pub fn get_file_content(
        path: &str,
        file_path: &str,
        sha: Option<&str>,
    ) -> Result<String, String> {
        DiffService::get_file_content(path, file_path, sha)
    }

    pub fn get_staged_file_content(path: &str, file_path: &str) -> Result<String, String> {
        DiffService::get_staged_file_content(path, file_path)
    }

    pub fn get_binary_diff_info(
        path: &str,
        file_path: &str,
        old_path: Option<&str>,
        sha: Option<&str>,
        staged: bool,
    ) -> Result<crate::models::BinaryDiffInfo, String> {
        DiffService::get_binary_diff_info(path, file_path, old_path, sha, staged)
    }

    pub fn get_file_bytes(
        path: &str,
        file_path: &str,
        old_path: Option<&str>,
        sha: Option<&str>,
        staged: bool,
        side: &str,
    ) -> Result<Vec<u8>, String> {
        DiffService::get_file_bytes(path, file_path, old_path, sha, staged, side)
    }

    pub fn get_file_blame(
        path: &str,
        file_path: &str,
        sha: Option<&str>,
    ) -> Result<Vec<crate::models::FileBlameLine>, String> {
        DiffService::get_file_blame(path, file_path, sha)
    }

    pub fn has_conflict_markers(path: &str, file_path: &str) -> Result<bool, String> {
        DiffService::has_conflict_markers(path, file_path)
    }

    pub fn save_file_content(path: &str, file_path: &str, content: &str) -> Result<(), String> {
        DiffService::save_file_content(path, file_path, content)
    }

    pub fn revert_hunk(
        path: &str,
        file_path: &str,
        hunk_index: usize,
        staged: bool,
    ) -> Result<(), String> {
        DiffService::revert_hunk(path, file_path, hunk_index, staged)
    }

    pub fn stage_hunk(path: &str, file_path: &str, hunk_index: usize) -> Result<(), String> {
        DiffService::stage_hunk(path, file_path, hunk_index)
    }

    pub fn unstage_hunk(path: &str, file_path: &str, hunk_index: usize) -> Result<(), String> {
        DiffService::unstage_hunk(path, file_path, hunk_index)
    }

    pub fn push_to_platform(
        path: &str,
        platform: &str,
        token: &str,
        repo_name: &str,
    ) -> Result<String, String> {
        RemoteService::push_to_platform(path, platform, token, repo_name)
    }

    pub fn check_origin(path: &str) -> Result<bool, String> {
        RemoteService::check_origin(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_clone_source_strips_trailing_slashes_from_remote_urls_only() {
        for (source, expected) in [
            ("https://github.com/owner/project/", "https://github.com/owner/project"),
            ("  https://github.com/owner/project.git//  ", "https://github.com/owner/project.git"),
            ("https://github.com/owner/project", "https://github.com/owner/project"),
            ("ssh://git@host/owner/project/", "ssh://git@host/owner/project"),
            ("git@github.com:owner/project.git/", "git@github.com:owner/project.git"),
            ("https://host/owner/project/?ref=x", "https://host/owner/project/?ref=x"),
            ("/home/dev/local.git/", "/home/dev/local.git/"),
            (r"C:\repos\project\", r"C:\repos\project\"),
            ("file:///home/dev/project/", "file:///home/dev/project/"),
        ] {
            assert_eq!(normalize_clone_source(source), expected, "{source}");
        }
    }

    #[test]
    fn clone_rejects_non_empty_destination_with_a_clear_message() {
        let base = unique_temp_repo_path("clone-existing");
        let target = base.join("project");
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("README.md"), "x").unwrap();
        let error = GitService::clone_repo_with_progress(
            "https://example.invalid/owner/project/",
            base.to_str().unwrap(),
            false,
            None,
            None,
            |_| {},
        )
        .unwrap_err();
        assert!(error.contains("already exists"), "{error}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn default_clone_folder_handles_url_and_path_syntax() {
        for (source, expected) in [
            ("https://github.com/owner/project/", Some("project")),
            ("https://git.example/owner/project.git///?x=42", Some("project")),
            ("https://dev.azure.com/org/team/_git/repo", Some("repo")),
            ("https://github.com/", None),
            ("ssh://git@git.example/owner/project.git/", Some("project")),
            ("git@git.example:project.git", Some("project")),
            ("git@git.example:/owner/project/", Some("project")),
            ("git@[::1]:project.git", Some("project")),
            ("/home/dev/local.git/", Some("local")),
            (r"C:\repos\project.git\", Some("project")),
            (r"\\host\repos\project\", Some("project")),
        ] {
            assert_eq!(default_clone_folder(source).as_deref(), expected, "{source}");
        }
    }

    fn unique_temp_repo_path(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        std::env::temp_dir().join(format!("gitswamp-{}-{}", label, stamp))
    }

    #[test]
    fn reset_captures_previous_head_only_for_an_enabled_preview() {
        let path = unique_temp_repo_path("reset-preview");
        let path_str = path.to_str().unwrap();
        let repo = Repository::init(&path).unwrap();
        repo.set_head("refs/heads/main").unwrap();
        GitService::initialize_empty_repo(path_str).unwrap();
        let first = repo.head().unwrap().target().unwrap().to_string();
        let second = GitService::create_commit_with_options(path_str, "Second", true).unwrap();
        assert_eq!(GitService::create_branch(path_str, "preview", Some(&first)).unwrap(), first);
        let enabled = GitService::reset_to_commit(path_str, &first, "soft", true).unwrap();
        assert_eq!(enabled.previous_sha.as_deref(), Some(second.as_str()));
        assert_eq!(repo.head().unwrap().target().unwrap().to_string(), first);
        let disabled = GitService::reset_to_commit(path_str, &second, "mixed", false).unwrap();
        assert_eq!(disabled.previous_sha, None);
        assert_eq!(repo.head().unwrap().target().unwrap().to_string(), second);
        drop(repo);
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn commit_files_preserves_all_paths_and_stats_for_large_commits() {
        let path = unique_temp_repo_path("large-commit-files");
        std::fs::create_dir_all(&path).unwrap();
        let path_str = path.to_string_lossy().to_string();
        let repo = Repository::init(&path).unwrap();
        repo.set_head("refs/heads/main").unwrap();
        GitService::initialize_empty_repo(&path_str).unwrap();
        let mut index = repo.index().unwrap();
        for number in 0..2048 {
            let name = format!("file-{:04}.txt", number);
            std::fs::write(path.join(&name), format!("content {}\n", number)).unwrap();
            index.add_path(Path::new(&name)).unwrap();
        }
        index.write().unwrap();
        drop(index);
        let sha = GitService::create_commit_with_options(&path_str, "Large commit", false).unwrap();
        let started = std::time::Instant::now();
        let files = GitService::commit_files(&path_str, &sha).unwrap();
        println!("2048-file commit metadata: {:?}", started.elapsed());
        assert_eq!(files.len(), 2048);
        assert!(files.iter().all(|file| file.status == "added" && file.additions == 1 && file.deletions == 0));
        let unique: HashSet<_> = files.iter().map(|file| &file.path).collect();
        assert_eq!(unique.len(), 2048);
        drop(repo);
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn repo_info_handles_unborn_head() {
        let path = unique_temp_repo_path("empty-repo-info");
        std::fs::create_dir_all(&path).expect("create temp repo dir");
        let path_str = path.to_string_lossy().to_string();

        Repository::init(&path).expect("init repo");

        let info = GitService::repo_info(&path_str).expect("repo_info should work on empty repo");
        assert!(info.head_sha.is_none());
        assert!(!info.current_branch.is_empty());
        assert_ne!(info.current_branch, "HEAD");

        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn initialize_empty_repo_creates_readme_and_initial_commit() {
        let path = unique_temp_repo_path("empty-repo-init");
        std::fs::create_dir_all(&path).expect("create temp repo dir");
        let path_str = path.to_string_lossy().to_string();

        Repository::init(&path).expect("init repo");

        GitService::initialize_empty_repo(&path_str).expect("initialize empty repo");

        let info = GitService::repo_info(&path_str).expect("repo_info after init");
        assert!(info.head_sha.is_some());
        assert!(!info.current_branch.is_empty());

        let readme = std::fs::read_to_string(path.join("README.md")).expect("readme exists");
        let repo_name = path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_default();
        assert_eq!(readme, format!("# {}\n", repo_name));

        let commits = GitService::commits(&path_str, 10).expect("list commits");
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].message, "Initial commit");

        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn normal_commit_creates_the_configured_unborn_branch() {
        use crate::services::secret_service::{validate_commit, SecretService};

        for branch in ["main", "master"] {
            let path = unique_temp_repo_path(&format!("first-commit-{branch}"));
            let repo = Repository::init_opts(&path, git2::RepositoryInitOptions::new().initial_head(branch)).unwrap();
            let mut config = repo.config().unwrap();
            config.set_str("user.name", "Test User").unwrap();
            config.set_str("user.email", "test@example.invalid").unwrap();
            let path_str = path.to_str().unwrap();
            assert_eq!(GitService::create_commit_with_options(path_str, "Empty", false).unwrap_err(),
                "No changes staged for commit.");
            std::fs::write(path.join("project.txt"), "first version\n").unwrap();
            GitService::stage_file(path_str, "project.txt").unwrap();
            let report = SecretService::review_staged(path_str, true).unwrap();
            validate_commit(path_str, true, Some(&report.snapshot)).unwrap();

            let oid = GitService::create_commit_with_options(path_str, "Initial commit", false).unwrap();
            let head = repo.head().unwrap();
            assert_eq!(head.shorthand(), Some(branch));
            let commit = head.peel_to_commit().unwrap();
            assert_eq!(commit.id().to_string(), oid);
            assert_eq!(commit.parent_count(), 0);
            assert!(commit.tree().unwrap().get_path(Path::new("project.txt")).is_ok());
            drop((commit, head, config));
            drop(repo);
            let _ = std::fs::remove_dir_all(path);
        }
    }

    #[test]
    fn create_commit_rejects_empty_commit_unless_allowed() {
        let path = unique_temp_repo_path("empty-commit-guard");
        std::fs::create_dir_all(&path).expect("create temp repo dir");
        let path_str = path.to_string_lossy().to_string();

        Repository::init(&path).expect("init repo");
        GitService::initialize_empty_repo(&path_str).expect("initialize empty repo");

        let before = GitService::repo_info(&path_str)
            .expect("repo info before")
            .head_sha;

        let blocked = GitService::create_commit_with_options(&path_str, "empty", false);
        assert_eq!(
            blocked.expect_err("empty commit should be rejected"),
            "No changes staged for commit."
        );

        let oid = GitService::create_commit_with_options(&path_str, "empty allowed", true)
            .expect("empty commit should succeed when explicitly allowed");
        assert_ne!(before, Some(oid));

        let commits = GitService::commits(&path_str, 10).expect("list commits");
        assert_eq!(commits[0].message, "empty allowed");

        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn commits_keep_local_and_remote_branches_when_their_names_match_a_tag() {
        let path = unique_temp_repo_path("commit-refs-tag-collision");
        std::fs::create_dir_all(&path).expect("create temp repo dir");
        let path_str = path.to_string_lossy().to_string();

        Repository::init(&path).expect("init repo");
        GitService::initialize_empty_repo(&path_str).expect("initialize empty repo");

        let repo = Repository::open(&path).expect("open repository");
        let commit = repo
            .head()
            .expect("head")
            .peel_to_commit()
            .expect("head commit");
        let commit_id = commit.id();
        repo.branch("release", &commit, false)
            .expect("create local branch");
        repo.reference(
            "refs/remotes/origin/release",
            commit_id,
            true,
            "create remote branch",
        )
        .expect("create remote branch");
        repo.tag_lightweight("release", commit.as_object(), false)
            .expect("create same-named tag");
        drop(commit);
        drop(repo);

        let refs = GitService::commits(&path_str, 10)
            .expect("list commits")
            .into_iter()
            .find(|item| item.sha == commit_id.to_string())
            .expect("commit with refs should be listed")
            .refs;

        assert!(refs.iter().any(|item| item == "release"));
        assert!(refs.iter().any(|item| item == "origin/release"));

        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn checkout_remote_branch_tracks_it_when_a_same_named_tag_exists() {
        let path = unique_temp_repo_path("remote-branch-tag-collision");
        std::fs::create_dir_all(&path).expect("create temp repo dir");
        let path_str = path.to_string_lossy().to_string();

        Repository::init(&path).expect("init repo");
        GitService::initialize_empty_repo(&path_str).expect("initialize empty repo");

        let repo = Repository::open(&path).expect("open repository");
        repo.remote("origin", "https://example.com/test.git")
            .expect("create origin remote");
        let commit = repo
            .head()
            .expect("head")
            .peel_to_commit()
            .expect("head commit");
        let commit_id = commit.id();
        drop(commit);
        repo.reference(
            "refs/remotes/origin/feature/release",
            commit_id,
            true,
            "test remote branch",
        )
        .expect("create remote branch");
        {
            let tag_commit = repo.find_commit(commit_id).expect("tag commit");
            repo.tag_lightweight("feature/release", tag_commit.as_object(), false)
                .expect("create same-named tag");
        }
        drop(repo);

        GitService::checkout_branch(&path_str, "refs/remotes/origin/feature/release")
            .expect("checkout remote branch");

        let repo = Repository::open(&path).expect("reopen repository");
        let head = repo.head().expect("branch head");
        assert!(head.is_branch());
        assert_eq!(head.name(), Some("refs/heads/feature/release"));
        let branch = repo
            .find_branch("feature/release", BranchType::Local)
            .expect("local tracking branch");
        assert_eq!(
            branch
                .upstream()
                .expect("upstream branch")
                .name()
                .expect("upstream name"),
            Some("origin/feature/release")
        );

        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn checkout_remote_branch_fast_forwards_existing_local_branch() {
        let path = unique_temp_repo_path("remote-branch-fast-forward");
        std::fs::create_dir_all(&path).expect("create temp repo dir");
        let path_str = path.to_string_lossy().to_string();

        Repository::init(&path).expect("init repo")
            .set_head("refs/heads/main").expect("select main");
        GitService::initialize_empty_repo(&path_str).expect("initialize empty repo");

        let repo = Repository::open(&path).expect("open repository");
        repo.remote("origin", "https://example.com/test.git")
            .expect("create origin remote");
        let signature = repo.signature().expect("repository signature");
        let first_commit = repo
            .head()
            .expect("head")
            .peel_to_commit()
            .expect("head commit");
        std::fs::write(path.join("remote.txt"), "remote\n").expect("write remote file");
        let mut index = repo.index().expect("index");
        index
            .add_path(std::path::Path::new("remote.txt"))
            .expect("stage remote file");
        let tree_id = index.write_tree().expect("write tree");
        let tree = repo.find_tree(tree_id).expect("find tree");
        let second_commit = repo
            .commit(
                None,
                &signature,
                &signature,
                "Remote commit",
                &tree,
                &[&first_commit],
            )
            .expect("create remote commit");
        drop(first_commit);
        std::fs::remove_file(path.join("remote.txt")).expect("remove remote-only worktree file");
        repo.reference(
            "refs/remotes/origin/main",
            second_commit,
            true,
            "test remote branch",
        )
        .expect("create remote branch");
        drop(tree);
        drop(repo);

        GitService::checkout_branch(&path_str, "refs/remotes/origin/main")
            .expect("checkout remote branch");

        assert_eq!(std::fs::read_to_string(path.join("remote.txt")).expect("remote file").replace("\r\n", "\n"), "remote\n");

        let repo = Repository::open(&path).expect("reopen repository");
        assert_eq!(
            repo.head()
                .expect("head")
                .peel_to_commit()
                .expect("head commit")
                .id(),
            second_commit
        );
        assert_eq!(
            repo.find_branch("main", BranchType::Local)
                .expect("local branch")
                .get()
                .target(),
            Some(second_commit)
        );

        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn rebase_conflict_is_continued_from_the_toolbar_instead_of_a_new_commit() {
        let path = unique_temp_repo_path("rebase-conflict-continue");
        std::fs::create_dir_all(&path).unwrap();
        let path_str = path.to_string_lossy().to_string();
        Repository::init(&path).unwrap().set_head("refs/heads/main").unwrap();
        GitService::initialize_empty_repo(&path_str).unwrap();
        let commit_file = |content: &str| {
            std::fs::write(path.join("notes.txt"), content).unwrap();
            GitService::stage_file(&path_str, "notes.txt").unwrap();
            GitService::create_commit_with_options(&path_str, content.trim(), false).unwrap()
        };
        commit_file("base\n");
        GitService::create_branch(&path_str, "feature", None).unwrap();
        GitService::checkout_branch(&path_str, "feature").unwrap();
        commit_file("incoming\n");
        GitService::checkout_branch(&path_str, "main").unwrap();
        commit_file("local\n");

        let conflict = GitService::rebase_branch_onto(&path_str, "feature", false, "main").unwrap_err();
        assert!(conflict.contains("conflicts"), "{}", conflict);
        {
            let repo = Repository::open(&path).unwrap();
            assert_ne!(repo.state(), git2::RepositoryState::Clean);
            assert!(repo.index().unwrap().has_conflicts());
        }

        GitService::resolve_conflict_file(&path_str, "notes.txt", "theirs").unwrap();
        let blocked = GitService::create_commit_with_options(&path_str, "Resolved conflict", false).unwrap_err();
        assert!(blocked.contains("Continue rebase"), "{}", blocked);

        GitService::rebase_continue(&path_str).unwrap();
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), git2::RepositoryState::Clean);
        assert!(!repo.index().unwrap().has_conflicts());
        let head = repo.head().unwrap();
        assert_eq!(head.shorthand(), Some("feature"));
        assert_eq!(head.peel_to_commit().unwrap().summary(), Some("incoming"));
        assert_eq!(std::fs::read_to_string(path.join("notes.txt")).unwrap().replace("\r\n", "\n"), "incoming");
        drop(head);
        drop(repo);
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn rebase_conflict_can_be_aborted_from_the_toolbar() {
        let path = unique_temp_repo_path("rebase-conflict-abort");
        std::fs::create_dir_all(&path).unwrap();
        let path_str = path.to_string_lossy().to_string();
        Repository::init(&path).unwrap().set_head("refs/heads/main").unwrap();
        GitService::initialize_empty_repo(&path_str).unwrap();
        let commit_file = |content: &str| {
            std::fs::write(path.join("notes.txt"), content).unwrap();
            GitService::stage_file(&path_str, "notes.txt").unwrap();
            GitService::create_commit_with_options(&path_str, content.trim(), false).unwrap()
        };
        commit_file("base\n");
        GitService::create_branch(&path_str, "feature", None).unwrap();
        GitService::checkout_branch(&path_str, "feature").unwrap();
        let feature_tip = commit_file("incoming\n");
        GitService::checkout_branch(&path_str, "main").unwrap();
        let main_tip = commit_file("local\n");

        let conflict = GitService::rebase_branch_onto(&path_str, "feature", false, "main").unwrap_err();
        assert!(conflict.contains("conflicts"), "{}", conflict);
        GitService::resolve_conflict_file(&path_str, "notes.txt", "theirs").unwrap();

        GitService::rebase_abort(&path_str).unwrap();
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), git2::RepositoryState::Clean);
        assert!(!repo.index().unwrap().has_conflicts());
        assert_eq!(repo.head().unwrap().shorthand(), Some("feature"));
        assert_eq!(repo.find_branch("feature", git2::BranchType::Local).unwrap().get().target().unwrap().to_string(), feature_tip);
        assert_eq!(repo.find_branch("main", git2::BranchType::Local).unwrap().get().target().unwrap().to_string(), main_tip);
        assert_eq!(std::fs::read_to_string(path.join("notes.txt")).unwrap().replace("\r\n", "\n"), "incoming\n");
        drop(repo);
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn rebase_skip_drops_the_conflicting_patch_and_continues_the_rebase() {
        let path = unique_temp_repo_path("rebase-conflict-skip");
        std::fs::create_dir_all(&path).unwrap();
        let path_str = path.to_string_lossy().to_string();
        Repository::init(&path).unwrap().set_head("refs/heads/main").unwrap();
        GitService::initialize_empty_repo(&path_str).unwrap();
        let commit_file = |file: &str, content: &str| {
            std::fs::write(path.join(file), content).unwrap();
            GitService::stage_file(&path_str, file).unwrap();
            GitService::create_commit_with_options(&path_str, content.trim(), false).unwrap()
        };
        commit_file("notes.txt", "base\n");
        GitService::create_branch(&path_str, "feature", None).unwrap();
        GitService::checkout_branch(&path_str, "feature").unwrap();
        commit_file("notes.txt", "incoming\n");
        commit_file("after.txt", "after\n");
        GitService::checkout_branch(&path_str, "main").unwrap();
        commit_file("notes.txt", "local\n");

        let conflict = GitService::rebase_branch_onto(&path_str, "feature", false, "main").unwrap_err();
        assert!(conflict.contains("conflicts"), "{}", conflict);

        GitService::rebase_skip(&path_str).unwrap();
        let repo = Repository::open(&path).unwrap();
        assert_eq!(repo.state(), git2::RepositoryState::Clean);
        assert!(!repo.index().unwrap().has_conflicts());
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        assert_eq!(head.summary(), Some("after"));
        assert_eq!(head.parent(0).unwrap().summary(), Some("local"));
        assert_eq!(std::fs::read_to_string(path.join("notes.txt")).unwrap().replace("\r\n", "\n"), "local\n");
        assert_eq!(std::fs::read_to_string(path.join("after.txt")).unwrap().replace("\r\n", "\n"), "after\n");
        assert_eq!(repo.head().unwrap().shorthand(), Some("feature"));
        drop(head);
        drop(repo);
        let _ = std::fs::remove_dir_all(path);
    }

    #[test]
    fn cherry_pick_conflicts_can_be_aborted_or_completed() {
        for mode in ["conflict", "resolved", "discarded", "commit"] {
            let path = unique_temp_repo_path(&format!("cherry-pick-{}", mode));
            std::fs::create_dir_all(&path).unwrap();
            let path_str = path.to_string_lossy().to_string();
            Repository::init(&path).unwrap().set_head("refs/heads/main").unwrap();
            GitService::initialize_empty_repo(&path_str).unwrap();
            let commit_file = |content: &str| {
                std::fs::write(path.join("notes.txt"), content).unwrap();
                GitService::stage_file(&path_str, "notes.txt").unwrap();
                GitService::create_commit_with_options(&path_str, content.trim(), false).unwrap()
            };
            commit_file("base\n");
            GitService::create_branch(&path_str, "feature", None).unwrap();
            GitService::checkout_branch(&path_str, "feature").unwrap();
            let incoming = commit_file("incoming\n");
            GitService::checkout_branch(&path_str, "main").unwrap();
            let before = commit_file("local\n");
            assert!(GitService::cherry_pick(&path_str, &incoming).unwrap_err().contains("conflicts"));
            if mode == "conflict" {
                let file = path.join("notes.txt");
                let original = std::fs::read(&file).unwrap();
                let preview = crate::services::conflict_preview::preview(&path_str, "notes.txt").unwrap().unwrap();
                assert!(crate::services::conflict_preview::preview(&path_str, "../outside.txt").unwrap().is_none());
                assert_eq!(preview.ours.as_deref(), Some("notes.txt"));
                assert_eq!(preview.theirs.as_deref(), Some("notes.txt"));
                assert_eq!(preview.ranges.len(), 1);
                assert_eq!(preview.ranges[0][0], 1);
                assert!(preview.ours_code.iter().any(|line| line.conflicted && line.text == "local"));
                assert!(preview.theirs_code.iter().any(|line| line.conflicted && line.text == "incoming"));
                assert_eq!(std::fs::read(&file).unwrap(), original);
                assert!(Repository::open(&path).unwrap().index().unwrap().has_conflicts());
            }
            std::fs::write(path.join("keep.txt"), "unrelated work\n").unwrap();
            if mode != "conflict" {
                GitService::resolve_conflict_file(&path_str, "notes.txt", "theirs").unwrap();
            }
            if mode == "discarded" {
                GitRepository::git_cli(&path_str, &["restore", "--staged", "--worktree", "--", "notes.txt"]).unwrap();
            }
            if mode == "commit" {
                GitService::create_commit_with_options(&path_str, "Resolved cherry-pick", false).unwrap();
            } else {
                GitService::abort_cherry_pick(&path_str).unwrap();
                assert_eq!(Repository::open(&path).unwrap().head().unwrap().target().unwrap().to_string(), before);
                assert_eq!(std::fs::read_to_string(path.join("notes.txt")).unwrap().replace("\r\n", "\n"), "local\n");
            }
            let repo = Repository::open(&path).unwrap();
            assert_eq!(repo.state(), git2::RepositoryState::Clean, "{}", mode);
            assert!(!repo.index().unwrap().has_conflicts());
            assert_eq!(std::fs::read_to_string(path.join("keep.txt")).unwrap(), "unrelated work\n");
            assert!(GitService::abort_cherry_pick(&path_str).unwrap_err().contains("No cherry-pick"));
            drop(repo);
            GitService::checkout_branch(&path_str, "feature").expect("checkout must no longer be blocked");
            let _ = std::fs::remove_dir_all(&path);
        }
    }

    #[test]
    fn remote_behind_local_merge_never_reports_a_successful_checkout() {
        let path = unique_temp_repo_path("pokusaj-remote-behind");
        let repo = if let Ok(source) = std::env::var("GITSWAMP_TEST_SOURCE") {
            Repository::clone(&source, &path).expect("clone pokusaj into isolated test repository")
        } else {
            std::fs::create_dir_all(&path).unwrap();
            let repo = Repository::init(&path).unwrap();
            GitService::initialize_empty_repo(&path.to_string_lossy()).unwrap();
            repo
        };
        let path_str = path.to_string_lossy().to_string();
        let base = repo.head().unwrap().peel_to_commit().unwrap();
        repo.branch("local-only-test", &base, false).unwrap();
        GitService::checkout_branch(&path_str, "local-only-test").unwrap();
        repo.reference("refs/remotes/origin/local-only-test", base.id(), true, "test remote behind").unwrap();
        std::fs::write(path.join("checkout-scenario.txt"), "committed\n").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("checkout-scenario.txt")).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let signature = git2::Signature::now("GitSwamp test", "test@example.com").unwrap();
        let side = repo.commit(None, &signature, &signature, "test side branch", &tree, &[&base]).unwrap();
        let side_commit = repo.find_commit(side).unwrap();
        let merged = repo.commit(Some("HEAD"), &signature, &signature, "test local merge", &tree, &[&base, &side_commit]).unwrap();
        std::fs::write(path.join("checkout-scenario.txt"), "staged work\n").unwrap();
        GitService::stage_file(&path_str, "checkout-scenario.txt").unwrap();
        std::fs::write(path.join("checkout-scenario.txt"), "unstaged work\n").unwrap();
        let before_index = std::fs::read(repo.path().join("index")).unwrap();
        let error = GitService::checkout_branch(&path_str, "refs/remotes/origin/local-only-test").unwrap_err();
        assert!(error.contains("contains commits not on"), "{}", error);
        assert_eq!(repo.head().unwrap().target(), Some(merged));
        assert_eq!(std::fs::read_to_string(path.join("checkout-scenario.txt")).unwrap(), "unstaged work\n");
        assert_eq!(std::fs::read(repo.path().join("index")).unwrap(), before_index);
        drop(side_commit); drop(tree); drop(index); drop(base); drop(repo);
        let _ = std::fs::remove_dir_all(&path);
    }

    #[test]
    fn remote_fast_forward_preserves_all_local_changes() {
        for kind in ["unstaged", "staged", "untracked"] {
            let path = unique_temp_repo_path(&format!("remote-preserves-{}", kind));
            std::fs::create_dir_all(&path).unwrap();
            let path_str = path.to_string_lossy().to_string();
            let repo = Repository::init(&path).unwrap();
            repo.set_head("refs/heads/main").unwrap();
            GitService::initialize_empty_repo(&path_str).unwrap();
            let signature = repo.signature().unwrap();
            let initial = repo.head().unwrap().peel_to_commit().unwrap();
            std::fs::write(path.join("local.txt"), "base\n").unwrap();
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("local.txt")).unwrap();
            index.write().unwrap();
            let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let base = repo.commit(Some("HEAD"), &signature, &signature, "base", &tree, &[&initial]).unwrap();
            let parent = repo.find_commit(base).unwrap();
            std::fs::write(path.join("local.txt"), "incoming\n").unwrap();
            index.add_path(Path::new("local.txt")).unwrap();
            let remote_tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
            let remote = repo.commit(None, &signature, &signature, "remote", &remote_tree, &[&parent]).unwrap();
            repo.reference("refs/remotes/origin/main", remote, true, "test").unwrap();
            std::fs::write(path.join("local.txt"), "base\n").unwrap();
            let dirty_path = if kind == "untracked" { "new.txt" } else { "local.txt" };
            std::fs::write(path.join(dirty_path), "my local work\n").unwrap();
            if kind == "staged" {
                index.add_path(Path::new(dirty_path)).unwrap();
                index.write().unwrap();
            }
            let index_before = std::fs::read(repo.path().join("index")).unwrap();
            let error = GitService::checkout_branch(&path_str, "refs/remotes/origin/main").unwrap_err();
            assert!(error.contains("Commit or stash"), "{}", error);
            assert_eq!(std::fs::read_to_string(path.join(dirty_path)).unwrap(), "my local work\n");
            assert_eq!(repo.head().unwrap().target(), Some(base));
            assert_eq!(std::fs::read(repo.path().join("index")).unwrap(), index_before);
            drop(remote_tree);
            drop(parent);
            drop(tree);
            drop(initial);
            drop(index);
            drop(repo);
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}
