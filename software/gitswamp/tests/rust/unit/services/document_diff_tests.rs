use super::*;
use crate::services::diff_service::DiffService;
use crate::services::document_text::MAX_DOCUMENT_BYTES;
use std::path::{Path, PathBuf};

fn segment(text: &str, changed: bool) -> DocumentTextSegment {
    DocumentTextSegment { text: text.to_string(), changed }
}

fn kinds(rows: &[DocumentDiffRow]) -> Vec<DocumentRowKind> {
    rows.iter().map(|row| row.kind).collect()
}

#[test]
fn identical_text_gives_only_unchanged_rows() {
    let compared = compare_document_text("One\nTwo\n", "One\nTwo\n").unwrap();
    assert_eq!(kinds(&compared.rows), vec![DocumentRowKind::Same, DocumentRowKind::Same]);
    assert_eq!((compared.added, compared.removed, compared.modified), (0, 0, 0));
    assert_eq!(compared.rows[1].old_line, Some(2));
    assert_eq!(compared.rows[1].new_line, Some(2));
    assert_eq!(compared.rows[1].text.as_deref(), Some("Two"));
    assert!(!compared.truncated);
}

#[test]
fn changed_paragraphs_are_paired_and_marked_by_word() {
    let old = "Title\nThe quick brown fox\nKept\nGone one\nGone two\nEnd\n";
    let new = "Title\nThe slow brown fox jumps\nKept\nReplacement\nEnd\nAfter end\n";
    let compared = compare_document_text(old, new).unwrap();
    assert_eq!(
        kinds(&compared.rows),
        vec![
            DocumentRowKind::Same,
            DocumentRowKind::Modified,
            DocumentRowKind::Same,
            DocumentRowKind::Modified,
            DocumentRowKind::Removed,
            DocumentRowKind::Same,
            DocumentRowKind::Added,
        ]
    );
    assert_eq!((compared.added, compared.removed, compared.modified), (1, 1, 2));

    let modified = &compared.rows[1];
    assert_eq!((modified.old_line, modified.new_line), (Some(2), Some(2)));
    assert_eq!(modified.text, None);
    assert_eq!(
        modified.old_segments.as_deref().unwrap(),
        &[segment("The ", false), segment("quick", true), segment(" brown fox", false)]
    );
    assert_eq!(
        modified.new_segments.as_deref().unwrap(),
        &[segment("The ", false), segment("slow", true), segment(" brown fox", false), segment(" jumps", true)]
    );

    let removed = &compared.rows[4];
    assert_eq!((removed.old_line, removed.new_line), (Some(5), None));
    assert_eq!(removed.text.as_deref(), Some("Gone two"));
    let same_end = &compared.rows[5];
    assert_eq!((same_end.old_line, same_end.new_line), (Some(6), Some(5)));
    let added = &compared.rows[6];
    assert_eq!((added.old_line, added.new_line), (None, Some(6)));
    assert_eq!(added.text.as_deref(), Some("After end"));
}

#[test]
fn new_and_deleted_documents_are_all_added_or_removed() {
    let added = compare_document_text("", "A\nB\n").unwrap();
    assert_eq!(kinds(&added.rows), vec![DocumentRowKind::Added, DocumentRowKind::Added]);
    assert_eq!(added.added, 2);

    let removed = compare_document_text("A\nB\n", "").unwrap();
    assert_eq!(kinds(&removed.rows), vec![DocumentRowKind::Removed, DocumentRowKind::Removed]);
    assert_eq!(removed.removed, 2);

    assert!(compare_document_text("", "").unwrap().rows.is_empty());
}

#[test]
fn very_long_comparisons_are_cut_and_flagged() {
    let new: String = (0..MAX_DOCUMENT_ROWS + 5).map(|line| format!("line {line}\n")).collect();
    let compared = compare_document_text("", &new).unwrap();
    assert_eq!(compared.rows.len(), MAX_DOCUMENT_ROWS);
    assert!(compared.truncated);
}

#[test]
fn word_segments_handle_punctuation_whitespace_noise_and_unrelated_lines() {
    let (old, new) = word_segments("Price: 10 EUR.", "Price: 12 EUR!");
    assert_eq!(old, vec![segment("Price: ", false), segment("10", true), segment(" EUR", false), segment(".", true)]);
    assert_eq!(new, vec![segment("Price: ", false), segment("12", true), segment(" EUR", false), segment("!", true)]);

    let (old, new) = word_segments("alpha beta", "gamma delta");
    assert_eq!(old, vec![segment("alpha beta", true)]);
    assert_eq!(new, vec![segment("gamma delta", true)]);

    let (old, new) = word_segments("", "Fresh text");
    assert!(old.is_empty());
    assert_eq!(new, vec![segment("Fresh text", true)]);

    let long_old = vec!["word"; 600].join(" ");
    let long_new = vec!["other"; 600].join(" ");
    let (old, _) = word_segments(&long_old, &long_new);
    assert_eq!(old.len(), 1);
    assert!(old[0].changed);
}

struct Fixture {
    root: PathBuf,
    repo: git2::Repository,
}

impl Fixture {
    fn new() -> Self {
        let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target/gitswamp-tests")
            .join(format!("document-{}-{}", std::process::id(), nonce));
        std::fs::create_dir_all(&root).unwrap();
        let repo = git2::Repository::init(&root).unwrap();
        Self { root, repo }
    }

    fn path(&self) -> &str {
        self.root.to_str().unwrap()
    }

    fn write(&self, name: &str, bytes: &[u8]) {
        std::fs::write(self.root.join(name), bytes).unwrap();
    }

    fn stage(&self, name: &str) {
        let mut index = self.repo.index().unwrap();
        index.add_path(Path::new(name)).unwrap();
        index.write().unwrap();
    }

    fn commit(&self) -> git2::Oid {
        let tree_id = self.repo.index().unwrap().write_tree().unwrap();
        let tree = self.repo.find_tree(tree_id).unwrap();
        let signature = git2::Signature::now("Test", "test@example.invalid").unwrap();
        let parent = self.repo.head().ok().and_then(|head| head.peel_to_commit().ok());
        self.repo
            .commit(Some("HEAD"), &signature, &signature, "Document", &tree, &parent.iter().collect::<Vec<_>>())
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

const RTF_V1: &[u8] = b"{\\rtf1\\ansi First paragraph\\par Second paragraph\\par Third\\par}";
const RTF_V2: &[u8] = b"{\\rtf1\\ansi First paragraph\\par Second changed paragraph\\par Third\\par Fourth\\par}";

fn assert_v1_to_v2(diff: &crate::models::DocumentDiff) {
    assert_eq!(diff.format, "RTF");
    assert!(diff.old.exists && diff.new.exists);
    assert_eq!((diff.old.lines, diff.new.lines), (3, 4));
    assert_eq!((diff.added, diff.removed, diff.modified), (1, 0, 1));
    assert_eq!(
        kinds(&diff.rows),
        vec![DocumentRowKind::Same, DocumentRowKind::Modified, DocumentRowKind::Same, DocumentRowKind::Added]
    );
    assert_eq!(
        diff.rows[1].new_segments.as_deref().unwrap(),
        &[segment("Second ", false), segment("changed ", true), segment("paragraph", false)]
    );
}

#[test]
fn document_diff_reads_working_tree_index_and_commits() {
    let fixture = Fixture::new();
    fixture.write("notes.rtf", RTF_V1);
    fixture.stage("notes.rtf");
    fixture.commit();

    fixture.write("notes.rtf", RTF_V2);
    let working = DiffService::get_document_diff(fixture.path(), "notes.rtf", None, None, false).unwrap();
    assert_v1_to_v2(&working);
    assert_eq!(working.old.size, RTF_V1.len() as u64);
    assert_eq!(working.new.size, RTF_V2.len() as u64);
    assert_eq!(working.old.pages, None);

    fixture.stage("notes.rtf");
    let staged = DiffService::get_document_diff(fixture.path(), "notes.rtf", None, None, true).unwrap();
    assert_v1_to_v2(&staged);
    let unstaged = DiffService::get_document_diff(fixture.path(), "notes.rtf", None, None, false).unwrap();
    assert_eq!(unstaged.modified + unstaged.added + unstaged.removed, 0);

    let sha = fixture.commit().to_string();
    let committed = DiffService::get_document_diff(fixture.path(), "notes.rtf", None, Some(&sha), false).unwrap();
    assert_v1_to_v2(&committed);
}

#[test]
fn document_diff_follows_renames_and_reports_missing_sides() {
    let fixture = Fixture::new();
    fixture.write("old-name.rtf", RTF_V1);
    fixture.stage("old-name.rtf");
    fixture.commit();
    fixture.write("new-name.rtf", RTF_V2);
    fixture.stage("new-name.rtf");

    let renamed =
        DiffService::get_document_diff(fixture.path(), "new-name.rtf", Some("old-name.rtf"), None, true).unwrap();
    assert_v1_to_v2(&renamed);

    let added = DiffService::get_document_diff(fixture.path(), "new-name.rtf", None, None, true).unwrap();
    assert!(!added.old.exists);
    assert_eq!(added.old, crate::models::DocumentSideInfo::default());
    assert_eq!(added.added, 4);

    fixture.write("untracked.rtf", RTF_V1);
    let untracked = DiffService::get_document_diff(fixture.path(), "untracked.rtf", None, None, false).unwrap();
    assert!(!untracked.old.exists);
    assert!(untracked.new.exists);
    assert_eq!(untracked.added, 3);
}

#[test]
fn document_diff_reports_unreadable_large_and_unsupported_files() {
    let fixture = Fixture::new();
    fixture.write("broken.docx", b"this is not a zip archive at all");
    let broken = DiffService::get_document_diff(fixture.path(), "broken.docx", None, None, false).unwrap();
    assert_eq!(broken.format, "Word");
    assert_eq!(broken.new.error.as_deref(), Some("This file is not a valid document container."));
    assert!(broken.rows.is_empty());

    let file = std::fs::File::create(fixture.root.join("huge.pdf")).unwrap();
    file.set_len(MAX_DOCUMENT_BYTES + 1).unwrap();
    drop(file);
    let huge = DiffService::get_document_diff(fixture.path(), "huge.pdf", None, None, false).unwrap();
    assert_eq!(huge.format, "PDF");
    assert!(huge.new.error.as_deref().unwrap().contains("larger than 48 MB"));
    assert_eq!(huge.new.size, MAX_DOCUMENT_BYTES + 1);

    let error = DiffService::get_document_diff(fixture.path(), "picture.png", None, None, false).unwrap_err();
    assert!(error.contains("not a supported document type"));
    assert!(DiffService::get_document_diff("/definitely/missing/repo", "a.pdf", None, None, false).is_err());
}
