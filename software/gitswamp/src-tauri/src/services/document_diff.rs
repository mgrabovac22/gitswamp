use git2::{DiffOptions, Patch};

use crate::models::{DocumentDiffRow, DocumentRowKind, DocumentTextSegment};

pub const MAX_DOCUMENT_ROWS: usize = 30_000;
const MAX_WORD_CELLS: usize = 250_000;

#[derive(Debug, Default)]
pub struct DocumentComparison {
    pub rows: Vec<DocumentDiffRow>,
    pub added: u32,
    pub removed: u32,
    pub modified: u32,
    pub truncated: bool,
}

pub fn compare_document_text(old: &str, new: &str) -> Result<DocumentComparison, String> {
    let old_lines: Vec<&str> = old.lines().collect();
    let new_lines: Vec<&str> = new.lines().collect();
    let mut options = DiffOptions::new();
    options.context_lines(0).interhunk_lines(0).force_text(true);
    let patch = Patch::from_buffers(old.as_bytes(), None, new.as_bytes(), None, Some(&mut options))
        .map_err(|error| error.message().to_string())?;

    let mut builder = RowBuilder { old_lines: &old_lines, new_lines: &new_lines, result: DocumentComparison::default() };
    let (mut old_at, mut new_at) = (0usize, 0usize);
    for hunk in 0..patch.num_hunks() {
        let line_count = patch.num_lines_in_hunk(hunk).map_err(|error| error.message().to_string())?;
        let mut removed = Vec::new();
        let mut added = Vec::new();
        for index in 0..line_count {
            let line = patch.line_in_hunk(hunk, index).map_err(|error| error.message().to_string())?;
            match line.origin() {
                '-' => {
                    if let Some(number) = line.old_lineno() {
                        removed.push(number as usize - 1);
                    }
                }
                '+' => {
                    if let Some(number) = line.new_lineno() {
                        added.push(number as usize - 1);
                    }
                }
                _ => {}
            }
        }
        let gap = match (removed.first(), added.first()) {
            (Some(&first), _) => first.saturating_sub(old_at),
            (None, Some(&first)) => first.saturating_sub(new_at),
            (None, None) => continue,
        };
        builder.same(old_at, new_at, gap);
        old_at += gap;
        new_at += gap;
        builder.change(&removed, &added);
        old_at += removed.len();
        new_at += added.len();
    }
    let rest = old_lines.len().saturating_sub(old_at).min(new_lines.len().saturating_sub(new_at));
    builder.same(old_at, new_at, rest);
    Ok(builder.result)
}

struct RowBuilder<'t> {
    old_lines: &'t [&'t str],
    new_lines: &'t [&'t str],
    result: DocumentComparison,
}

impl RowBuilder<'_> {
    fn push(&mut self, row: DocumentDiffRow) {
        if self.result.rows.len() >= MAX_DOCUMENT_ROWS {
            self.result.truncated = true;
            return;
        }
        self.result.rows.push(row);
    }

    fn same(&mut self, old_at: usize, new_at: usize, count: usize) {
        for offset in 0..count {
            let Some(text) = self.new_lines.get(new_at + offset) else { break };
            self.push(DocumentDiffRow {
                kind: DocumentRowKind::Same,
                old_line: Some((old_at + offset + 1) as u32),
                new_line: Some((new_at + offset + 1) as u32),
                text: Some((*text).to_string()),
                old_segments: None,
                new_segments: None,
            });
        }
    }

    fn change(&mut self, removed: &[usize], added: &[usize]) {
        let pairs = removed.len().min(added.len());
        for index in 0..removed.len().max(added.len()) {
            let old_index = removed.get(index).copied();
            let new_index = added.get(index).copied();
            let old_text = old_index.and_then(|line| self.old_lines.get(line)).copied();
            let new_text = new_index.and_then(|line| self.new_lines.get(line)).copied();
            let row = match (old_text, new_text) {
                (Some(old_text), Some(new_text)) if index < pairs => {
                    self.result.modified += 1;
                    let (old_segments, new_segments) = word_segments(old_text, new_text);
                    DocumentDiffRow {
                        kind: DocumentRowKind::Modified,
                        old_line: old_index.map(|line| line as u32 + 1),
                        new_line: new_index.map(|line| line as u32 + 1),
                        text: None,
                        old_segments: Some(old_segments),
                        new_segments: Some(new_segments),
                    }
                }
                (Some(old_text), _) => {
                    self.result.removed += 1;
                    DocumentDiffRow {
                        kind: DocumentRowKind::Removed,
                        old_line: old_index.map(|line| line as u32 + 1),
                        new_line: None,
                        text: Some(old_text.to_string()),
                        old_segments: None,
                        new_segments: None,
                    }
                }
                (None, Some(new_text)) => {
                    self.result.added += 1;
                    DocumentDiffRow {
                        kind: DocumentRowKind::Added,
                        old_line: None,
                        new_line: new_index.map(|line| line as u32 + 1),
                        text: Some(new_text.to_string()),
                        old_segments: None,
                        new_segments: None,
                    }
                }
                (None, None) => continue,
            };
            self.push(row);
        }
    }
}

fn tokens(text: &str) -> Vec<&str> {
    let mut tokens = Vec::new();
    let mut start = 0;
    let mut previous: Option<u8> = None;
    for (index, ch) in text.char_indices() {
        let class = if ch.is_alphanumeric() || ch == '_' {
            0
        } else if ch.is_whitespace() {
            1
        } else {
            2
        };
        if index > start && (previous != Some(class) || class == 2) {
            tokens.push(&text[start..index]);
            start = index;
        }
        previous = Some(class);
    }
    if start < text.len() {
        tokens.push(&text[start..]);
    }
    tokens
}

pub(crate) fn word_segments(old: &str, new: &str) -> (Vec<DocumentTextSegment>, Vec<DocumentTextSegment>) {
    let old_tokens = tokens(old);
    let new_tokens = tokens(new);
    let prefix = old_tokens.iter().zip(&new_tokens).take_while(|(a, b)| a == b).count();
    let suffix = old_tokens[prefix..]
        .iter()
        .rev()
        .zip(new_tokens[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let old_middle = &old_tokens[prefix..old_tokens.len() - suffix];
    let new_middle = &new_tokens[prefix..new_tokens.len() - suffix];
    let (old_keep, new_keep) = common_tokens(old_middle, new_middle);

    let segments = |tokens: &[&str], keep: &[bool]| {
        let mut builder = SegmentBuilder::default();
        for (index, token) in tokens.iter().enumerate() {
            let in_middle = index >= prefix && index < tokens.len() - suffix;
            let changed = in_middle && !keep[index - prefix];
            builder.push(token, changed);
        }
        builder.finish()
    };
    (segments(&old_tokens, &old_keep), segments(&new_tokens, &new_keep))
}

fn common_tokens(old: &[&str], new: &[&str]) -> (Vec<bool>, Vec<bool>) {
    let mut old_keep = vec![false; old.len()];
    let mut new_keep = vec![false; new.len()];
    if old.is_empty() || new.is_empty() || (old.len() + 1) * (new.len() + 1) > MAX_WORD_CELLS {
        return (old_keep, new_keep);
    }
    let width = new.len() + 1;
    let mut table = vec![0u32; (old.len() + 1) * width];
    for row in (0..old.len()).rev() {
        for column in (0..new.len()).rev() {
            table[row * width + column] = if old[row] == new[column] {
                table[(row + 1) * width + column + 1] + 1
            } else {
                table[(row + 1) * width + column].max(table[row * width + column + 1])
            };
        }
    }
    let (mut row, mut column) = (0, 0);
    while row < old.len() && column < new.len() {
        if old[row] == new[column] {
            old_keep[row] = true;
            new_keep[column] = true;
            row += 1;
            column += 1;
        } else if table[(row + 1) * width + column] >= table[row * width + column + 1] {
            row += 1;
        } else {
            column += 1;
        }
    }
    for (tokens, keep) in [(old, &mut old_keep), (new, &mut new_keep)] {
        for index in 1..tokens.len().saturating_sub(1) {
            if keep[index] && tokens[index].trim().is_empty() && !keep[index - 1] && !keep[index + 1] {
                keep[index] = false;
            }
        }
    }
    (old_keep, new_keep)
}

#[derive(Default)]
struct SegmentBuilder {
    segments: Vec<DocumentTextSegment>,
}

impl SegmentBuilder {
    fn push(&mut self, token: &str, changed: bool) {
        match self.segments.last_mut() {
            Some(last) if last.changed == changed => last.text.push_str(token),
            _ => self.segments.push(DocumentTextSegment { text: token.to_string(), changed }),
        }
    }

    fn finish(self) -> Vec<DocumentTextSegment> {
        self.segments
    }
}

#[cfg(test)]
#[path = "../../../tests/rust/unit/services/document_diff_tests.rs"]
mod tests;
