use super::super::{StashService, PULL_SAFETY_STASH_PREFIX};
use super::tests::{fixture, get, git, put};

#[test]
fn applies_worktree_contents_without_restaging_or_dropping_the_stash() {
    let repo = fixture();
    let path = repo.path().to_str().unwrap();
    put(&repo, "first.txt", "staged\n");
    git(&repo, &["add", "first.txt"]);
    put(&repo, "first.txt", "worktree\n");
    let oid = StashService::stash_push_oid(path, Some("Keep me"), true).unwrap();
    put(&repo, "local.txt", "unrelated\n");

    StashService::stash_apply(path, 0).unwrap();
    assert_eq!(git(&repo, &["show", ":first.txt"]), "base");
    assert_eq!(get(&repo, "first.txt"), "worktree\n");
    assert_eq!(get(&repo, "local.txt"), "unrelated\n");
    assert_eq!(
        StashService::stash_list(path).unwrap()[0].stash_sha,
        oid.to_string()
    );
}

#[test]
fn restores_the_safety_stash_by_oid_after_new_stashes_shift_its_index() {
    let repo = fixture();
    let path = repo.path().to_str().unwrap();
    let label = PULL_SAFETY_STASH_PREFIX;
    put(&repo, "first.txt", "staged safety work\n");
    git(&repo, &["add", "first.txt"]);
    let safety =
        StashService::stash_push_oid(path, Some(&format!("{label}pending")), true).unwrap();
    put(&repo, "second.txt", "manual changes\n");
    let manual = StashService::stash_push_oid(path, Some("Manual"), true).unwrap();

    assert_eq!(
        StashService::latest_stash_oid_with_message_prefix(path, label).unwrap(),
        Some(safety)
    );
    StashService::restore_stash_with_index(path, safety).unwrap();
    assert_eq!(git(&repo, &["show", ":first.txt"]), "staged safety work");
    assert_eq!(get(&repo, "second.txt"), "base\n");
    let stashes = StashService::stash_list(path).unwrap();
    assert_eq!(stashes.len(), 1);
    assert_eq!(stashes[0].stash_sha, manual.to_string());
    assert_eq!(
        StashService::latest_stash_oid_with_message_prefix(path, label).unwrap(),
        None
    );
    assert!(StashService::restore_stash_with_index(path, safety).is_err());
}

#[test]
fn drops_only_the_requested_stash_and_does_not_apply_its_files() {
    let repo = fixture();
    let path = repo.path().to_str().unwrap();
    put(&repo, "first.txt", "older\n");
    StashService::stash_push(path, Some("Older"), true).unwrap();
    put(&repo, "second.txt", "newer\n");
    let newer = StashService::stash_push_oid(path, Some("Newer"), true).unwrap();

    StashService::stash_drop(path, 1).unwrap();
    let stashes = StashService::stash_list(path).unwrap();
    assert_eq!(stashes.len(), 1);
    assert_eq!(stashes[0].stash_sha, newer.to_string());
    assert!(StashService::stash_drop(path, 1).is_err());
    assert!(git(&repo, &["status", "--porcelain"]).is_empty());
}

#[test]
fn refuses_to_apply_pop_or_preview_missing_stash_entries() {
    let repo = fixture();
    let path = repo.path().to_str().unwrap();
    put(&repo, "first.txt", "saved\n");
    let original = StashService::stash_push_oid(path, Some("Keep me"), true).unwrap();

    assert!(StashService::stash_apply(path, 1).is_err());
    assert!(StashService::stash_pop(path, 1).is_err());
    assert!(StashService::stash_files(path, 1, None).is_err());
    assert_eq!(
        StashService::stash_list(path).unwrap()[0].stash_sha,
        original.to_string()
    );
    assert_eq!(get(&repo, "first.txt"), "base\n");
}

#[test]
fn tracked_only_stash_leaves_untracked_files_and_records_its_branch_and_base() {
    let repo = fixture();
    let path = repo.path().to_str().unwrap();
    let head = git(&repo, &["rev-parse", "HEAD"]);
    put(&repo, "first.txt", "tracked work\n");
    put(&repo, "draft.txt", "untracked draft\n");

    let receipt = StashService::stash_push(path, None, false).unwrap();
    let stashes = StashService::stash_list(path).unwrap();
    assert_eq!(stashes.len(), 1);
    assert!(receipt.contains("tracked changes"));
    assert!(receipt.ends_with(&stashes[0].stash_sha));
    assert_eq!(stashes[0].branch, "main");
    assert_eq!(stashes[0].message, "WIP");
    assert_eq!(stashes[0].parent_sha, head);
    assert_eq!(get(&repo, "draft.txt"), "untracked draft\n");
    assert_eq!(get(&repo, "first.txt"), "base\n");
    assert!(StashService::stash_push(path, None, false)
        .unwrap_err()
        .starts_with("Failed to create stash:"));
    assert_eq!(StashService::stash_list(path).unwrap().len(), 1);
}

#[test]
fn overlapping_worktree_edits_are_not_overwritten_by_apply_or_pop() {
    let repo = fixture();
    let path = repo.path().to_str().unwrap();
    put(&repo, "first.txt", "saved work\n");
    let oid = StashService::stash_push_oid(path, Some("Keep on failure"), true).unwrap();
    put(&repo, "first.txt", "new unsaved work\n");
    let status = git(&repo, &["status", "--porcelain"]);

    assert!(StashService::stash_apply(path, 0).is_err());
    assert!(StashService::stash_pop(path, 0).is_err());
    assert_eq!(get(&repo, "first.txt"), "new unsaved work\n");
    assert_eq!(git(&repo, &["status", "--porcelain"]), status);
    let stashes = StashService::stash_list(path).unwrap();
    assert_eq!(stashes.len(), 1);
    assert_eq!(stashes[0].stash_sha, oid.to_string());
}

#[test]
fn safety_stash_is_retained_when_restoring_creates_a_conflict() {
    let repo = fixture();
    let path = repo.path().to_str().unwrap();
    put(&repo, "first.txt", "local work\n");
    let oid = StashService::stash_push_oid(path, Some("Safety"), true).unwrap();
    put(&repo, "first.txt", "incoming work\n");
    git(&repo, &["add", "first.txt"]);
    git(&repo, &["commit", "-m", "Incoming"]);
    let head = git(&repo, &["rev-parse", "HEAD"]);

    let error = StashService::restore_stash_with_index(path, oid).unwrap_err();
    assert!(error.contains("The stash was kept."));
    assert_eq!(
        StashService::stash_list(path).unwrap()[0].stash_sha,
        oid.to_string()
    );
    assert_eq!(git(&repo, &["rev-parse", "HEAD"]), head);
}
