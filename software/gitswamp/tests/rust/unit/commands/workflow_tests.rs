use super::{
    branches, commit_files, commits, conflicts, diff, ghost, operations, patches, repository,
    stash, status, worktrees,
};
use crate::repositories::git_repository::GitRepository;
use crate::services::{
    amend_selection::Removal, patches::ExportScope, worktree_service::WorkspaceAction,
};
use std::fs;
use tauri::async_runtime::block_on;

mod advanced_workflow_tests;

struct Repo(tempfile::TempDir);

impl Repo {
    fn unborn() -> Self {
        let repo = Self(tempfile::tempdir().unwrap());
        repo.git(&["init", "--initial-branch=main"]);
        for (key, value) in [
            ("user.name", "Workflow Test"),
            ("user.email", "workflow@example.invalid"),
            ("core.autocrlf", "false"),
            ("commit.gpgsign", "false"),
            ("merge.conflictstyle", "merge"),
        ] {
            repo.git(&["config", key, value]);
        }
        repo
    }

    fn seeded() -> Self {
        let repo = Self::unborn();
        repo.put("note.txt", "base\nkeep\n");
        repo.put("other.txt", "other\n");
        repo.commit("Initial snapshot");
        repo
    }

    fn path(&self) -> String {
        self.0.path().to_str().unwrap().into()
    }

    fn put(&self, name: &str, contents: &str) {
        let path = self.0.path().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
    }

    fn get(&self, name: &str) -> String {
        fs::read_to_string(self.0.path().join(name)).unwrap()
    }

    fn git(&self, args: &[&str]) -> String {
        GitRepository::git_cli(&self.path(), args).unwrap()
    }

    fn commit(&self, message: &str) -> String {
        self.git(&["add", "--all"]);
        self.git(&["commit", "-m", message]);
        self.head()
    }

    fn head(&self) -> String {
        self.git(&["rev-parse", "HEAD"])
    }

    fn start_conflict(&self) -> String {
        self.git(&["switch", "-c", "topic"]);
        self.put("note.txt", "topic\nkeep\n");
        let topic = self.commit("Topic change");
        self.git(&["switch", "main"]);
        self.put("note.txt", "main\nkeep\n");
        self.commit("Main change");
        assert!(GitRepository::git_cli(&self.path(), &["merge", "--no-edit", "topic"]).is_err());
        topic
    }
}

#[test]
fn stages_unstages_and_commits_in_an_unborn_repository() {
    let repo = Repo::unborn();
    repo.put("first file.txt", "first\n");
    repo.put("second.txt", "second\n");
    block_on(status::stage_files(
        repo.path(),
        vec!["first file.txt".into(), "second.txt".into()],
    ))
    .unwrap();
    block_on(status::unstage_file(repo.path(), "second.txt".into())).unwrap();
    let files = block_on(status::get_status(repo.path())).unwrap();
    assert!(files.iter().any(|f| f.path == "first file.txt" && f.staged));
    assert!(files.iter().any(|f| f.path == "second.txt" && !f.staged));
    assert!(block_on(status::create_commit(
        repo.path(),
        "Initial".into(),
        None,
        None,
        None
    ))
    .is_ok());
    assert_eq!(
        repo.git(&["ls-tree", "--name-only", "HEAD"]),
        "first file.txt"
    );
    assert_eq!(repo.get("second.txt"), "second\n");
}

#[test]
fn can_unstage_multiple_paths_after_the_first_commit_without_touching_worktree() {
    let repo = Repo::seeded();
    repo.put("note.txt", "edited\n");
    repo.put("new.txt", "draft\n");
    let paths = vec!["note.txt".into(), "new.txt".into()];
    block_on(status::stage_files(repo.path(), paths.clone())).unwrap();
    block_on(status::unstage_files(repo.path(), paths)).unwrap();
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "");
    assert_eq!(repo.get("note.txt"), "edited\n");
    assert_eq!(repo.get("new.txt"), "draft\n");
}

#[test]
fn stale_branch_selection_cannot_stage_or_save_across_branches() {
    let repo = Repo::seeded();
    repo.git(&["switch", "-c", "topic"]);
    repo.put("note.txt", "unstaged\n");
    let requested = Some("main".into());
    assert!(block_on(status::stage_file(
        repo.path(),
        "note.txt".into(),
        requested.clone()
    ))
    .is_err());
    assert!(block_on(diff::save_file_content(
        repo.path(),
        "note.txt".into(),
        "wrong branch\n".into(),
        requested
    ))
    .is_err());
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "");
    assert_eq!(repo.get("note.txt"), "unstaged\n");
    block_on(diff::save_file_content(
        repo.path(),
        "note.txt".into(),
        "correct branch\n".into(),
        Some("topic".into()),
    ))
    .unwrap();
    assert_eq!(repo.get("note.txt"), "correct branch\n");
}

#[test]
fn status_and_diffs_keep_worktree_index_and_history_separate() {
    let repo = Repo::seeded();
    let before = repo.head();
    repo.put("note.txt", "staged\nkeep\n");
    block_on(status::stage_file(
        repo.path(),
        "note.txt".into(),
        Some("main".into()),
    ))
    .unwrap();
    repo.put("note.txt", "unstaged\nkeep\n");
    let staged = block_on(diff::get_working_diff(repo.path(), "note.txt".into(), true)).unwrap();
    let working = block_on(diff::get_working_diff(
        repo.path(),
        "note.txt".into(),
        false,
    ))
    .unwrap();
    assert!(staged.hunks[0]
        .lines
        .iter()
        .any(|line| line.line_type == "addition" && line.content == "staged\n"));
    assert!(working.hunks[0]
        .lines
        .iter()
        .any(|line| line.line_type == "addition" && line.content == "unstaged\n"));
    assert_eq!(
        block_on(diff::get_staged_file_content(
            repo.path(),
            "note.txt".into()
        ))
        .unwrap(),
        "staged\nkeep\n"
    );
    assert_eq!(
        block_on(diff::get_file_content(
            repo.path(),
            "note.txt".into(),
            Some(before)
        ))
        .unwrap(),
        "base\nkeep\n"
    );
    let files = block_on(status::get_status(repo.path())).unwrap();
    let note: Vec<_> = files
        .iter()
        .filter(|file| file.path == "note.txt")
        .collect();
    assert_eq!(note.len(), 2);
    assert_eq!(note.iter().filter(|file| file.staged).count(), 1);
}

#[test]
fn discarding_a_batch_restores_from_index_without_clearing_staged_edits() {
    let repo = Repo::seeded();
    repo.put("note.txt", "staged\n");
    repo.git(&["add", "note.txt"]);
    repo.put("note.txt", "unstaged\n");
    repo.put("draft.txt", "draft\n");
    repo.put("other.txt", "keep\n");
    block_on(status::discard_files(
        repo.path(),
        vec!["note.txt".into(), "draft.txt".into()],
    ))
    .unwrap();
    assert_eq!(repo.get("note.txt"), "staged\n");
    assert_eq!(repo.get("other.txt"), "keep\n");
    assert!(!repo.0.path().join("draft.txt").exists());
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "note.txt");
}

#[test]
fn discard_recovers_a_deleted_file_from_the_index() {
    let repo = Repo::seeded();
    fs::remove_file(repo.0.path().join("note.txt")).unwrap();
    block_on(status::discard_file(repo.path(), "note.txt".into())).unwrap();
    assert_eq!(repo.get("note.txt"), "base\nkeep\n");
    assert!(block_on(status::get_status(repo.path()))
        .unwrap()
        .is_empty());
}

#[test]
fn hunk_operations_keep_disk_and_index_independent_until_discard() {
    let repo = Repo::seeded();
    repo.put("note.txt", "edited\nkeep\n");
    block_on(diff::stage_hunk(repo.path(), "note.txt".into(), 0, None)).unwrap();
    assert_eq!(repo.git(&["show", ":note.txt"]), "edited\nkeep");
    block_on(diff::unstage_hunk(repo.path(), "note.txt".into(), 0, None)).unwrap();
    assert_eq!(repo.get("note.txt"), "edited\nkeep\n");
    assert!(block_on(diff::revert_hunk(
        repo.path(),
        "note.txt".into(),
        5,
        false,
        None
    ))
    .is_err());
    assert_eq!(repo.get("note.txt"), "edited\nkeep\n");
    block_on(diff::revert_hunk(
        repo.path(),
        "note.txt".into(),
        0,
        false,
        None,
    ))
    .unwrap();
    assert_eq!(repo.get("note.txt"), "base\nkeep\n");
    assert_eq!(repo.git(&["status", "--porcelain"]), "");
}

#[test]
fn line_staging_rejects_an_outdated_diff_then_accepts_a_fresh_selection() {
    let repo = Repo::seeded();
    let path = "note.txt";
    repo.put(path, "base\nkeep\nold draft\n");
    let prior = block_on(diff::get_working_diff(repo.path(), path.into(), false)).unwrap();
    let (index, old) = prior.hunks[0]
        .lines
        .iter()
        .enumerate()
        .find(|(_, line)| line.line_type == "addition")
        .unwrap();
    repo.put(path, "base\nkeep\nnew draft\n");
    assert!(block_on(diff::apply_diff_line(
        repo.path(),
        path.into(),
        false,
        0,
        index,
        old.clone(),
        None
    ))
    .is_err());
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "");
    let current = block_on(diff::get_working_diff(repo.path(), path.into(), false)).unwrap();
    block_on(diff::apply_diff_line(
        repo.path(),
        path.into(),
        false,
        0,
        index,
        current.hunks[0].lines[index].clone(),
        None,
    ))
    .unwrap();
    assert_eq!(repo.git(&["show", ":note.txt"]), "base\nkeep\nnew draft");
}

#[test]
fn staged_summary_counts_index_changes_and_excludes_unstaged_files() {
    let repo = Repo::seeded();
    repo.put("src/tests/note.spec.TS", "first\nsecond\n");
    repo.put("src/migrations/01.sql", "SELECT 1;\n");
    repo.git(&["add", "src"]);
    repo.put("other.txt", "unstaged\n");
    let summary = block_on(diff::get_staged_diff_summary(repo.path())).unwrap();
    assert_eq!(summary.files_changed, 2);
    assert_eq!(summary.total_lines_added, 3);
    assert_eq!(summary.total_lines_removed, 0);
    assert_eq!(summary.file_types, [".sql", ".ts"]);
    assert!(summary.has_test_changes);
    assert!(summary.has_migration_changes);
}

#[test]
fn merge_preview_and_bulk_resolution_handle_a_real_conflict() {
    let repo = Repo::seeded();
    let other = repo.start_conflict();
    assert!(block_on(diff::has_conflict_markers(repo.path(), "note.txt".into())).unwrap());
    assert!(block_on(conflicts::get_conflict_preview(
        repo.path(),
        "note.txt".into()
    ))
    .unwrap()
    .is_some());
    assert!(block_on(status::resolve_conflict_file(
        repo.path(),
        "note.txt".into(),
        "invalid".into()
    ))
    .is_err());
    assert!(!repo.git(&["ls-files", "-u"]).is_empty());
    block_on(status::resolve_all_conflicts(repo.path(), "theirs".into())).unwrap();
    assert!(repo.git(&["ls-files", "-u"]).is_empty());
    assert!(repo.get("note.txt").starts_with("topic\n"));
    assert!(!block_on(diff::has_conflict_markers(repo.path(), "note.txt".into())).unwrap());
    block_on(status::create_commit(
        repo.path(),
        "Finish integration".into(),
        None,
        None,
        None,
    ))
    .unwrap();
    assert_eq!(repo.git(&["rev-parse", "HEAD^2"]), other);
}

#[test]
fn aborting_a_merge_restores_the_original_tip_and_keeps_unrelated_files() {
    let repo = Repo::seeded();
    repo.start_conflict();
    let original = repo.head();
    repo.put("unrelated.txt", "keep\n");
    block_on(status::abort_merge(repo.path(), Some(false))).unwrap();
    assert_eq!(repo.head(), original);
    assert_eq!(repo.get("note.txt"), "main\nkeep\n");
    assert_eq!(repo.get("unrelated.txt"), "keep\n");
    assert!(repo.git(&["ls-files", "-u"]).is_empty());
}

#[test]
fn stash_ipc_defaults_include_untracked_files_and_preserve_identity_during_selection() {
    let repo = Repo::seeded();
    repo.put("draft.txt", "draft\n");
    repo.put("note.txt", "edited\n");
    block_on(stash::stash_push(repo.path(), Some("Draft".into()), None)).unwrap();
    assert!(!repo.0.path().join("draft.txt").exists());
    let entries = block_on(stash::stash_list(repo.path())).unwrap();
    let sha = entries[0].stash_sha.clone();
    let files = block_on(stash::stash_files(repo.path(), 0, Some(sha.clone()))).unwrap();
    assert_eq!(files.len(), 2);
    block_on(stash::restore_selected_stash(
        repo.path(),
        0,
        sha.clone(),
        vec!["draft.txt".into()],
        false,
    ))
    .unwrap();
    assert_eq!(repo.get("draft.txt"), "draft\n");
    assert_eq!(repo.get("note.txt"), "base\nkeep\n");
    assert_eq!(
        block_on(stash::stash_list(repo.path())).unwrap()[0].stash_sha,
        sha
    );
    fs::remove_file(repo.0.path().join("draft.txt")).unwrap();
    block_on(stash::stash_apply(repo.path(), 0)).unwrap();
    assert_eq!(repo.get("note.txt"), "edited\n");
    block_on(stash::stash_drop(repo.path(), 0)).unwrap();
    assert!(block_on(stash::stash_list(repo.path())).unwrap().is_empty());
    assert!(block_on(stash::stash_pop(repo.path(), 0)).is_err());
}

#[test]
fn log_and_snapshot_commands_read_historical_state_without_checkout() {
    let repo = Repo::seeded();
    let initial = repo.head();
    repo.put("note.txt", "new\nkeep\n");
    repo.put("docs/guide.md", "guide\n");
    let tip = repo.commit("Update snapshot\n\nCo-authored-by: Teammate <team@example.invalid>");
    let files = block_on(commits::get_commit_tree_paths(repo.path(), initial.clone())).unwrap();
    assert!(!files.iter().any(|path| path == "docs/guide.md"));
    let latest = block_on(commits::get_commits(repo.path(), Some(1), Some(true))).unwrap();
    assert_eq!(latest.len(), 1);
    assert_eq!(latest[0].sha, tip);
    let coauthors = block_on(commits::get_commit_coauthors(repo.path(), tip.clone())).unwrap();
    assert_eq!(coauthors.len(), 1);
    let patch = block_on(diff::get_commit_diff(
        repo.path(),
        tip.clone(),
        "note.txt".into(),
    ))
    .unwrap();
    assert_eq!(patch.path, "note.txt");
    assert!(!patch.hunks.is_empty());
    let blame = block_on(diff::get_file_blame(
        repo.path(),
        "note.txt".into(),
        Some(initial.clone()),
    ))
    .unwrap();
    assert_eq!(
        (blame[0].code.as_str(), blame[0].commit_sha.as_str()),
        ("base", initial.as_str())
    );
    assert_eq!(repo.head(), tip);
    assert_eq!(repo.get("note.txt"), "new\nkeep\n");
}

#[test]
fn branch_and_tag_with_the_same_name_do_not_share_a_lifecycle() {
    let repo = Repo::seeded();
    let tip = repo.head();
    branches::create_branch(repo.path(), "release".into(), Some(tip.clone())).unwrap();
    operations::create_tag_at(repo.path(), "release".into(), tip.clone()).unwrap();
    assert!(branches::delete_branch(repo.path(), "main".into()).is_err());
    assert!(branches::get_branches(repo.path())
        .unwrap()
        .iter()
        .any(|branch| branch.name == "release"));
    operations::rename_branch(repo.path(), "release".into(), "next".into()).unwrap();
    assert_eq!(repo.git(&["rev-parse", "refs/tags/release"]), tip);
    operations::delete_tag(repo.path(), "release".into()).unwrap();
    assert_eq!(repo.git(&["rev-parse", "refs/heads/next"]), tip);
    branches::delete_branch(repo.path(), "next".into()).unwrap();
    assert_eq!(repo.head(), tip);
}

#[test]
fn empty_directory_query_and_gitkeep_honor_limits_and_staging() {
    let repo = Repo::seeded();
    fs::create_dir_all(repo.0.path().join("src/empty")).unwrap();
    fs::create_dir_all(repo.0.path().join("node_modules/cache")).unwrap();
    assert!(
        block_on(status::get_empty_directories(repo.path(), Some(0)))
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        block_on(status::get_empty_directories(repo.path(), None)).unwrap(),
        ["src/empty"]
    );
    let name = block_on(status::add_gitkeep(repo.path(), "src/empty".into(), None)).unwrap();
    assert_eq!(name, "src/empty/.gitkeep");
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), name);
    assert!(block_on(status::get_empty_directories(repo.path(), None))
        .unwrap()
        .is_empty());
    assert!(block_on(status::add_gitkeep(repo.path(), "note.txt".into(), None)).is_err());
}

#[test]
fn primary_worktree_rejects_a_branch_mismatch_and_cannot_be_removed() {
    let repo = Repo::seeded();
    assert!(block_on(worktrees::open_branch_workspace(repo.path(), "main".into())).is_err());
    let workspace = block_on(worktrees::open_branch_workspace(
        repo.path(),
        "refs/heads/main".into(),
    ))
    .unwrap();
    assert_eq!(serde_json::to_value(workspace).unwrap()["isPrimary"], true);
    assert!(block_on(worktrees::get_branch_workspace_status(
        repo.path(),
        "topic".into()
    ))
    .is_err());
    let history = block_on(worktrees::get_branch_workspace_history(
        repo.path(),
        repo.head(),
        0,
    ))
    .unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].sha, repo.head());
    assert!(block_on(worktrees::remove_branch_workspace(
        repo.path(),
        repo.path(),
        "main".into()
    ))
    .is_err());
    assert!(repo.0.path().exists());
}

#[test]
fn analytics_treats_zero_limits_and_histories_without_merges_as_empty() {
    let repo = Repo::seeded();
    assert!(
        block_on(conflicts::get_conflict_hotspots(repo.path(), None, None))
            .unwrap()
            .is_empty()
    );
    assert!(
        block_on(conflicts::get_conflict_pairs(repo.path(), None, None))
            .unwrap()
            .is_empty()
    );
    assert!(
        block_on(conflicts::get_repository_tree_paths(repo.path(), Some(0)))
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        block_on(conflicts::get_repository_tree_paths(repo.path(), Some(1)))
            .unwrap()
            .len(),
        1
    );
    assert!(
        block_on(commits::get_author_deletion_stats(repo.path(), Some(0)))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn hotspot_and_pair_counts_use_merge_commits_not_ordinary_commit_messages() {
    let repo = Repo::seeded();
    repo.git(&["switch", "-c", "topic"]);
    repo.put("note.txt", "new note\n");
    repo.put("other.txt", "new other\n");
    repo.commit("Mention conflict in a regular commit");
    repo.git(&["switch", "main"]);
    repo.git(&[
        "merge",
        "--no-ff",
        "-m",
        "Resolve conflict in topic",
        "topic",
    ]);

    let hotspots = block_on(conflicts::get_conflict_hotspots(repo.path(), Some(1), None)).unwrap();
    assert_eq!(hotspots.len(), 2);
    assert!(hotspots.iter().all(|item| (
        item.score,
        item.merge_touches,
        item.conflict_mentions,
        item.collision_index
    ) == (3, 1, 1, 1)));
    let pairs = block_on(conflicts::get_conflict_pairs(repo.path(), Some(1), None)).unwrap();
    assert_eq!(pairs.len(), 1);
    assert_eq!(
        (pairs[0].left_path.as_str(), pairs[0].right_path.as_str()),
        ("note.txt", "other.txt")
    );
    assert_eq!(
        (
            pairs[0].co_touches,
            pairs[0].conflict_touches,
            pairs[0].score
        ),
        (1, 1, 3)
    );
}

#[test]
fn remote_merge_preflight_counts_shared_edits_without_mutating_head_or_index() {
    let repo = Repo::seeded();
    repo.git(&["switch", "-c", "topic"]);
    repo.put("note.txt", "topic\n");
    repo.put("topic.txt", "topic only\n");
    let topic = repo.commit("Topic edits");
    repo.git(&["update-ref", "refs/remotes/origin/topic", &topic]);
    repo.git(&["switch", "main"]);
    repo.put("note.txt", "main\n");
    let head = repo.commit("Main edits");
    repo.put("other.txt", "local draft\n");
    let status = repo.git(&["status", "--porcelain"]);

    let risk = block_on(conflicts::get_merge_preflight_risk(
        repo.path(),
        "topic".into(),
        Some(true),
        "main".into(),
        Some(0),
        None,
    ))
    .unwrap();
    assert_eq!(risk.source_ref, "origin/topic");
    assert_eq!(risk.shared_change_count, 1);
    assert_eq!(risk.suspect_count, 0);
    assert_eq!(risk.risk_score, 38);
    assert_eq!(repo.head(), head);
    assert_eq!(repo.git(&["status", "--porcelain"]), status);
    assert!(block_on(conflicts::get_merge_preflight_risk(
        repo.path(),
        "missing".into(),
        Some(true),
        "main".into(),
        None,
        None
    ))
    .is_err());
}

#[test]
fn author_deletion_stats_count_deletions_not_file_count_or_additions() {
    let repo = Repo::seeded();
    repo.put("note.txt", "keep\n");
    repo.commit("Remove one line");
    repo.git(&["config", "user.name", "Second Author"]);
    fs::remove_file(repo.0.path().join("note.txt")).unwrap();
    fs::remove_file(repo.0.path().join("other.txt")).unwrap();
    repo.put("big addition.txt", "a\nb\nc\nd\n");
    let tip = repo.commit("Remove two lines and add a file");
    let rows = block_on(commits::get_author_deletion_stats(repo.path(), Some(2))).unwrap();
    assert_eq!(
        rows,
        [
            ("Second Author".into(), 2, 1),
            ("Workflow Test".into(), 1, 1)
        ]
    );
    let files = block_on(commit_files::get_commit_files(repo.path(), tip)).unwrap();
    assert_eq!(files.iter().filter(|f| f.status == "deleted").count(), 2);
}

#[test]
fn soft_reset_preserves_the_current_index_and_worktree() {
    let repo = Repo::seeded();
    let initial = repo.head();
    repo.put("note.txt", "committed\n");
    let latest = repo.commit("Edit note");
    repo.put("other.txt", "unstaged\n");
    let result =
        operations::reset_to_commit(repo.path(), initial.clone(), "soft".into(), Some(true))
            .unwrap();
    assert_eq!(result.previous_sha.as_deref(), Some(latest.as_str()));
    assert_eq!(repo.head(), initial);
    assert_eq!(repo.git(&["show", ":note.txt"]), "committed");
    assert_eq!(repo.get("other.txt"), "unstaged\n");
}

#[test]
fn mixed_reset_resets_the_index_but_keeps_working_files() {
    let repo = Repo::seeded();
    let base = repo.head();
    repo.put("note.txt", "committed\n");
    repo.commit("Edit note");
    repo.put("note.txt", "staged\n");
    repo.git(&["add", "note.txt"]);
    repo.put("note.txt", "unstaged\n");
    let result =
        operations::reset_to_commit(repo.path(), base.clone(), "mixed".into(), None).unwrap();
    assert_eq!(result.previous_sha, None);
    assert_eq!(repo.head(), base);
    assert_eq!(repo.git(&["show", ":note.txt"]), "base\nkeep");
    assert_eq!(repo.get("note.txt"), "unstaged\n");
}

#[test]
fn cherry_pick_and_revert_return_their_new_commits_and_leave_no_pending_state() {
    let repo = Repo::seeded();
    repo.git(&["switch", "-c", "topic"]);
    repo.put("feature.txt", "feature\n");
    let change = repo.commit("Add feature");
    repo.git(&["switch", "main"]);
    let base = repo.head();
    let result = operations::cherry_pick(repo.path(), change).unwrap();
    assert_eq!(result.sha, repo.head());
    assert_eq!(repo.get("feature.txt"), "feature\n");
    let reverted = operations::revert_commit(repo.path(), result.sha.clone()).unwrap();
    assert_eq!(reverted.sha, repo.head());
    assert_eq!(repo.git(&["rev-parse", "HEAD^1"]), result.sha);
    assert_eq!(repo.git(&["rev-parse", "HEAD~2"]), base);
    assert!(!repo.0.path().join("feature.txt").exists());
    assert!(block_on(repository::get_repo_info(repo.path()))
        .unwrap()
        .operation
        .is_none());
    assert!(block_on(status::abort_cherry_pick(repo.path())).is_err());
}

#[test]
fn ghost_branch_materialization_keeps_new_history_without_moving_base() {
    let repo = Repo::seeded();
    let base = repo.head();
    let session = ghost::start_ghost_branch(repo.path()).unwrap();
    assert!(session.active);
    assert_eq!(session.base_branch, "main");
    repo.put("draft.txt", "draft history\n");
    let tip = repo.commit("Draft work");
    ghost::materialize_ghost_branch(repo.path(), "kept".into()).unwrap();
    assert!(!ghost::get_ghost_branch_state(repo.path()).unwrap().active);
    assert_eq!(repo.git(&["rev-parse", "refs/heads/main"]), base);
    assert_eq!(repo.git(&["rev-parse", "refs/heads/kept"]), tip);
}

#[test]
fn empty_commit_requires_explicit_permission_and_does_not_change_the_tree() {
    let repo = Repo::seeded();
    let base = repo.head();
    let tree = repo.git(&["rev-parse", "HEAD^{tree}"]);
    assert!(block_on(status::create_commit(
        repo.path(),
        "Empty".into(),
        None,
        None,
        None
    ))
    .is_err());
    assert_eq!(repo.head(), base);
    block_on(status::create_commit(
        repo.path(),
        "Marker".into(),
        Some(true),
        None,
        None,
    ))
    .unwrap();
    assert_ne!(repo.head(), base);
    assert_eq!(repo.git(&["rev-parse", "HEAD^{tree}"]), tree);
}

#[test]
fn binary_commands_reject_invalid_sides_and_expose_exact_blob_sizes() {
    let repo = Repo::seeded();
    let file = "asset.bin";
    fs::write(repo.0.path().join(file), [0, 1, 2, 255]).unwrap();
    let info = block_on(diff::get_binary_diff_info(
        repo.path(),
        file.into(),
        None,
        None,
        false,
    ))
    .unwrap();
    assert!(!info.old.exists);
    assert_eq!(info.new.size, 4);
    assert!(block_on(diff::get_file_bytes(
        repo.path(),
        file.into(),
        None,
        None,
        false,
        "invalid".into()
    ))
    .is_err());
    assert!(block_on(diff::get_file_bytes(
        repo.path(),
        file.into(),
        None,
        None,
        false,
        "new".into()
    ))
    .is_ok());
    assert!(block_on(diff::stage_hunk(repo.path(), file.into(), 0, None)).is_err());
}

#[test]
fn document_diff_command_compares_readable_text_and_rejects_other_files() {
    let repo = Repo::seeded();
    repo.put("brief.rtf", "{\\rtf1 Intro\\par Old ending\\par}");
    repo.commit("Add brief");
    repo.put("brief.rtf", "{\\rtf1 Intro\\par New ending\\par}");

    let compared = block_on(diff::get_document_diff(repo.path(), "brief.rtf".into(), None, None, false)).unwrap();
    assert_eq!(compared.format, "RTF");
    assert_eq!((compared.rows.len(), compared.modified), (2, 1));
    assert_eq!(compared.rows[0].text.as_deref(), Some("Intro"));

    let error = block_on(diff::get_document_diff(repo.path(), "note.txt".into(), None, None, false)).unwrap_err();
    assert!(error.contains("not a supported document type"));
}

#[test]
fn fetch_named_remote_and_pull_dirty_worktree_preserve_user_changes() {
    let remote = Repo::seeded();
    let local = Repo::unborn();
    local.git(&["remote", "add", "origin", &remote.path()]);
    block_on(operations::fetch_all(
        local.path(),
        None,
        Some("origin".into()),
    ))
    .unwrap();
    local.git(&["switch", "-C", "main", "--track", "origin/main"]);
    let initial = local.head();
    remote.put("note.txt", "incoming\n");
    let updated = remote.commit("Remote update");
    local.put("note.txt", "local work\n");

    assert!(block_on(operations::pull(local.path(), None, None)).is_err());
    assert_eq!(local.get("note.txt"), "local work\n");
    assert_eq!(local.head(), initial);
    local.put("note.txt", "base\nkeep\n");
    local.put("draft.txt", "untracked\n");
    block_on(operations::pull(local.path(), None, Some(true))).unwrap();
    assert_eq!(local.head(), updated);
    assert_eq!(local.get("draft.txt"), "untracked\n");
}

#[test]
fn staged_patch_round_trip_leaves_unselected_worktree_changes_out() {
    let repo = Repo::seeded();
    let patch_dir = tempfile::tempdir().unwrap();
    let patch = patch_dir
        .path()
        .join("staged.patch")
        .to_str()
        .unwrap()
        .to_owned();
    repo.put("note.txt", "staged\nkeep\n");
    repo.git(&["add", "note.txt"]);
    repo.put("other.txt", "not staged\n");
    block_on(patches::export_patch(
        repo.path(),
        patch.clone(),
        None,
        ExportScope::Staged,
    ))
    .unwrap();
    repo.git(&["restore", "--staged", "--worktree", "--", "note.txt"]);
    block_on(patches::import_patch(
        repo.path(),
        patch,
        true,
        Some(repo.head()),
    ))
    .unwrap();
    assert_eq!(repo.git(&["show", ":note.txt"]), "staged\nkeep");
    assert_eq!(repo.get("note.txt"), "staged\nkeep\n");
    assert_eq!(repo.get("other.txt"), "not staged\n");
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "note.txt");
}

#[test]
fn patch_import_refuses_an_outdated_head_without_touching_index_or_disk() {
    let repo = Repo::seeded();
    let patch_dir = tempfile::tempdir().unwrap();
    let patch = patch_dir
        .path()
        .join("working.diff")
        .to_str()
        .unwrap()
        .to_owned();
    let head = repo.head();
    repo.put("note.txt", "from patch\n");
    block_on(patches::export_patch(
        repo.path(),
        patch.clone(),
        None,
        ExportScope::Unstaged,
    ))
    .unwrap();
    repo.put("note.txt", "base\nkeep\n");
    repo.put("other.txt", "new commit\n");
    let current = repo.commit("Move head");
    let error = block_on(patches::import_patch(repo.path(), patch, false, Some(head))).unwrap_err();
    assert!(error.contains("HEAD changed"));
    assert_eq!(repo.head(), current);
    assert_eq!(repo.get("note.txt"), "base\nkeep\n");
    assert_eq!(repo.git(&["status", "--porcelain"]), "");
}

#[test]
fn worktree_actions_target_only_the_checked_out_branch_and_report_its_new_head() {
    let repo = Repo::seeded();
    let head = repo.head();
    repo.put("draft.txt", "worktree draft\n");
    let stage = |branch: &str| {
        block_on(worktrees::mutate_branch_workspace(
            repo.path(),
            branch.into(),
            WorkspaceAction::Stage {
                paths: vec!["draft.txt".into()],
            },
        ))
    };
    assert!(stage("wrong-branch").is_err());
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "");
    stage("main").unwrap();
    block_on(worktrees::mutate_branch_workspace(
        repo.path(),
        "main".into(),
        WorkspaceAction::Commit {
            message: "Workspace commit".into(),
            allow_empty: false,
            secret_check: false,
            secret_approval: None,
        },
    ))
    .unwrap();
    let snapshot = block_on(worktrees::get_branch_workspace_status(
        repo.path(),
        "main".into(),
    ))
    .unwrap();
    let snapshot = serde_json::to_value(snapshot).unwrap();
    assert_eq!(snapshot["headSha"], repo.head());
    assert_ne!(repo.head(), head);
    assert_eq!(snapshot["files"], serde_json::json!([]));
}

#[test]
fn worktree_discard_is_blocked_during_a_merge_and_abort_clears_its_state() {
    let repo = Repo::seeded();
    repo.start_conflict();
    let original = repo.get("note.txt");
    let mutate = |action| {
        block_on(worktrees::mutate_branch_workspace(
            repo.path(),
            "main".into(),
            action,
        ))
    };
    assert!(mutate(WorkspaceAction::Discard {
        paths: vec!["note.txt".into()]
    })
    .is_err());
    assert_eq!(repo.get("note.txt"), original);
    assert!(mutate(WorkspaceAction::Abort {
        operation: "cherry-pick".into()
    })
    .is_err());
    mutate(WorkspaceAction::Abort {
        operation: "merge".into(),
    })
    .unwrap();
    assert_eq!(repo.get("note.txt"), "main\nkeep\n");
    assert!(block_on(repository::get_repo_info(repo.path()))
        .unwrap()
        .operation
        .is_none());
}

#[test]
fn staged_secret_review_uses_index_bytes_and_blocks_unreviewed_commits() {
    let repo = Repo::seeded();
    let head = repo.head();
    let filename = "settings.env";
    repo.put(filename, "API_KEY=synthetic-value-42\n");
    repo.git(&["add", filename]);
    repo.put(filename, "API_KEY=\n");
    let staged = block_on(status::scan_secrets(repo.path(), true, None, None)).unwrap();
    let working = block_on(status::scan_secrets(
        repo.path(),
        false,
        None,
        Some(vec![filename.into()]),
    ))
    .unwrap();
    assert_eq!(staged.findings[0].path, filename);
    assert!(working.findings.is_empty());
    assert!(
        block_on(status::scan_secrets(repo.path(), true, Some(false), None))
            .unwrap()
            .findings
            .is_empty()
    );
    assert!(block_on(status::create_commit(
        repo.path(),
        "Needs review".into(),
        None,
        Some(true),
        None
    ))
    .is_err());
    assert_eq!(repo.head(), head);
    repo.git(&["add", filename]);
    assert!(block_on(status::create_commit(
        repo.path(),
        "Snapshot changed".into(),
        None,
        Some(true),
        Some(staged.snapshot)
    ))
    .is_err());
    assert_eq!(repo.head(), head);
}

#[test]
fn ignoring_a_staged_detection_keeps_disk_and_unrelated_staged_changes() {
    let repo = Repo::seeded();
    let local = "local.env";
    repo.put(local, "API_KEY=synthetic-value-42\n");
    repo.put("note.txt", "reviewed\n");
    repo.git(&["add", local, "note.txt"]);
    let scan = block_on(status::scan_secrets(
        repo.path(),
        true,
        None,
        Some(vec![local.into()]),
    ))
    .unwrap();
    assert_eq!(scan.findings.len(), 1);
    block_on(status::ignore_secret_files(
        repo.path(),
        vec![local.into()],
        scan.snapshot,
    ))
    .unwrap();
    assert_eq!(repo.get(local), "API_KEY=synthetic-value-42\n");
    assert_eq!(repo.git(&["check-ignore", local]), local);
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "note.txt");
}

#[test]
fn selective_amend_moves_removed_content_to_working_changes_without_rewriting_parent() {
    let repo = Repo::seeded();
    let parent = repo.head();
    repo.put("draft.txt", "move to working changes\n");
    repo.put("note.txt", "keep in commit\n");
    let head = repo.commit("Before amend");
    let choices = block_on(status::amend_removal_choices(repo.path(), head.clone())).unwrap();
    assert!(choices
        .iter()
        .any(|choice| serde_json::to_value(choice).unwrap()["path"] == "draft.txt"));
    block_on(status::amend_commit(
        repo.path(),
        "After amend".into(),
        false,
        false,
        None,
        None,
        Some(Removal {
            head,
            paths: vec!["draft.txt".into()],
        }),
    ))
    .unwrap();
    assert_eq!(repo.git(&["rev-parse", "HEAD^1"]), parent);
    assert_eq!(repo.git(&["show", "HEAD:note.txt"]), "keep in commit");
    assert_eq!(repo.get("draft.txt"), "move to working changes\n");
    assert_eq!(repo.git(&["status", "--porcelain"]), "?? draft.txt");
}

#[test]
fn normal_amend_signs_off_and_leaves_unstaged_edits_out() {
    let repo = Repo::seeded();
    repo.put("note.txt", "staged\n");
    repo.git(&["add", "note.txt"]);
    repo.put("note.txt", "unstaged\n");
    block_on(status::amend_commit(
        repo.path(),
        "New message".into(),
        false,
        true,
        None,
        None,
        None,
    ))
    .unwrap();
    assert_eq!(repo.git(&["show", "HEAD:note.txt"]), "staged");
    assert_eq!(repo.get("note.txt"), "unstaged\n");
    assert!(repo
        .git(&["log", "-1", "--format=%B"])
        .contains("Signed-off-by: Workflow Test <workflow@example.invalid>"));
}

#[test]
fn pull_safety_restore_leaves_regular_stashes_alone_and_restores_the_saved_index() {
    let repo = Repo::seeded();
    repo.put("other.txt", "regular stash\n");
    block_on(stash::stash_push(
        repo.path(),
        Some("Regular stash".into()),
        None,
    ))
    .unwrap();
    let regular = block_on(stash::stash_list(repo.path())).unwrap()[0]
        .stash_sha
        .clone();
    let notice = block_on(status::restore_pull_safety_stash(repo.path())).unwrap();
    assert!(notice.contains("No GitSwamp pull safety stash"));
    assert_eq!(repo.get("other.txt"), "other\n");
    repo.put("note.txt", "staged\n");
    repo.git(&["add", "note.txt"]);
    repo.put("note.txt", "working\n");
    block_on(stash::stash_push(
        repo.path(),
        Some("GitSwamp pull safety fixture".into()),
        None,
    ))
    .unwrap();
    block_on(status::restore_pull_safety_stash(repo.path())).unwrap();
    assert_eq!(repo.git(&["show", ":note.txt"]), "staged");
    assert_eq!(repo.get("note.txt"), "working\n");
    let stashes = block_on(stash::stash_list(repo.path())).unwrap();
    assert_eq!(stashes.len(), 1);
    assert_eq!(stashes[0].stash_sha, regular);
}

#[test]
fn file_content_errors_for_missing_paths_without_creating_files() {
    let repo = Repo::seeded();
    let missing = "missing.txt";
    assert!(block_on(diff::get_file_content(repo.path(), missing.into(), None)).is_err());
    assert!(block_on(diff::get_staged_file_content(repo.path(), missing.into())).is_err());
    assert!(block_on(diff::get_file_content(
        repo.path(),
        missing.into(),
        Some(repo.head())
    ))
    .is_err());
    assert!(!repo.0.path().join(missing).exists());
}
