use super::*;
use git2::{build::CheckoutBuilder, AnnotatedCommit, Repository, RepositoryInitOptions, Signature};
use std::fs;

struct Fixture {
    repo: Repository,
    directory: tempfile::TempDir,
}

impl Fixture {
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let repo = Repository::init_opts(
            directory.path(),
            RepositoryInitOptions::new().initial_head("main"),
        )
        .unwrap();
        Self { repo, directory }
    }

    fn root(&self) -> &str {
        self.directory.path().to_str().unwrap()
    }

    fn commit(&self, body: Option<&[u8]>) -> git2::Oid {
        let file = self.directory.path().join("conflict.txt");
        let mut index = self.repo.index().unwrap();
        if let Some(body) = body {
            fs::write(file, body).unwrap();
            index.add_path(Path::new("conflict.txt")).unwrap();
        } else {
            fs::remove_file(file).unwrap();
            index.remove_path(Path::new("conflict.txt")).unwrap();
        }
        index.write().unwrap();
        let tree = self.repo.find_tree(index.write_tree().unwrap()).unwrap();
        let parent = self.repo.head().and_then(|head| head.peel_to_commit()).ok();
        let signature = Signature::now("Test", "test@example.invalid").unwrap();
        let parents: Vec<_> = parent.iter().collect();
        self.repo
            .commit(
                Some("HEAD"),
                &signature,
                &signature,
                "Change conflict.txt",
                &tree,
                &parents,
            )
            .unwrap()
    }

    fn conflict(&self, base: &[u8], ours: &[u8], theirs: Option<&[u8]>) {
        let base = self.repo.find_commit(self.commit(Some(base))).unwrap();
        self.repo.branch("topic", &base, false).unwrap();
        self.commit(Some(ours));
        self.checkout("refs/heads/topic");
        let other = self.commit(theirs);
        self.checkout("refs/heads/main");
        let incoming: AnnotatedCommit<'_> = self.repo.find_annotated_commit(other).unwrap();
        self.repo.merge(&[&incoming], None, None).unwrap();
        assert!(self.repo.index().unwrap().has_conflicts());
    }

    fn checkout(&self, reference: &str) {
        self.repo.set_head(reference).unwrap();
        self.repo
            .checkout_head(Some(CheckoutBuilder::new().force()))
            .unwrap();
    }

    fn preview(&self) -> ConflictPreviewFile {
        preview(self.root(), "conflict.txt").unwrap().unwrap()
    }
}

#[test]
fn reports_complete_marker_ranges_and_excludes_diff3_ancestor_from_code() {
    let bytes = b"context\r\n<<<<<<< HEAD\r\nours\r\n||||||| base\r\nbase\r\n=======\r\ntheirs\r\n>>>>>>> topic\r\n<<<<<<<< next\nnext\n========\nnext\n>>>>>>>> other";
    assert_eq!(conflict_ranges(bytes), (vec![[2, 8], [9, 13]], false));
    let (ours, theirs) = excerpt(bytes, [2, 8]);
    assert_eq!(
        ours,
        vec![
            preview_line(1, b"context", false),
            preview_line(3, b"ours", true)
        ]
    );
    assert_eq!(
        theirs,
        vec![
            preview_line(1, b"context", false),
            preview_line(7, b"theirs", true)
        ]
    );
}

#[test]
fn does_not_invent_conflict_lines_for_unfinished_blocks_or_plain_text() {
    assert_eq!(
        conflict_ranges(b"=======\nplain\n>>>>>>> end"),
        (vec![], false)
    );
    assert_eq!(
        conflict_ranges(b"<<<<<<< HEAD\n=======\npartial"),
        (vec![], true)
    );
    assert_eq!(conflict_ranges(b"<<<<<<<not-a-marker"), (vec![], false));
}

#[test]
fn code_excerpt_caps_lines_and_long_rows_per_side() {
    let line = "x".repeat(MAX_LINE_BYTES * 2);
    let side = (line + "\n").repeat(MAX_CODE_LINES * 2);
    let text = format!("<<<<<<< HEAD\n{side}=======\n{side}>>>>>>> topic\n");
    let (ranges, _) = conflict_ranges(text.as_bytes());
    let (ours, theirs) = excerpt(text.as_bytes(), ranges[0]);
    for lines in [ours, theirs] {
        assert_eq!(lines.len(), MAX_CODE_LINES);
        assert!(lines
            .iter()
            .all(|line| line.conflicted && line.text.len() == MAX_LINE_BYTES + 3));
    }
}

#[test]
fn reads_merge_markers_from_a_real_conflicted_worktree() {
    let fixture = Fixture::new();
    fixture.conflict(
        b"header\nbase\nfooter\n",
        b"header\nours\nfooter\n",
        Some(b"header\ntheirs\nfooter\n"),
    );
    let result = fixture.preview();
    assert_eq!(result.path, "conflict.txt");
    assert_eq!(result.ours.as_deref(), Some("conflict.txt"));
    assert_eq!(result.theirs.as_deref(), Some("conflict.txt"));
    assert_eq!(result.ranges, vec![[2, 6]]);
    assert!(!result.partial);
    assert_eq!(result.ours_code[1].text, "ours");
    assert_eq!(result.theirs_code[1].text, "theirs");
    assert!(result.ours_code[1].conflicted);
}

#[test]
fn falls_back_to_the_index_after_markers_are_edited_away() {
    let fixture = Fixture::new();
    fixture.conflict(b"base\n", b"our version\n", Some(b"their version\n"));
    fs::write(fixture.directory.path().join("conflict.txt"), "editing\n").unwrap();
    let result = fixture.preview();
    assert!(result.ranges.is_empty());
    assert_eq!(
        result.ours_code,
        vec![preview_line(1, b"our version", false)]
    );
    assert_eq!(
        result.theirs_code,
        vec![preview_line(1, b"their version", false)]
    );
}

#[test]
fn modify_delete_conflict_displays_only_the_existing_side() {
    let fixture = Fixture::new();
    fixture.conflict(b"base\n", b"modified\n", None);
    let result = fixture.preview();
    assert_eq!(result.ours.as_deref(), Some("conflict.txt"));
    assert_eq!(result.theirs, None);
    assert_eq!(result.ours_code[0].text, "modified");
    assert!(result.theirs_code.is_empty());
}

#[test]
fn binary_conflict_never_returns_binary_content_as_text() {
    let fixture = Fixture::new();
    fixture.conflict(b"\0base", b"\0ours", Some(b"\0theirs"));
    let result = fixture.preview();
    assert!(result.ranges.is_empty());
    assert!(result.ours_code.is_empty() && result.theirs_code.is_empty());
}

#[test]
fn flags_truncated_worktree_content_and_caps_conflict_ranges() {
    let fixture = Fixture::new();
    fixture.conflict(b"base\n", b"ours\n", Some(b"theirs\n"));
    let block = "<<<<<<< main\nours\n=======\ntheirs\n>>>>>>> topic\n";
    let path = fixture.directory.path().join("conflict.txt");
    fs::write(&path, format!("{block}{}", "line\n".repeat(MAX_BYTES / 5))).unwrap();
    let truncated = fixture.preview();
    assert!(truncated.partial);
    assert_eq!(truncated.ranges.len(), 1);
    fs::write(path, block.repeat(MAX_RANGES + 1)).unwrap();
    let capped = fixture.preview();
    assert!(capped.partial);
    assert_eq!(capped.ranges.len(), MAX_RANGES);
}

#[test]
fn returns_no_preview_for_paths_without_unmerged_index_entries() {
    let fixture = Fixture::new();
    fixture.commit(Some(
        b"<<<<<<< main\nours\n=======\ntheirs\n>>>>>>> topic\n",
    ));
    for path in ["conflict.txt", "not-there.txt", "../conflict.txt"] {
        assert!(preview(fixture.root(), path).unwrap().is_none());
    }
}

#[test]
fn reports_that_a_bare_repository_has_no_worktree() {
    let directory = tempfile::tempdir().unwrap();
    Repository::init_bare(directory.path()).unwrap();
    let result = preview(directory.path().to_str().unwrap(), "conflict.txt");
    assert!(matches!(result, Err(message) if message == "No working tree."));
}
