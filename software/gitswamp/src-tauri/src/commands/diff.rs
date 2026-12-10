use crate::models::{BinaryDiffInfo, DiffLine, DocumentDiff, FileBlameLine, FileDiff, StagedDiffSummary};
use crate::services::git_service::GitService;
use crate::services::line_staging;
use crate::services::worktree_service::validate_checkout;

#[tauri::command]
pub async fn get_working_diff(
    path: String,
    file_path: String,
    staged: bool,
) -> Result<FileDiff, String> {
    tauri::async_runtime::spawn_blocking(move || {
        GitService::get_working_diff(&path, &file_path, staged)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_commit_diff(
    path: String,
    sha: String,
    file_path: String,
) -> Result<FileDiff, String> {
    tauri::async_runtime::spawn_blocking(move || {
        GitService::get_commit_diff(&path, &sha, &file_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_file_content(
    path: String,
    file_path: String,
    sha: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        GitService::get_file_content(&path, &file_path, sha.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_staged_file_content(path: String, file_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        GitService::get_staged_file_content(&path, &file_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_binary_diff_info(
    path: String,
    file_path: String,
    old_path: Option<String>,
    sha: Option<String>,
    staged: bool,
) -> Result<BinaryDiffInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        GitService::get_binary_diff_info(
            &path,
            &file_path,
            old_path.as_deref(),
            sha.as_deref(),
            staged,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_file_bytes(
    path: String,
    file_path: String,
    old_path: Option<String>,
    sha: Option<String>,
    staged: bool,
    side: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        GitService::get_file_bytes(
            &path,
            &file_path,
            old_path.as_deref(),
            sha.as_deref(),
            staged,
            &side,
        )
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn get_document_diff(
    path: String,
    file_path: String,
    old_path: Option<String>,
    sha: Option<String>,
    staged: bool,
) -> Result<DocumentDiff, String> {
    tauri::async_runtime::spawn_blocking(move || {
        GitService::get_document_diff(
            &path,
            &file_path,
            old_path.as_deref(),
            sha.as_deref(),
            staged,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_file_blame(
    path: String,
    file_path: String,
    sha: Option<String>,
) -> Result<Vec<FileBlameLine>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        GitService::get_file_blame(&path, &file_path, sha.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_staged_diff_summary(path: String) -> Result<StagedDiffSummary, String> {
    tauri::async_runtime::spawn_blocking(move || GitService::staged_diff_summary(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn has_conflict_markers(path: String, file_path: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || {
        GitService::has_conflict_markers(&path, &file_path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn save_file_content(
    path: String,
    file_path: String,
    content: String,
    expected_branch: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_checkout(&path, expected_branch.as_deref())?;
        GitService::save_file_content(&path, &file_path, &content)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn revert_hunk(
    path: String,
    file_path: String,
    hunk_index: usize,
    staged: bool,
    expected_branch: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_checkout(&path, expected_branch.as_deref())?;
        GitService::revert_hunk(&path, &file_path, hunk_index, staged)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn stage_hunk(path: String, file_path: String, hunk_index: usize, expected_branch: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_checkout(&path, expected_branch.as_deref())?;
        GitService::stage_hunk(&path, &file_path, hunk_index)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn unstage_hunk(
    path: String,
    file_path: String,
    hunk_index: usize,
    expected_branch: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_checkout(&path, expected_branch.as_deref())?;
        GitService::unstage_hunk(&path, &file_path, hunk_index)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn apply_diff_line(
    path: String,
    file_path: String,
    staged: bool,
    hunk_index: usize,
    line_index: usize,
    expected: DiffLine,
    expected_branch: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        validate_checkout(&path, expected_branch.as_deref())?;
        line_staging::apply(&path, &file_path, staged, hunk_index, line_index, &expected)
    })
    .await
    .map_err(|e| e.to_string())?
}
