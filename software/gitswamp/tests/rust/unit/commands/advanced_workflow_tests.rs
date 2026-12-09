use super::Repo;
use crate::commands::{
    branch_workflow, branches, clone_init, commit_composer, ghost, interactive_rebase, lfs,
    operation_preview, operations, repository, tags, worktrees,
};
use crate::models::commit_composition::Draft;
use crate::repositories::git_repository::GitRepository;
use crate::services::{
    branch_workflow::{Config, Request},
    git_service::GitService,
    interactive_rebase::{
        amend::{AmendAction, Confirmation},
        FollowUp, RebaseStep,
    },
    lfs as lfs_service,
    operation_preview::OperationKind,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::fs;
use tauri::async_runtime::block_on;

fn json_of<T: Serialize>(value: T) -> Value {
    serde_json::to_value(value).unwrap()
}

fn text_at<'a>(value: &'a Value, field: &str) -> &'a str {
    value[field].as_str().unwrap()
}

fn composer_plan(repo: &Repo, secret_check: bool) -> Value {
    json_of(
        block_on(commit_composer::plan_commit_composition(
            repo.path(),
            secret_check,
        ))
        .unwrap(),
    )
}

fn drafts(plan: &Value) -> Vec<Draft> {
    serde_json::from_value(plan["groups"].clone()).unwrap()
}

#[test]
fn composer_commands_preview_edit_and_publish_the_exact_reviewed_files() {
    let repo = Repo::seeded();
    repo.put("note.txt", "reviewed lines\nkeep\n");
    let plan = composer_plan(&repo, false);
    assert_eq!(plan["branch"], "main");
    assert_eq!(plan["changes"][0]["path"], "note.txt");
    let snapshot = text_at(&plan, "snapshot");
    let view = block_on(commit_composer::preview_commit_composition_change(
        repo.path(),
        snapshot.into(),
        false,
        0,
    ))
    .unwrap();
    assert!(view
        .lines
        .iter()
        .any(|line| line.line_type == "addition" && line.content.trim_end() == "reviewed lines"));
    let mut draft = drafts(&plan);
    assert_eq!(draft.len(), 1);
    draft[0].subject = "fix(notes): Keep the reviewed lines".into();
    draft[0].description = "Preserves the trailing line in the note.".into();
    let commits = block_on(commit_composer::apply_commit_composition(
        repo.path(),
        snapshot.into(),
        draft,
        false,
        false,
        None,
    ))
    .unwrap();
    assert_eq!(commits, [repo.head()]);
    let message = repo.git(&["log", "-1", "--format=%B"]);
    assert!(message.starts_with("fix(notes): Keep the reviewed lines\n\n"));
    assert!(message.ends_with("Preserves the trailing line in the note."));
    assert_eq!(repo.git(&["show", "HEAD:note.txt"]), "reviewed lines\nkeep");
    assert_eq!(repo.git(&["status", "--porcelain"]), "");
}

#[test]
fn composer_rejects_old_snapshot_and_missing_change_without_touching_files() {
    let repo = Repo::seeded();
    repo.put("note.txt", "first revision\n");
    let plan = composer_plan(&repo, false);
    let snapshot = text_at(&plan, "snapshot");
    let head = repo.head();
    assert!(block_on(commit_composer::preview_commit_composition_change(
        repo.path(),
        snapshot.into(),
        false,
        999
    ))
    .is_err());
    repo.put("note.txt", "newer revision\n");
    assert!(block_on(commit_composer::preview_commit_composition_change(
        repo.path(),
        snapshot.into(),
        false,
        0
    ))
    .is_err());
    assert!(block_on(commit_composer::apply_commit_composition(
        repo.path(),
        snapshot.into(),
        drafts(&plan),
        false,
        false,
        None
    ))
    .is_err());
    assert_eq!(repo.head(), head);
    assert_eq!(repo.get("note.txt"), "newer revision\n");
    assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "");
}

#[test]
fn composer_does_not_execute_an_empty_build_verification_command() {
    let repo = Repo::seeded();
    repo.put("note.txt", "a change\n");
    let plan = composer_plan(&repo, false);
    let head = repo.head();
    assert!(block_on(commit_composer::find_buildable_commit_groups(
        repo.path(),
        text_at(&plan, "snapshot").into(),
        drafts(&plan),
        false,
        " \t ".into()
    ))
    .is_err());
    assert_eq!(repo.head(), head);
    assert_eq!(repo.get("note.txt"), "a change\n");
}

#[test]
fn composer_checks_that_every_reviewed_unit_is_assigned_once() {
    let repo = Repo::seeded();
    repo.put("note.txt", "different\n");
    let plan = composer_plan(&repo, false);
    let mut draft = drafts(&plan);
    let unit = draft[0].units[0];
    draft[0].units.push(unit);
    let head = repo.head();
    assert!(block_on(commit_composer::apply_commit_composition(
        repo.path(),
        text_at(&plan, "snapshot").into(),
        draft,
        false,
        false,
        None
    ))
    .is_err());
    assert_eq!(repo.head(), head);
    assert_eq!(repo.get("note.txt"), "different\n");
}

#[test]
fn composer_snapshot_is_bound_to_secret_review_and_requires_acknowledgement() {
    let repo = Repo::seeded();
    repo.put("local-settings.txt", "API_KEY=synthetic-value-42\n");
    let head = repo.head();
    let plan = composer_plan(&repo, true);
    assert!(!plan["review"]["findings"].as_array().unwrap().is_empty());
    let snapshot = text_at(&plan, "snapshot");
    assert!(block_on(commit_composer::apply_commit_composition(
        repo.path(),
        snapshot.into(),
        drafts(&plan),
        false,
        true,
        None
    ))
    .is_err());
    assert!(block_on(commit_composer::apply_commit_composition(
        repo.path(),
        snapshot.into(),
        drafts(&plan),
        true,
        false,
        None
    ))
    .is_err());
    assert_eq!(repo.head(), head);
    assert!(!plan.to_string().contains("synthetic-value-42"));
}

fn config(strategy: &str, overrides: Value) -> Config {
    let mut data = json!({"strategy":strategy,"primary":"main","development":"develop","feature":"feature/","fix":"fix/","release":"release/","hotfix":"hotfix/","support":"support/","tag":"v","shortBranches":true,"releaseBranches":false});
    for (name, value) in overrides.as_object().unwrap() {
        data[name] = value.clone();
    }
    serde_json::from_value(data).unwrap()
}

fn request(action: &str, name: &str, source: &str) -> Request {
    serde_json::from_value(json!({"action":action,"name":name,"source":source,"cleanup":false}))
        .unwrap()
}

#[test]
fn workflow_validation_rejects_overlapping_prefixes_and_conflicting_primary_branches() {
    for (strategy, values) in [
        ("github", json!({"feature":"work/","fix":"work/urgent/"})),
        ("gitflow", json!({"development":"main"})),
        ("github", json!({"primary":"bad branch"})),
        ("trunk", json!({"tag":"-invalid"})),
    ] {
        assert!(branch_workflow::validate_branch_workflow(config(strategy, values)).is_err());
    }
    assert!(
        branch_workflow::validate_branch_workflow(config("manual", json!({"primary":""}))).is_ok()
    );
}

#[test]
fn branch_workflow_inspection_and_preview_do_not_mutate_before_confirmation() {
    let repo = Repo::seeded();
    let initial = repo.head();
    let settings = || config("github", json!({}));
    let action = || request("feature", "editor", "");
    let inspect = json_of(block_on(branch_workflow::inspect_branch_workflow(repo.path())).unwrap());
    assert_eq!(inspect["current"], "main");
    let plan = json_of(
        block_on(branch_workflow::preview_branch_workflow(
            repo.path(),
            settings(),
            action(),
        ))
        .unwrap(),
    );
    let token = text_at(&plan, "token").to_owned();
    assert!(!plan["steps"].as_array().unwrap().is_empty());
    assert_eq!(repo.git(&["branch", "--show-current"]), "main");
    assert!(block_on(branch_workflow::execute_branch_workflow(
        repo.path(),
        settings(),
        action(),
        "wrong token".into()
    ))
    .is_err());
    let outcome = json_of(
        block_on(branch_workflow::execute_branch_workflow(
            repo.path(),
            settings(),
            action(),
            token,
        ))
        .unwrap(),
    );
    assert_eq!(outcome["status"], "applied");
    assert_eq!(repo.git(&["branch", "--show-current"]), "feature/editor");
    assert_eq!(repo.git(&["rev-parse", "refs/heads/main"]), initial);
}

#[test]
fn trunk_workflow_refuses_topic_branches_when_short_branches_are_disabled() {
    let repo = Repo::seeded();
    let settings = config("trunk", json!({"shortBranches":false}));
    assert!(block_on(branch_workflow::preview_branch_workflow(
        repo.path(),
        settings,
        request("feature", "editor", "")
    ))
    .is_err());
    assert_eq!(repo.git(&["branch", "--list"]).lines().count(), 1);
}

#[test]
fn handoff_refuses_an_old_review_without_moving_local_or_remote_refs() {
    let repo = Repo::seeded();
    let base = repo.head();
    repo.git(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/team/repo.git",
    ]);
    repo.git(&["update-ref", "refs/remotes/origin/main", &base]);
    repo.git(&["switch", "-c", "feature/topic"]);
    repo.put("src/feature.txt", "feature\n");
    let topic = repo.commit("Feature");
    repo.git(&["update-ref", "refs/remotes/origin/feature/topic", &topic]);
    let handoff = || {
        serde_json::from_value(json!({"action":"handoff","name":"","source":"feature/topic","cleanup":false,"remote":"origin"})).unwrap()
    };
    let settings = || config("swamp", json!({}));
    let plan = json_of(
        block_on(branch_workflow::preview_branch_workflow(
            repo.path(),
            settings(),
            handoff(),
        ))
        .unwrap(),
    );
    assert_eq!(plan["handoff"]["source"], "feature/topic");
    assert_eq!(plan["handoff"]["published"], true);
    let token = text_at(&plan, "token");
    block_on(branch_workflow::verify_branch_handoff(
        repo.path(),
        settings(),
        handoff(),
        token.into(),
    ))
    .unwrap();
    repo.put("src/feature.txt", "new local version\n");
    let newer = repo.commit("Move topic after review");
    assert!(block_on(branch_workflow::verify_branch_handoff(
        repo.path(),
        settings(),
        handoff(),
        token.into()
    ))
    .is_err());
    assert_eq!(repo.head(), newer);
    assert_eq!(
        repo.git(&["rev-parse", "refs/remotes/origin/feature/topic"]),
        topic
    );
}

fn pick(sha: &str, action: &str) -> RebaseStep {
    serde_json::from_value(json!({"sha":sha,"action":action})).unwrap()
}

fn edit_confirmation(head: &str, branch: &str) -> Confirmation {
    Confirmation {
        head: head.into(),
        branch: branch.into(),
        message: None,
        acknowledge_published: false,
    }
}

#[test]
fn ordered_pick_plan_is_a_noop_and_invalid_rebase_steps_leave_head_alone() {
    let repo = Repo::seeded();
    let base = repo.head();
    repo.put("a.txt", "a\n");
    let first = repo.commit("First");
    repo.put("b.txt", "b\n");
    let tip = repo.commit("Second");
    let plan = json_of(
        block_on(interactive_rebase::get_interactive_rebase_plan(
            repo.path(),
            base.clone(),
        ))
        .unwrap(),
    );
    let shas: Vec<_> = plan["commits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| text_at(c, "sha"))
        .collect();
    assert_eq!(shas, [first.as_str(), tip.as_str()]);
    let start = |steps| {
        block_on(interactive_rebase::start_interactive_rebase(
            repo.path(),
            base.clone(),
            tip.clone(),
            "main".into(),
            steps,
        ))
    };
    for steps in [
        vec![pick(&first, "pick")],
        vec![pick(&first, "fixup"), pick(&tip, "pick")],
        vec![pick(&first, "reword"), pick(&tip, "pick")],
    ] {
        assert!(start(steps).is_err());
        assert_eq!(repo.head(), tip);
    }
    assert_eq!(
        json_of(start(vec![pick(&first, "pick"), pick(&tip, "pick")]).unwrap()),
        "completed"
    );
    assert_eq!(repo.head(), tip);
}

#[test]
fn rebase_onto_ahead_tip_fast_forwards_when_no_local_commits_need_replay() {
    let repo = Repo::seeded();
    let base = repo.head();
    repo.git(&["switch", "-c", "incoming"]);
    repo.put("incoming.txt", "incoming\n");
    let incoming = repo.commit("Incoming revision");
    repo.git(&["switch", "main"]);
    let plan = json_of(
        block_on(interactive_rebase::get_interactive_rebase_plan(
            repo.path(),
            incoming.clone(),
        ))
        .unwrap(),
    );
    assert_eq!(plan["fastForward"], true);
    assert_eq!(plan["commits"], json!([]));
    let result = block_on(interactive_rebase::start_interactive_rebase(
        repo.path(),
        incoming.clone(),
        base,
        "main".into(),
        vec![],
    ))
    .unwrap();
    assert_eq!(json_of(result), "fastforwarded");
    assert_eq!(repo.head(), incoming);
    assert_eq!(repo.get("incoming.txt"), "incoming\n");
}

#[test]
fn interactive_follow_up_rejects_a_repository_with_no_active_rebase() {
    let repo = Repo::seeded();
    let head = repo.head();
    for action in [FollowUp::Continue, FollowUp::Skip, FollowUp::Abort] {
        let error = block_on(interactive_rebase::interactive_rebase_action(
            repo.path(),
            action,
            None,
            None,
        ))
        .unwrap_err();
        assert!(error.contains("No visual interactive rebase"));
    }
    assert_eq!(repo.head(), head);
}

#[test]
fn interactive_amend_plan_reports_root_parent_and_later_replay_count() {
    let repo = Repo::seeded();
    let root = repo.head();
    assert!(block_on(interactive_rebase::get_interactive_amend_plan(
        repo.path(),
        root.clone(),
        AmendAction::Drop
    ))
    .is_err());
    assert!(block_on(interactive_rebase::get_interactive_amend_plan(
        repo.path(),
        root.clone(),
        AmendAction::Fixup
    ))
    .is_err());
    repo.put("note.txt", "middle\n");
    let second = repo.commit("Middle revision");
    repo.put("note.txt", "latest\n");
    let tip = repo.commit("Latest revision");
    repo.put("draft.txt", "untracked\n");
    let plan = json_of(
        block_on(interactive_rebase::get_interactive_amend_plan(
            repo.path(),
            second.clone(),
            AmendAction::Squash,
        ))
        .unwrap(),
    );
    assert_eq!(plan["target"]["sha"], second);
    assert_eq!(plan["parent"]["sha"], root);
    assert_eq!(plan["head"], tip);
    assert_eq!(plan["replay"], 1);
    assert_eq!(plan["dirty"], true);
}

#[test]
fn amend_start_rejects_a_stale_branch_and_a_missing_squash_message() {
    let repo = Repo::seeded();
    repo.put("note.txt", "edited\n");
    let tip = repo.commit("Edited note");
    let result = block_on(interactive_rebase::start_interactive_amend(
        repo.path(),
        tip.clone(),
        AmendAction::Edit,
        edit_confirmation(&tip, "topic"),
    ))
    .unwrap_err();
    assert!(result.contains("HEAD or branch changed"));
    let result = block_on(interactive_rebase::start_interactive_amend(
        repo.path(),
        tip.clone(),
        AmendAction::Squash,
        edit_confirmation(&tip, "main"),
    ))
    .unwrap_err();
    assert!(result.contains("combined commit"));
    assert_eq!(repo.head(), tip);
}

#[test]
fn amend_requires_explicit_acknowledgement_for_published_history() {
    let repo = Repo::seeded();
    let tip = repo.head();
    repo.git(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/team/repo.git",
    ]);
    repo.git(&["update-ref", "refs/remotes/origin/main", &tip]);
    repo.git(&["branch", "--set-upstream-to=origin/main", "main"]);
    let plan = json_of(
        block_on(interactive_rebase::get_interactive_amend_plan(
            repo.path(),
            tip.clone(),
            AmendAction::Edit,
        ))
        .unwrap(),
    );
    assert_eq!(plan["published"], true);
    let result = block_on(interactive_rebase::start_interactive_amend(
        repo.path(),
        tip.clone(),
        AmendAction::Edit,
        edit_confirmation(&tip, "main"),
    ))
    .unwrap_err();
    assert!(result.contains("rewrite published history"));
    assert_eq!(repo.head(), tip);
}

#[test]
fn lfs_overview_preserves_remote_names_and_rejects_stale_conversion() {
    let repo = Repo::seeded();
    repo.git(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/repo.git",
    ]);
    let overview = json_of(block_on(lfs::get_lfs_overview(repo.path())).unwrap());
    assert_eq!(overview["remotes"], json!(["origin"]));
    assert_eq!(overview["large_files"], json!([]));
    assert!(!text_at(&overview, "snapshot").is_empty());
    let error = block_on(lfs::convert_staged_lfs(
        repo.path(),
        vec!["note.txt".into()],
        "stale".into(),
    ))
    .unwrap_err();
    assert!(error.contains("Staged files changed"));
    assert_eq!(repo.git(&["status", "--porcelain"]), "");
}

#[test]
fn lfs_conversion_rejects_empty_oversized_or_unqualified_selections() {
    let repo = Repo::seeded();
    repo.put("note.txt", "small\n");
    repo.git(&["add", "note.txt"]);
    let overview = json_of(block_on(lfs::get_lfs_overview(repo.path())).unwrap());
    let snapshot = text_at(&overview, "snapshot");
    for selection in [vec![], vec!["note.txt".into(); 101]] {
        assert!(block_on(lfs::convert_staged_lfs(
            repo.path(),
            selection,
            snapshot.into()
        ))
        .unwrap_err()
        .contains("between 1 and 100"));
    }
    let error = block_on(lfs::convert_staged_lfs(
        repo.path(),
        vec!["note.txt".into()],
        snapshot.into(),
    ))
    .unwrap_err();
    assert!(error.contains("oversized staged files"));
    assert_eq!(repo.git(&["show", ":note.txt"]), "small");
}

#[test]
fn lfs_tracking_rules_and_remote_selection_are_validated_before_side_effects() {
    let repo = Repo::seeded();
    for pattern in ["", " *.bin", "!*.bin", "#assets", ".gitattributes"] {
        assert!(
            block_on(lfs::change_lfs_rule(repo.path(), pattern.into(), false))
                .unwrap_err()
                .contains("valid repository-relative")
        );
    }
    assert!(
        block_on(lfs::transfer_lfs(repo.path(), "missing".into(), false))
            .unwrap_err()
            .contains("configured remote")
    );
    assert!(
        block_on(lfs::transfer_lfs(repo.path(), "-invalid".into(), true))
            .unwrap_err()
            .contains("configured remote")
    );
    assert!(!repo.0.path().join(".gitattributes").exists());
}

#[test]
fn lfs_setup_tracking_and_transfer_stop_while_git_has_conflicts() {
    let repo = Repo::seeded();
    repo.start_conflict();
    assert!(block_on(lfs::setup_lfs(repo.path()))
        .unwrap_err()
        .contains("active Git operation"));
    assert!(
        block_on(lfs::change_lfs_rule(repo.path(), "*.bin".into(), false))
            .unwrap_err()
            .contains("active Git operation")
    );
    assert!(
        block_on(lfs::transfer_lfs(repo.path(), "origin".into(), true))
            .unwrap_err()
            .contains("active Git operation")
    );
    assert!(!repo.git(&["ls-files", "-u"]).is_empty());
}

#[test]
fn lfs_status_reads_renames_and_keeps_staged_and_unstaged_rows_separate() {
    let repo = Repo::seeded();
    repo.git(&["mv", "note.txt", "renamed note.txt"]);
    repo.put("renamed note.txt", "worktree change\n");
    fs::remove_file(repo.0.path().join("other.txt")).unwrap();
    repo.put("new file.txt", "new\n");
    let files = lfs_service::status(&repo.path()).unwrap();
    assert!(files
        .iter()
        .any(|file| file.path == "renamed note.txt" && file.status == "renamed" && file.staged));
    assert!(files
        .iter()
        .any(|file| file.path == "renamed note.txt" && file.status == "modified" && !file.staged));
    assert!(files.iter().any(|file| file.path == "other.txt"
        && file.status == "deleted"
        && file.file_size_bytes.is_none()));
    assert!(files.iter().any(|file| file.path == "new file.txt"
        && file.status == "new"
        && file.file_size_bytes == Some(4)));
    assert!(!files.iter().any(|file| file.path == "note.txt"));
}

#[test]
fn local_clone_preserves_files_and_respects_explicit_destination() {
    let repo = Repo::seeded();
    let destination = tempfile::tempdir().unwrap();
    let source = repo.path();
    let mut events = Vec::new();
    let path = GitService::clone_repo_with_progress(
        &source,
        destination.path().to_str().unwrap(),
        false,
        Some(" local clone "),
        None,
        |event| events.push(event),
    )
    .unwrap();
    assert_eq!(
        std::path::Path::new(&path),
        destination.path().join("local clone")
    );
    assert_eq!(
        fs::read_to_string(destination.path().join("local clone/note.txt"))
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        ["base", "keep"]
    );
    assert_eq!(
        GitRepository::git_cli(&path, &["show", "HEAD:note.txt"]).unwrap(),
        "base\nkeep"
    );
    assert_eq!(events[0].phase, "preparing");
    assert_eq!(events[0].destination, path);
    assert!(events.iter().all(|item| item.percent <= 100));
}

#[test]
fn clone_with_trailing_slash_uses_the_repo_name_inside_a_nonempty_parent() {
    let repo = Repo::seeded();
    let destination = tempfile::tempdir().unwrap();
    let parent = destination.path();
    fs::write(parent.join("keep.txt"), "keep me").unwrap();
    let source = std::path::PathBuf::from(repo.path());
    let url = url::Url::from_directory_path(&source).unwrap();
    assert!(url.as_str().ends_with('/'));
    let mut first_event = None;
    let path = GitService::clone_repo_with_progress(
        url.as_str(),
        parent.to_str().unwrap(),
        false,
        None,
        None,
        |event| {
            if first_event.is_none() {
                first_event = Some(event);
            }
        },
    )
    .unwrap();
    assert_eq!(std::path::Path::new(&path), parent.join(source.file_name().unwrap()));
    assert_eq!(fs::read_to_string(parent.join("keep.txt")).unwrap(), "keep me");
    assert_eq!(first_event.unwrap().url, url.as_str());
    assert!(std::path::Path::new(&path).join("note.txt").is_file());
}

#[test]
fn clone_without_a_repository_path_reports_the_input_error_before_progress() {
    let result = GitService::clone_repo_with_progress(
        "https://github.com/",
        "unused",
        false,
        None,
        None,
        |_| panic!("started clone without a repository name"),
    );
    assert!(result.unwrap_err().contains("repository folder from the clone URL"));
}

#[test]
fn clone_rejects_an_invalid_destination_name_before_starting_progress() {
    let repo = Repo::seeded();
    let destination = tempfile::tempdir().unwrap();
    for invalid in [".", "..", "parent/child", "parent\\child"] {
        assert!(GitService::clone_repo_with_progress(
            &repo.path(),
            destination.path().to_str().unwrap(),
            false,
            Some(invalid),
            None,
            |_| panic!("started clone for invalid input")
        )
        .is_err());
    }
    assert_eq!(fs::read_dir(destination.path()).unwrap().count(), 0);
}

#[test]
fn history_search_checks_message_author_short_sha_and_limits() {
    let repo = Repo::seeded();
    repo.put("note.txt", "new\n");
    let head = repo.commit("Document revised indexing");
    for query in ["REVISED INDEX", " workflow test ", &head[..9]] {
        let results = block_on(clone_init::search_commits(
            repo.path(),
            query.into(),
            Some(1),
        ))
        .unwrap();
        assert_eq!(results[0].sha, head);
        assert_eq!(results.len(), 1);
    }
    for query in ["", "co-author:  ", "unrelated term"] {
        assert!(
            block_on(clone_init::search_commits(repo.path(), query.into(), None))
                .unwrap()
                .is_empty()
        );
    }
}

#[test]
fn annotated_tag_reports_commit_target_and_message_with_lightweight_tags() {
    let repo = Repo::seeded();
    let head = repo.head();
    repo.git(&["tag", "light"]);
    repo.git(&["tag", "-a", "annotated", "-m", "Release note"]);
    let values = tags::get_tags(repo.path()).unwrap();
    let annotated = values.iter().find(|tag| tag.name == "annotated").unwrap();
    assert_eq!(annotated.sha, head);
    assert_eq!(
        annotated.message.as_deref().map(str::trim_end),
        Some("Release note")
    );
    assert!(annotated.is_annotated);
    let light = values.iter().find(|tag| tag.name == "light").unwrap();
    assert!(!light.is_annotated);
    assert!(light.message.is_none());
}

#[test]
fn operation_preview_does_not_visualize_stale_or_incompatible_results() {
    let repo = Repo::seeded();
    let base = repo.head();
    repo.put("note.txt", "different\n");
    let head = repo.commit("Changed note");
    assert!(block_on(operation_preview::get_operation_preview(
        repo.path(),
        OperationKind::Merge,
        head.clone(),
        Some(base.clone()),
        None
    ))
    .unwrap()
    .is_none());
    assert!(block_on(operation_preview::get_operation_preview(
        repo.path(),
        OperationKind::Revert,
        head.clone(),
        Some(head.clone()),
        Some(base.clone())
    ))
    .unwrap()
    .is_none());
    let preview = block_on(operation_preview::get_operation_preview(
        repo.path(),
        OperationKind::Revert,
        head.clone(),
        Some(base.clone()),
        Some(base.clone()),
    ))
    .unwrap()
    .unwrap();
    let preview = json_of(preview);
    assert_eq!(preview["result"]["sha"], head);
    assert_eq!(preview["before"]["sha"], base);
    assert_eq!(preview["hasMore"], false);
}

#[test]
fn init_on_a_named_branch_keeps_existing_project_files_unstaged() {
    let project = tempfile::tempdir().unwrap();
    let name = project.path().to_str().unwrap();
    fs::write(project.path().join("existing.txt"), "local file\n").unwrap();
    clone_init::init_repo(name.into(), Some("develop".into())).unwrap();
    let state = block_on(repository::get_repo_info(name.into())).unwrap();
    assert_eq!(state.current_branch, "develop");
    assert!(!state.is_clean);
    assert_eq!(
        GitRepository::git_cli(name, &["ls-tree", "--name-only", "HEAD"]).unwrap(),
        ""
    );
    assert_eq!(
        fs::read_to_string(project.path().join("existing.txt")).unwrap(),
        "local file\n"
    );
}

#[test]
fn initializing_an_unborn_checkout_keeps_the_existing_readme_and_branch() {
    let repo = Repo::unborn();
    repo.put("README.md", "Existing documentation\n");
    repo.put("unrelated.txt", "local\n");
    clone_init::initialize_empty_repo(repo.path()).unwrap();
    let info = block_on(repository::get_repo_info(repo.path())).unwrap();
    assert_eq!(info.current_branch, "main");
    assert_eq!(
        repo.git(&["show", "HEAD:README.md"]),
        "Existing documentation"
    );
    assert_eq!(repo.git(&["status", "--porcelain"]), "?? unrelated.txt");
}

#[test]
fn lost_and_found_excludes_commits_reachable_from_a_tag_or_branch() {
    let repo = Repo::seeded();
    let base = repo.head();
    repo.git(&["switch", "-c", "experiment"]);
    repo.put("experiment.txt", "local experiment\n");
    let experiment = repo.commit("Unreferenced experiment");
    repo.git(&["switch", "main"]);
    assert!(block_on(operations::get_lost_commits(repo.path(), None))
        .unwrap()
        .is_empty());
    repo.git(&["tag", "saved-experiment", &experiment]);
    branches::delete_branch(repo.path(), "experiment".into()).unwrap();
    assert!(block_on(operations::get_lost_commits(repo.path(), Some(1)))
        .unwrap()
        .is_empty());
    operations::delete_tag(repo.path(), "saved-experiment".into()).unwrap();
    let entries = block_on(operations::get_lost_commits(repo.path(), Some(1))).unwrap();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].sha, experiment);
    assert_eq!(entries[0].parent_shas, [base]);
    assert_eq!(entries[0].source, "unreachable");
}

#[test]
fn ghost_mode_refuses_dirty_checkouts_and_leaves_the_base_branch_in_place() {
    let repo = Repo::seeded();
    let head = repo.head();
    repo.put("note.txt", "local edits\n");
    assert!(ghost::start_ghost_branch(repo.path())
        .err()
        .unwrap()
        .contains("clean working tree"));
    assert!(!ghost::get_ghost_branch_state(repo.path()).unwrap().active);
    assert_eq!(repo.git(&["branch", "--show-current"]), "main");
    assert_eq!(repo.head(), head);
    assert_eq!(repo.get("note.txt"), "local edits\n");
}

#[test]
fn discarding_an_active_ghost_branch_returns_to_its_original_tip() {
    let repo = Repo::seeded();
    let head = repo.head();
    let opened = ghost::start_ghost_branch(repo.path()).unwrap();
    assert!(ghost::start_ghost_branch(repo.path()).is_err());
    repo.put("temporary.txt", "temporary\n");
    repo.commit("Temporary history");
    ghost::discard_ghost_branch(repo.path()).unwrap();
    assert_eq!(repo.head(), head);
    assert_eq!(repo.git(&["branch", "--show-current"]), "main");
    assert!(!repo.0.path().join("temporary.txt").exists());
    assert!(!ghost::get_ghost_branch_state(repo.path()).unwrap().active);
    assert_eq!(repo.git(&["branch", "--list", &opened.ghost_branch]), "");
    assert!(ghost::discard_ghost_branch(repo.path()).is_err());
}

#[test]
fn checkout_commit_detaches_head_without_moving_named_branches() {
    let repo = Repo::seeded();
    let original = repo.head();
    repo.put("note.txt", "updated\n");
    let tip = repo.commit("After base");
    operations::checkout_commit(repo.path(), original.clone()).unwrap();
    assert_eq!(repo.head(), original);
    assert_eq!(repo.git(&["rev-parse", "refs/heads/main"]), tip);
    assert_eq!(
        block_on(repository::get_repo_info(repo.path()))
            .unwrap()
            .current_branch,
        "HEAD"
    );
    branches::checkout_branch(repo.path(), "main".into()).unwrap();
    assert_eq!(repo.get("note.txt"), "updated\n");
}

#[test]
fn worktree_history_rejects_invalid_ids_and_respects_offsets_at_end() {
    let repo = Repo::seeded();
    let oldest = repo.head();
    repo.put("note.txt", "latest\n");
    let tip = repo.commit("Latest");
    let page = block_on(worktrees::get_branch_workspace_history(
        repo.path(),
        tip.clone(),
        1,
    ))
    .unwrap();
    assert_eq!(page.len(), 1);
    assert_eq!(page[0].sha, oldest);
    assert!(
        block_on(worktrees::get_branch_workspace_history(repo.path(), tip, 2))
            .unwrap()
            .is_empty()
    );
    assert!(block_on(worktrees::get_branch_workspace_history(
        repo.path(),
        "not a SHA".into(),
        0
    ))
    .is_err());
}

#[test]
fn worktree_open_will_not_track_a_remote_head_alias_or_rebind_an_existing_branch() {
    let repo = Repo::seeded();
    let head = repo.head();
    repo.git(&["branch", "topic"]);
    repo.git(&["update-ref", "refs/remotes/origin/topic", &head]);
    repo.git(&[
        "symbolic-ref",
        "refs/remotes/origin/HEAD",
        "refs/remotes/origin/topic",
    ]);
    assert!(block_on(worktrees::open_branch_workspace(
        repo.path(),
        "refs/remotes/origin/HEAD".into()
    ))
    .err()
    .unwrap()
    .contains("remote's HEAD"));
    assert!(block_on(worktrees::open_branch_workspace(
        repo.path(),
        "refs/remotes/origin/topic".into()
    ))
    .err()
    .unwrap()
    .contains("different upstream"));
    assert_eq!(repo.git(&["branch", "--show-current"]), "main");
}

#[test]
fn rebase_rejects_detached_head_and_mixed_merge_history_without_mutation() {
    let repo = Repo::seeded();
    let base = repo.head();
    repo.git(&["switch", "-c", "topic"]);
    repo.put("topic.txt", "topic\n");
    repo.commit("Topic change");
    repo.git(&["switch", "main"]);
    repo.git(&["merge", "--no-ff", "-m", "Merge topic", "topic"]);
    let tip = repo.head();
    assert!(block_on(interactive_rebase::get_interactive_rebase_plan(
        repo.path(),
        base.clone()
    ))
    .err()
    .unwrap()
    .contains("contains a merge commit"));
    assert!(block_on(interactive_rebase::get_interactive_amend_plan(
        repo.path(),
        tip.clone(),
        AmendAction::Drop
    ))
    .err()
    .unwrap()
    .contains("Merge commits"));
    operations::checkout_commit(repo.path(), tip.clone()).unwrap();
    assert!(block_on(interactive_rebase::get_interactive_rebase_plan(
        repo.path(),
        base
    ))
    .err()
    .unwrap()
    .contains("Check out a local branch"));
    assert_eq!(repo.head(), tip);
}

#[test]
fn remote_tracking_checks_existing_refs_and_reports_ahead_and_behind() {
    let repo = Repo::seeded();
    let base = repo.head();
    repo.git(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/project.git",
    ]);
    repo.git(&["update-ref", "refs/remotes/origin/main", &base]);
    operations::set_upstream(repo.path(), "main".into(), "origin/main".into()).unwrap();
    assert!(operations::check_origin(repo.path()).unwrap());
    repo.put("note.txt", "local\n");
    let local = repo.commit("One local change");
    assert!(operations::set_upstream(repo.path(), "main".into(), "origin/missing".into()).is_err());
    let list = branches::get_branches(repo.path()).unwrap();
    let main = list
        .iter()
        .find(|branch| branch.name == "main" && !branch.is_remote)
        .unwrap();
    assert_eq!((main.ahead, main.behind), (1, 0));
    assert_eq!(repo.head(), local);
}
