use serde::Serialize;

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
pub struct DiffLine {
    pub line_type: String,
    pub old_line_no: Option<u32>,
    pub new_line_no: Option<u32>,
    pub content: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DiffHunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub header: String,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileDiff {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub hunks: Vec<DiffHunk>,
    pub is_binary: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct BinarySideInfo {
    pub exists: bool,
    pub size: u64,
    pub id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct BinaryDiffInfo {
    pub old: BinarySideInfo,
    pub new: BinarySideInfo,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DocumentTextSegment {
    pub text: String,
    pub changed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DocumentRowKind {
    Same,
    Added,
    Removed,
    Modified,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DocumentDiffRow {
    pub kind: DocumentRowKind,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_segments: Option<Vec<DocumentTextSegment>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_segments: Option<Vec<DocumentTextSegment>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct DocumentSideInfo {
    pub exists: bool,
    pub size: u64,
    pub pages: Option<u32>,
    pub lines: u32,
    pub truncated: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct DocumentDiff {
    pub format: String,
    pub old: DocumentSideInfo,
    pub new: DocumentSideInfo,
    pub rows: Vec<DocumentDiffRow>,
    pub added: u32,
    pub removed: u32,
    pub modified: u32,
    pub rows_truncated: bool,
}
