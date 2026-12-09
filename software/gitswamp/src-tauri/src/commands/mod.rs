pub mod appdata;
pub mod branch_workflow;
pub mod branches;
pub mod clone_init;
pub mod commit_composer;
pub mod commit_files;
pub mod commits;
pub mod conflicts;
pub mod credentials;
pub mod diff;
pub mod ghost;
pub mod http;
pub mod interactive_rebase;
pub mod lfs;
pub mod logs;
pub mod operation_preview;
pub mod patches;
pub mod operations;
pub mod repository;
pub mod stash;
pub mod remote_tracking;
pub mod status;
pub mod tags;
pub mod updates;
pub mod worktrees;

#[cfg(test)]
#[path = "../../../tests/rust/unit/commands/workflow_tests.rs"]
mod workflow_tests;
