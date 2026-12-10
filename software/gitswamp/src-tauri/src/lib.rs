mod commands;
mod constants;
mod models;
mod repositories;
mod services;

use commands::appdata::{get_app_state_path, read_app_state, write_app_state};
use commands::branch_workflow::{
    execute_branch_workflow, inspect_branch_workflow, preview_branch_workflow, validate_branch_workflow,
    verify_branch_handoff,
};
use commands::branches::{checkout_branch, create_branch, delete_branch, get_branches};
use commands::clone_init::{clone_repo, init_repo, initialize_empty_repo, search_commits};
use commands::commit_composer::{
    apply_commit_composition, find_buildable_commit_groups, plan_commit_composition,
    preview_commit_composition_change,
};
use commands::commit_files::get_commit_files;
use commands::commits::{get_author_deletion_stats, get_commit_coauthors, get_commit_tree_paths, get_commits};
use commands::conflicts::{
    get_conflict_hotspots, get_conflict_pairs, get_conflict_preview, get_merge_preflight_risk, get_repository_tree_paths,
};
use commands::credentials::{
    delete_provider_token, delete_token, load_provider_token, load_token, save_provider_token,
    save_token,
};
use commands::diff::{
    apply_diff_line,
    get_binary_diff_info, get_commit_diff, get_document_diff, get_file_blame, get_file_bytes, get_file_content,
    get_staged_diff_summary, get_staged_file_content, get_working_diff, has_conflict_markers,
    revert_hunk, save_file_content, stage_hunk, unstage_hunk,
};
use commands::ghost::{
    discard_ghost_branch, get_ghost_branch_state, materialize_ghost_branch, start_ghost_branch,
};
use commands::http::http_send_request;
use commands::lfs::{change_lfs_rule, convert_staged_lfs, get_lfs_overview, setup_lfs, transfer_lfs};
use commands::interactive_rebase::{get_interactive_rebase_plan, interactive_rebase_action, start_interactive_rebase};
use commands::interactive_rebase::{get_interactive_amend_plan, start_interactive_amend};
use commands::patches::{export_patch, import_patch};
use commands::status::amend_removal_choices;
use commands::logs::{append_app_log, get_app_log_path};
use commands::operation_preview::get_operation_preview;
use commands::operations::{
    add_bitbucket_ssh_key, add_github_ssh_key, add_gitlab_ssh_key, check_origin, checkout_commit,
    cherry_pick, create_annotated_tag, create_tag_at, delete_bitbucket_ssh_key,
    delete_github_ssh_key, delete_remote_branch, delete_tag, edit_commit_message, fetch_all, find_file_location,
    generate_ssh_key, get_available_external_editors, get_available_external_tools, get_git_path,
    get_lost_commits, github_oauth_poll, github_oauth_start, list_bitbucket_ssh_keys,
    list_github_ssh_keys, load_ssh_public_key_from_file, open_file_with_editor,
    open_path_with_tool, pull, push, push_force, push_to_platform, read_text_file, rebase_abort,
    rebase_branch_onto, rebase_continue, rebase_skip, remove_cached_all, rename_branch,
    reset_branch_to_remote, reset_to_commit, revert_commit, run_fast_script, run_git_command,
    run_shell_command, search_azure_repos, search_bitbucket_dc_repos, search_bitbucket_repos,
    search_github_enterprise_repos, search_github_repos, search_gitlab_repos, set_upstream,
    verify_bitbucket_dc_token, verify_bitbucket_token, verify_github_enterprise_token,
    verify_github_token, verify_gitlab_token, write_text_file,
};
use commands::repository::get_repo_info;
use commands::stash::{restore_selected_stash, stash_apply, stash_drop, stash_files, stash_list, stash_pop, stash_push};
use commands::status::{
    scan_secrets, ignore_secret_files,
    abort_cherry_pick, abort_merge, add_gitkeep, amend_commit, create_commit, discard_file, discard_files,
    get_empty_directories, get_status, resolve_all_conflicts, resolve_conflict_file,
    restore_pull_safety_stash, stage_file, stage_files, unstage_file, unstage_files,
};
use commands::tags::get_tags;
use commands::updates::{check_for_update, download_deb_update, install_update, open_deb_update, PendingUpdate};
use tauri::Manager;
use commands::worktrees::{
    get_branch_workspace_history, get_branch_workspace_status, mutate_branch_workspace,
    open_branch_workspace, open_branch_workspace_with_application, remove_branch_workspace,
};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            app.manage(PendingUpdate::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_repo_info,
            open_branch_workspace,
            open_branch_workspace_with_application,
            remove_branch_workspace,
            get_branch_workspace_status,
            get_branch_workspace_history,
            mutate_branch_workspace,
            download_deb_update,
            open_deb_update,
            get_commits,
            get_author_deletion_stats,
            get_commit_tree_paths,
            get_commit_coauthors,
            get_lfs_overview,
            setup_lfs,
            change_lfs_rule,
            convert_staged_lfs,
            transfer_lfs,
            get_conflict_hotspots,
            get_conflict_preview,
            get_operation_preview,
            get_conflict_pairs,
            get_repository_tree_paths,
            get_merge_preflight_risk,
            get_branches,
            checkout_branch,
            create_branch,
            delete_branch,
            get_status,
            scan_secrets,
            ignore_secret_files,
            stage_file,
            stage_files,
            unstage_file,
            unstage_files,
            create_commit,
            plan_commit_composition,
            preview_commit_composition_change,
            find_buildable_commit_groups,
            apply_commit_composition,
            abort_merge,
            abort_cherry_pick,
            restore_pull_safety_stash,
            amend_commit,
            amend_removal_choices,
            pull,
            push,
            push_force,
            fetch_all,
            clone_repo,
            init_repo,
            inspect_branch_workflow,
            validate_branch_workflow,
            preview_branch_workflow,
            execute_branch_workflow,
            verify_branch_handoff,
            initialize_empty_repo,
            search_commits,
            get_commit_files,
            stash_list,
            stash_push,
            stash_pop,
            stash_apply,
            stash_drop,
            stash_files,
            restore_selected_stash,
            commands::remote_tracking::remote_tracking,
            get_tags,
            get_lost_commits,
            run_git_command,
            run_shell_command,
            run_fast_script,
            write_text_file,
            read_text_file,
            remove_cached_all,
            discard_file,
            discard_files,
            resolve_conflict_file,
            resolve_all_conflicts,
            get_empty_directories,
            add_gitkeep,
            cherry_pick,
            revert_commit,
            reset_to_commit,
            rebase_branch_onto,
            rebase_continue,
            get_interactive_rebase_plan,
            get_interactive_amend_plan,
            start_interactive_amend,
            export_patch,
            import_patch,
            start_interactive_rebase,
            interactive_rebase_action,
            rebase_abort,
            rebase_skip,
            checkout_commit,
            create_tag_at,
            delete_tag,
            search_github_repos,
            search_github_enterprise_repos,
            verify_github_enterprise_token,
            search_gitlab_repos,
            search_bitbucket_repos,
            search_bitbucket_dc_repos,
            verify_bitbucket_token,
            verify_bitbucket_dc_token,
            search_azure_repos,
            generate_ssh_key,
            add_gitlab_ssh_key,
            add_github_ssh_key,
            list_github_ssh_keys,
            delete_github_ssh_key,
            add_bitbucket_ssh_key,
            list_bitbucket_ssh_keys,
            delete_bitbucket_ssh_key,
            verify_github_token,
            load_ssh_public_key_from_file,
            github_oauth_start,
            github_oauth_poll,
            verify_gitlab_token,
            get_ghost_branch_state,
            start_ghost_branch,
            materialize_ghost_branch,
            discard_ghost_branch,
            get_available_external_editors,
            get_available_external_tools,
            open_file_with_editor,
            find_file_location,
            open_path_with_tool,
            save_token,
            load_token,
            delete_token,
            save_provider_token,
            load_provider_token,
            delete_provider_token,
            get_git_path,
            rename_branch,
            delete_remote_branch,
            set_upstream,
            edit_commit_message,
            create_annotated_tag,
            reset_branch_to_remote,
            push_to_platform,
            check_origin,
            get_working_diff,
            get_commit_diff,
            get_file_content,
            get_staged_file_content,
            get_binary_diff_info,
            get_file_bytes,
            get_document_diff,
            get_staged_diff_summary,
            get_file_blame,
            save_file_content,
            revert_hunk,
            stage_hunk,
            unstage_hunk,
            apply_diff_line,
            has_conflict_markers,
            append_app_log,
            get_app_log_path,
            read_app_state,
            write_app_state,
            get_app_state_path,
            http_send_request,
            check_for_update,
            install_update,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
