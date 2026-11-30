import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBranchActions } from "@/domain/git/composables/gitBranchActions";
import { createHistoryActions } from "@/domain/git/composables/gitHistoryActions";
import { createRemoteActions } from "@/domain/git/composables/gitRemoteActions";
import { createGitState } from "@/domain/git/composables/gitState";
import { callTauri } from "@/domain/git/composables/gitCall";
import type { useToast } from "@/shared/notifications/useToast";
import type { CommitInfo, MergeRiskPreflight, RepoInfo } from "@/types";

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: vi.fn() }));
const ipc = vi.mocked(callTauri);
const path = "/sources/merge";
const sha = "a".repeat(40);
const after = "b".repeat(40);
const remote = { name: "origin", url: "https://github.com/example/repo.git", provider: "github" } as const;
const base: RepoInfo = { path, name: "merge", current_branch: "main", head_sha: sha, remotes: [remote], operation: null, is_clean: true };

function fixture() {
  const state = createGitState();
  state.repoPath.value = path;
  state.repoInfo.value = { ...base };
  state.githubToken.value = "test-token";
  const noop = () => vi.fn(async () => {});
  const refresh = { refreshCommits: noop(), refreshStatus: noop(), refreshBranches: noop(), refreshStashes: noop(), refreshRepoInfo: noop(), refreshTags: noop() };
  const toast = {
    info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn(), action: vi.fn(), loading: vi.fn(() => 42), remove: vi.fn(),
  };
  const service = toast as unknown as ReturnType<typeof useToast>;
  return {
    state, refresh, toast,
    branches: createBranchActions(state, refresh, service),
    history: createHistoryActions(state, refresh, service),
    remotes: createRemoteActions(state, refresh, service),
  };
}

beforeEach(() => {
  ipc.mockReset();
  localStorage.clear();
  ipc.mockImplementation(async name => (
    name === "get_repo_info" ? { ...base, head_sha: after } : "done"
  ) as never);
});

describe("Branch mutating operations", () => {
  it("blocks checking out or deleting the wrong branch while an operation is in progress", async () => {
    const { branches, state, toast } = fixture();
    state.repoInfo.value = { ...base, operation: { kind: "cherry-pick", message: "Conflict" } };
    expect(await branches.checkoutBranch("review")).toBe(false);
    expect(await branches.deleteBranch("refs/heads/main")).toBe(false);
    expect(ipc).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("cherry-pick"));
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining("current branch"));
  });

  it("escapes branch name ambiguity by passing an explicit remote ref to merge", async () => {
    const { branches, refresh } = fixture();
    ipc.mockImplementation(async name => (name === "get_merge_preflight_risk" ? null
      : name === "get_repo_info" ? { ...base, current_branch: "develop" } : "merged") as never);
    expect(await branches.mergeBranchIntoCurrent("topic", true, "develop")).toBe(true);
    expect(ipc.mock.calls.slice(0, 3)).toEqual([
      ["get_merge_preflight_risk", { path, sourceBranch: "topic", sourceRemote: true, targetBranch: "develop", maxCount: 500, lookbackMonths: 6 }],
      ["checkout_branch", { path, branchName: "develop" }],
      ["run_git_command", { path, args: ["merge", "--no-ff", "--no-edit", "refs/remotes/origin/topic"] }],
    ]);
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
  });

  it("interrupts a risky merge before checkout when the confirmation is declined", async () => {
    const { branches, toast } = fixture();
    const report: MergeRiskPreflight = {
      source_ref: "topic", target_ref: "main", risk_level: "high", risk_score: 83,
      inspected_merges: 5, shared_change_count: 2, suspect_count: 1,
      suspect_files: [{ path: "shared.ts", score: 83, merge_touches: 6, conflict_mentions: 4, collision_index: 4 }],
    };
    ipc.mockResolvedValueOnce(report);
    const confirm = vi.spyOn(globalThis, "confirm").mockReturnValue(false);
    try {
      expect(await branches.mergeBranchIntoCurrent("topic")).toBe(false);
      expect(confirm).toHaveBeenCalledWith(expect.stringContaining("shared.ts"));
      expect(ipc.mock.calls.map(([name]) => name)).toEqual(["get_merge_preflight_risk"]);
      expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("cancelled"));
    } finally {
      confirm.mockRestore();
    }
  });

  it.each([
    ["merge", "abort_merge", "abortMerge"],
    ["cherry-pick", "abort_cherry_pick", "abortCherryPick"],
  ] as const)("aborts an active %s and releases the loading state", async (kind, command, action) => {
    const { branches, state, refresh, toast } = fixture();
    state.repoInfo.value = { ...base, operation: { kind, message: "Paused" } };
    expect(await branches[action]()).toBe(true);
    expect(ipc).toHaveBeenCalledWith(command, kind === "merge" ? { path, restorePullSafetyStash: true } : { path });
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshRepoInfo).toHaveBeenCalledOnce();
    expect(state.loading.value).toBe(false);
    expect(toast.remove).toHaveBeenCalledWith(42);
  });

  it("classifies a paused rebase separately and supports continuing its exact repository", async () => {
    const { branches, state, toast } = fixture();
    ipc.mockRejectedValueOnce("REBASE_CONFLICT: shared.ts");
    expect(await branches.rebaseBranchOnto("topic", true, "main")).toBe("conflict");
    expect(ipc).toHaveBeenCalledWith("rebase_branch_onto", { path, sourceBranch: "topic", sourceRemote: true, targetBranch: "main" });
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining("paused"));
    expect(await branches.rebaseContinue()).toBe("ok");
    expect(await branches.rebaseSkip()).toBe("ok");
    expect(await branches.rebaseAbort()).toBe("ok");
    expect(state.loading.value).toBe(false);
  });

  it("keeps the repository usable after checkout failure and refreshes on rename/delete success", async () => {
    const { branches, state, refresh } = fixture();
    ipc.mockRejectedValueOnce("Working changes would be overwritten");
    expect(await branches.checkoutBranch("topic")).toBe(false);
    expect(state.error.value).toContain("Working changes");
    expect(state.loading.value).toBe(false);
    await branches.renameBranch("topic", "ready");
    expect(await branches.deleteBranch("ready")).toBe(true);
    expect(ipc).toHaveBeenCalledWith("rename_branch", { path, oldName: "topic", newName: "ready" });
    expect(ipc).toHaveBeenCalledWith("delete_branch", { path, name: "ready" });
    expect(refresh.refreshBranches).toHaveBeenCalledTimes(2);
  });
});

describe("History mutations", () => {
  it("refreshes conflicted cherry-pick state even when Git pauses the operation", async () => {
    const { history, refresh, state, toast } = fixture();
    ipc.mockRejectedValueOnce("Resolve conflicts to continue");
    ipc.mockResolvedValueOnce({ ...base, operation: { kind: "cherry-pick", message: "Conflict" } });
    await history.cherryPick(after);
    expect(ipc).toHaveBeenCalledWith("cherry_pick", { path, sha: after });
    expect(state.repositoryOperation.value?.kind).toBe("cherry-pick");
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(state.loading.value).toBe(false);
    expect(toast.warning).toHaveBeenCalledWith(expect.stringContaining("Cherry-pick stopped"));
    await history.cherryPick(after);
    expect(ipc).toHaveBeenCalledTimes(2);
  });

  it("refreshes files after reverting and resets only with the requested mode", async () => {
    const { history, refresh, state } = fixture();
    ipc.mockResolvedValueOnce({ message: "Reverted", sha: after });
    await history.revertCommit(sha);
    expect(ipc).toHaveBeenCalledWith("revert_commit", { path, sha });
    ipc.mockResolvedValueOnce({ message: "Reset", previousSha: sha });
    await history.resetToCommit(after, "soft");
    expect(ipc).toHaveBeenCalledWith("reset_to_commit", { path, sha: after, mode: "soft", visualise: false });
    expect(state.repoInfo.value?.head_sha).toBe(after);
    expect(refresh.refreshStatus).toHaveBeenCalledTimes(2);
  });

  it("refreshes tag refs for lightweight/annotated creation and deletion", async () => {
    const { history, refresh } = fixture();
    await history.createTagAt("review", sha);
    await history.createAnnotatedTag("v1.0.0", after, "Approved");
    await history.deleteTag("review");
    expect(ipc.mock.calls).toEqual([
      ["create_tag_at", { name: "review", sha, path }],
      ["create_annotated_tag", { name: "v1.0.0", message: "Approved", sha: after, path }],
      ["delete_tag", { name: "review", path }],
    ]);
    expect(refresh.refreshTags).toHaveBeenCalledTimes(3);
  });

  it("selects the rewritten branch tip and fetches its files after updating the commit message", async () => {
    const { history, state } = fixture();
    const rewritten: CommitInfo = {
      sha: after, short_sha: "bbbbbbb", refs: ["main"], parent_shas: [sha], author_name: "Ana",
      author_email: "ana@example.invalid", time_ago: "now", timestamp: 1700000000, message: "Rewritten title",
    };
    state.commits.value = [rewritten];
    const files = [{ path: "file.ts", additions: 1, deletions: 0, status: "added" }];
    ipc.mockImplementation(async name => (name === "get_repo_info" ? { ...base, head_sha: after } : name === "get_commit_files" ? files : "done") as never);
    await history.editCommitMessage(sha, "Rewritten title");
    expect(ipc).toHaveBeenCalledWith("edit_commit_message", { path, sha, newMessage: "Rewritten title" });
    expect(ipc).toHaveBeenLastCalledWith("get_commit_files", { path, sha: after });
    expect(state.selectedCommit.value?.sha).toBe(after);
    expect(state.selectedCommitFiles.value).toEqual(files);
  });
});

describe("Remote transport workflow", () => {
  it.each([
    ["WORKTREE_DIRTY:", "worktree-dirty", false],
    ["PULL_FAILED_STASH_RETAINED:", "operation-stash-retained", true],
    ["PULL_SUCCEEDED_STASH_RESTORE_FAILED:", "stash-restore-failed", true],
    ["authentication failed", "error", false],
  ] as const)("classifies %s without an automatic destructive retry", async (error, outcome, refreshStash) => {
    const { remotes, refresh, state } = fixture();
    ipc.mockRejectedValueOnce(error);
    expect(await remotes.pull()).toBe(outcome);
    expect(ipc).toHaveBeenCalledExactlyOnceWith("pull", { path, autoStash: false, token: "test-token" });
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshStashes).toHaveBeenCalledTimes(refreshStash ? 1 : 0);
    expect(state.loading.value).toBe(false);
  });

  it("pulls with a safety stash only when requested and never includes credentials in the terminal", async () => {
    const { remotes, state } = fixture();
    ipc.mockResolvedValueOnce("Already up to date.");
    expect(await remotes.pull(true)).toBe("success");
    expect(ipc).toHaveBeenCalledWith("pull", { path, autoStash: true, token: "test-token" });
    expect(state.terminalOutput.value.join("\n")).not.toContain("test-token");
  });

  it("prompts about non-fast-forward before force-push and never runs it on cancellation", async () => {
    const { remotes, toast } = fixture();
    ipc.mockRejectedValueOnce("failed to push some refs: non-fast-forward (fetch first)");
    await remotes.push();
    const call = toast.action.mock.calls[0] as [string, string, { label: string; onClick: () => void }[]];
    expect(call[1]).toContain("Force push");
    call[2].find(action => action.label === "Cancel")!.onClick();
    expect(ipc.mock.calls.map(([name]) => name)).toEqual(["push"]);
  });

  it("distinguishes a missing remote and refreshes refs for upstream changes", async () => {
    const { remotes, state, refresh } = fixture();
    ipc.mockRejectedValueOnce("No remote 'origin'");
    await remotes.push();
    expect(state.error.value).toBe("NO_ORIGIN");
    await remotes.setUpstream("topic", "origin/topic");
    expect(ipc).toHaveBeenCalledWith("set_upstream", { path, branch: "topic", remoteBranch: "origin/topic" });
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    ipc.mockResolvedValueOnce(true);
    expect(await remotes.checkOriginExists()).toBe(true);
  });
});
