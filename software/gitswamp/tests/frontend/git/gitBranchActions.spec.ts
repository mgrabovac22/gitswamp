import { beforeEach, describe, expect, it, vi } from "vitest";
import { createBranchActions } from "@/domain/git/composables/gitBranchActions";
import { createGitState } from "@/domain/git/composables/gitState";
import type { RepoInfo } from "@/types";

const mocks = vi.hoisted(() => ({
  ipc: vi.fn(),
  publish: vi.fn(),
}));

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: mocks.ipc }));
vi.mock("@/shared/notifications/gitOperationPreview", () => ({
  publishOperationPreview: mocks.publish,
}));

function repoInfo(overrides: Partial<RepoInfo> = {}): RepoInfo {
  return {
    path: "/repo",
    name: "repo",
    current_branch: "main",
    is_clean: true,
    head_sha: "head",
    remotes: [],
    operation: null,
    ...overrides,
  } as RepoInfo;
}

function fixture(overrides: Partial<RepoInfo> = {}) {
  const state = createGitState();
  state.repoPath.value = "/repo";
  state.repoInfo.value = repoInfo(overrides);
  const refresh = {
    refreshCommits: vi.fn(async () => {}),
    refreshBranches: vi.fn(async () => {}),
    refreshStatus: vi.fn(async () => {}),
    refreshStashes: vi.fn(async () => {}),
    refreshRepoInfo: vi.fn(async () => {}),
  };
  const toast = {
    success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(),
    action: vi.fn(), loading: vi.fn(() => 5), remove: vi.fn(),
  };
  const actions = createBranchActions(state, refresh, toast as never);
  return { state, refresh, toast, actions };
}

function output(state: ReturnType<typeof createGitState>): string {
  return state.terminalOutput.value.join("\n");
}

const lowRisk = {
  source_ref: "feature", target_ref: "main", inspected_merges: 3,
  risk_level: "low" as const, risk_score: 0, shared_change_count: 1, suspect_count: 0, suspect_files: [],
};

beforeEach(() => {
  mocks.ipc.mockReset();
  mocks.publish.mockReset();
  vi.stubGlobal("confirm", vi.fn(() => true));
  mocks.ipc.mockImplementation(async (name: string) => {
    if (name === "get_repo_info") return repoInfo();
    if (name === "get_merge_preflight_risk") return lowRisk;
    if (name === "create_branch") return "sha-created";
    if (name === "rename_branch") return "renamed";
    if (name === "abort_cherry_pick") return "aborted";
    if (name === "run_git_command") return "merged";
    return "done";
  });
});

describe("checkoutBranch", () => {
  it("returns false without a repository, operation or with conflicts", async () => {
    const empty = fixture();
    empty.state.repoPath.value = "";
    await expect(empty.actions.checkoutBranch("dev")).resolves.toBe(false);
    expect(mocks.ipc).not.toHaveBeenCalled();

    const busy = fixture({ operation: { kind: "merge", message: "paused" } as never });
    await expect(busy.actions.checkoutBranch("dev")).resolves.toBe(false);
    expect(busy.toast.error).toHaveBeenCalledWith(
      "Cannot checkout a branch while merge is in progress. Complete or abort it first.",
    );

    const conflicted = fixture();
    conflicted.state.fileStatuses.value = [{ path: "a", status: "modified", staged: false, conflicted: true } as never];
    await expect(conflicted.actions.checkoutBranch("dev")).resolves.toBe(false);
    expect(conflicted.toast.error).toHaveBeenCalledWith("Cannot checkout branch while conflicts exist. Resolve conflicts first.");
  });

  it("checks out and refreshes everything", async () => {
    const { actions, refresh, toast, state } = fixture();
    await expect(actions.checkoutBranch("dev")).resolves.toBe(true);
    expect(mocks.ipc).toHaveBeenCalledWith("checkout_branch", { path: "/repo", branchName: "dev" });
    expect(refresh.refreshRepoInfo).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith('Checked out branch "dev"');
    expect(toast.remove).toHaveBeenCalledWith(5);
    expect(state.loading.value).toBe(false);
  });

  it("records checkout failures", async () => {
    const { actions, toast, state } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "checkout_branch") throw "dirty";
      return "done";
    });
    await expect(actions.checkoutBranch("dev")).resolves.toBe(false);
    expect(state.error.value).toBe("dirty");
    expect(toast.error).toHaveBeenCalledWith("Checkout branch failed: dirty");
  });
});

describe("createBranch", () => {
  it("returns false without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await expect(actions.createBranch("dev")).resolves.toBe(false);
  });

  it("creates a branch from the current HEAD", async () => {
    const { actions, refresh, toast } = fixture();
    await expect(actions.createBranch("dev")).resolves.toBe(true);
    expect(mocks.ipc).toHaveBeenCalledWith("create_branch", { path: "/repo", name: "dev", startPoint: null });
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith('Branch "dev" created');
    expect(mocks.publish).toHaveBeenCalledWith({
      kind: "branch-created", repoPath: "/repo", target: "dev", sourceSha: "sha-created",
    });
  });

  it("creates a branch at a start point and omits the preview when the repo changed", async () => {
    const { actions, state, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "create_branch") {
        state.repoPath.value = "/other";
        return "sha";
      }
      return "done";
    });
    await actions.createBranch("dev", "abc123");
    expect(toast.success).toHaveBeenCalledWith('Branch "dev" created at selected commit');
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("records create failures", async () => {
    const { actions, toast, state } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "create_branch") throw "exists";
      return "done";
    });
    await expect(actions.createBranch("dev")).resolves.toBe(false);
    expect(state.error.value).toBe("exists");
    expect(toast.error).toHaveBeenCalledWith("Create branch failed: exists");
  });
});

describe("deleteBranch", () => {
  it("returns false without a repository or for the current branch", async () => {
    const empty = fixture();
    empty.state.repoPath.value = "";
    await expect(empty.actions.deleteBranch("dev")).resolves.toBe(false);

    const { actions, toast } = fixture();
    await expect(actions.deleteBranch("main")).resolves.toBe(false);
    expect(toast.warning).toHaveBeenCalledWith('Cannot delete the current branch "main". Check out another branch first.');
    await expect(actions.deleteBranch("refs/heads/main")).resolves.toBe(false);
  });

  it("deletes a branch and publishes a preview", async () => {
    const { actions, refresh, toast } = fixture();
    await expect(actions.deleteBranch("feature/x")).resolves.toBe(true);
    expect(mocks.ipc).toHaveBeenCalledWith("delete_branch", { path: "/repo", name: "feature/x" });
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith('Deleted branch "feature/x"');
    expect(mocks.publish).toHaveBeenCalledWith({ kind: "branch-deleted", repoPath: "/repo", target: "feature/x" });
  });

  it("records delete failures", async () => {
    const { actions, toast, state } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "delete_branch") throw "cannot delete";
      return "done";
    });
    await expect(actions.deleteBranch("feature")).resolves.toBe(false);
    expect(state.error.value).toBe("cannot delete");
    expect(toast.error).toHaveBeenCalledWith("Delete branch failed: cannot delete");
  });
});

describe("renameBranch", () => {
  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.renameBranch("old", "new");
    expect(mocks.ipc).not.toHaveBeenCalled();
  });

  it("renames and publishes a preview", async () => {
    const { actions, state, refresh } = fixture();
    await actions.renameBranch("old", "new");
    expect(mocks.ipc).toHaveBeenCalledWith("rename_branch", { path: "/repo", oldName: "old", newName: "new" });
    expect(output(state)).toContain("$ git branch -m old new\nrenamed");
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(mocks.publish).toHaveBeenCalledWith({
      kind: "branch-renamed", repoPath: "/repo", target: "new", previousName: "old",
    });
  });

  it("prints a fallback and skips the preview for an identical name", async () => {
    const { actions, state } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "rename_branch") return "";
      if (name === "get_repo_info") return repoInfo();
      return "done";
    });
    await actions.renameBranch("same", "same");
    expect(output(state)).toContain("(done)");
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("records rename failures", async () => {
    const { actions, state } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "rename_branch") throw "bad name";
      return "done";
    });
    await actions.renameBranch("old", "new");
    expect(state.error.value).toBe("bad name");
    expect(output(state)).toContain("$ git branch -m\nError: bad name");
  });
});

describe("mergeBranchIntoCurrent", () => {
  it("returns false without a repository, an operation or a target", async () => {
    const empty = fixture();
    empty.state.repoPath.value = "";
    await expect(empty.actions.mergeBranchIntoCurrent("dev")).resolves.toBe(false);

    const busy = fixture({ operation: { kind: "rebase", message: "paused" } as never });
    await expect(busy.actions.mergeBranchIntoCurrent("dev")).resolves.toBe(false);
    expect(busy.toast.error).toHaveBeenCalledWith("Cannot start a merge while rebase is already in progress.");

    const noBranch = fixture({ current_branch: "" });
    await expect(noBranch.actions.mergeBranchIntoCurrent("dev")).resolves.toBe(false);
    expect(noBranch.toast.error).toHaveBeenCalledWith("No active branch to merge into.");
  });

  it("merges into the current branch without a preflight warning", async () => {
    const { actions, refresh, toast, state } = fixture();
    await expect(actions.mergeBranchIntoCurrent("dev")).resolves.toBe(true);
    expect(mocks.ipc).toHaveBeenCalledWith("run_git_command", {
      path: "/repo", args: ["merge", "--no-ff", "--no-edit", "refs/heads/dev"],
    });
    expect(output(state)).toContain("$ git merge --no-ff --no-edit dev");
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("Merged dev into main");
  });

  it("checks out the target branch and uses the remote ref", async () => {
    const { actions } = fixture();
    await actions.mergeBranchIntoCurrent("dev", true, "release");
    expect(mocks.ipc).toHaveBeenCalledWith("checkout_branch", { path: "/repo", branchName: "release" });
    expect(mocks.ipc).toHaveBeenCalledWith("get_merge_preflight_risk", {
      path: "/repo", sourceBranch: "dev", sourceRemote: true, targetBranch: "release", maxCount: 500, lookbackMonths: 6,
    });
    expect(mocks.ipc).toHaveBeenCalledWith("run_git_command", {
      path: "/repo", args: ["merge", "--no-ff", "--no-edit", "refs/remotes/origin/dev"],
    });
  });

  it("asks for confirmation when the preflight flags risk", async () => {
    const { actions, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "get_merge_preflight_risk") {
        return {
          ...lowRisk, risk_level: "high", suspect_count: 2,
          suspect_files: [{ path: "a.ts" }, { path: "b.ts" }],
        };
      }
      if (name === "get_repo_info") return repoInfo();
      if (name === "run_git_command") return "merged";
      return "done";
    });
    await actions.mergeBranchIntoCurrent("dev");
    expect(globalThis.confirm).toHaveBeenCalledWith(expect.stringContaining("Merge pre-check flagged HIGH risk"));
    expect(toast.warning).toHaveBeenCalledWith("Proceeding with high merge risk (2 suspect files).");
  });

  it("cancels the merge when the confirmation is declined", async () => {
    const { actions, toast } = fixture();
    vi.stubGlobal("confirm", vi.fn(() => false));
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "get_merge_preflight_risk") {
        return { ...lowRisk, risk_level: "critical", suspect_count: 1, suspect_files: [{ path: "a.ts" }] };
      }
      return "done";
    });
    await expect(actions.mergeBranchIntoCurrent("dev")).resolves.toBe(false);
    expect(toast.info).toHaveBeenCalledWith("Merge cancelled after risk pre-check.");
    expect(mocks.ipc).not.toHaveBeenCalledWith("run_git_command", expect.anything());
  });

  it("reports low-risk suspects", async () => {
    const { actions, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "get_merge_preflight_risk") {
        return { ...lowRisk, suspect_count: 3, suspect_files: [{ path: "a.ts" }] };
      }
      if (name === "get_repo_info") return repoInfo();
      if (name === "run_git_command") return "merged";
      return "done";
    });
    await actions.mergeBranchIntoCurrent("dev");
    expect(toast.info).toHaveBeenCalledWith("Pre-check: 3 suspect files detected for this merge path.");
  });

  it("swallows preflight failures", async () => {
    const { actions, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "get_merge_preflight_risk") throw "no preflight";
      if (name === "get_repo_info") return repoInfo();
      if (name === "run_git_command") return "merged";
      return "done";
    });
    await expect(actions.mergeBranchIntoCurrent("dev")).resolves.toBe(true);
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("records merge failures but stays silent when a merge conflict is recorded", async () => {
    const { actions, state, toast, refresh } = fixture();
    refresh.refreshRepoInfo.mockImplementation(async () => {
      state.repoInfo.value = repoInfo({ operation: { kind: "merge", message: "paused" } as never });
    });
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "get_merge_preflight_risk") return lowRisk;
      if (name === "run_git_command") throw "CONFLICT";
      if (name === "get_repo_info") return repoInfo({ operation: { kind: "merge", message: "paused" } as never });
      return "done";
    });
    await expect(actions.mergeBranchIntoCurrent("dev")).resolves.toBe(false);
    expect(state.error.value).toBe("CONFLICT");
    expect(toast.error).not.toHaveBeenCalledWith(expect.stringContaining("Merge failed"));
    expect(toast.remove).toHaveBeenCalledWith(5);
  });

  it("reports generic merge failures without an operation", async () => {
    const { actions, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "get_merge_preflight_risk") return lowRisk;
      if (name === "run_git_command") throw "boom";
      if (name === "get_repo_info") return repoInfo();
      return "done";
    });
    await actions.mergeBranchIntoCurrent("dev");
    expect(toast.error).toHaveBeenCalledWith("Merge failed: boom");
  });
});

describe("abortMerge", () => {
  it("returns false without a repository or merge", async () => {
    const empty = fixture();
    empty.state.repoPath.value = "";
    await expect(empty.actions.abortMerge()).resolves.toBe(false);
    const idle = fixture();
    await expect(idle.actions.abortMerge()).resolves.toBe(false);
    expect(idle.toast.info).toHaveBeenCalledWith("No merge is currently in progress.");
  });

  it("aborts a merge and restores stashes", async () => {
    const { actions, refresh, toast, state } = fixture({ operation: { kind: "merge", message: "paused" } as never });
    await expect(actions.abortMerge()).resolves.toBe(true);
    expect(mocks.ipc).toHaveBeenCalledWith("abort_merge", { path: "/repo", restorePullSafetyStash: true });
    expect(output(state)).toContain("$ git merge --abort\ndone");
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("Merge aborted. Pre-pull local changes were restored when available.");
  });

  it("supports a plain abort and records failures", async () => {
    const { actions, toast } = fixture({ operation: { kind: "merge", message: "paused" } as never });
    await actions.abortMerge(false);
    expect(toast.success).toHaveBeenCalledWith("Merge aborted.");

    mocks.ipc.mockImplementation(async (name) => {
      if (name === "abort_merge") throw "cannot abort";
      return "done";
    });
    await expect(actions.abortMerge()).resolves.toBe(false);
    expect(toast.error).toHaveBeenCalledWith("Abort merge failed: cannot abort");
    expect(toast.remove).toHaveBeenCalledWith(5);
  });
});

describe("abortCherryPick", () => {
  it("returns false without a repository, while busy, or without a cherry-pick", async () => {
    const empty = fixture();
    empty.state.repoPath.value = "";
    await expect(empty.actions.abortCherryPick()).resolves.toBe(false);

    const busy = fixture({ operation: { kind: "cherry-pick", message: "paused" } as never });
    busy.state.loading.value = true;
    await expect(busy.actions.abortCherryPick()).resolves.toBe(false);

    const idle = fixture();
    await expect(idle.actions.abortCherryPick()).resolves.toBe(false);
    expect(idle.toast.info).toHaveBeenCalledWith("No cherry-pick is currently in progress.");
  });

  it("aborts and reports failures", async () => {
    const { actions, refresh, toast, state } = fixture({ operation: { kind: "cherry-pick", message: "paused" } as never });
    await expect(actions.abortCherryPick()).resolves.toBe(true);
    expect(output(state)).toContain("$ git cherry-pick --abort\naborted");
    expect(refresh.refreshRepoInfo).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("Cherry-pick aborted.");

    mocks.ipc.mockImplementation(async (name) => {
      if (name === "abort_cherry_pick") throw "nope";
      return "done";
    });
    await expect(actions.abortCherryPick()).resolves.toBe(false);
    expect(toast.error).toHaveBeenCalledWith("Abort cherry-pick failed: nope");
  });
});

describe("rebaseBranchOnto", () => {
  it("validates the source and target", async () => {
    const empty = fixture();
    empty.state.repoPath.value = "";
    await expect(empty.actions.rebaseBranchOnto("dev")).resolves.toBe("error");

    const noSource = fixture();
    await expect(noSource.actions.rebaseBranchOnto("  ")).resolves.toBe("error");
    expect(noSource.toast.error).toHaveBeenCalledWith("No source branch to rebase.");

    const noTarget = fixture({ current_branch: "" });
    await expect(noTarget.actions.rebaseBranchOnto("dev")).resolves.toBe("error");
    expect(noTarget.toast.error).toHaveBeenCalledWith("No target branch to rebase onto.");

    const same = fixture();
    await expect(same.actions.rebaseBranchOnto("main")).resolves.toBe("error");
    expect(same.toast.info).toHaveBeenCalledWith("Source and target branches are the same.");
  });

  it("rebases onto the current branch", async () => {
    const { actions, refresh, toast, state } = fixture();
    await expect(actions.rebaseBranchOnto("dev")).resolves.toBe("ok");
    expect(mocks.ipc).toHaveBeenCalledWith("rebase_branch_onto", {
      path: "/repo", sourceBranch: "dev", sourceRemote: false, targetBranch: "main",
    });
    expect(output(state)).toContain("$ git rebase main");
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("Rebased dev onto main");
  });

  it("detects conflicts from strings, objects and marker text", async () => {
    const cases: unknown[] = [
      "REBASE_CONFLICT: files",
      { message: "rebase conflict detected" },
      new Error("A rebase conflict occurred"),
    ];
    for (const failure of cases) {
      const { actions, toast } = fixture();
      mocks.ipc.mockImplementation(async (name) => {
        if (name === "rebase_branch_onto") throw failure;
        if (name === "get_repo_info") return repoInfo();
        return "done";
      });
      await expect(actions.rebaseBranchOnto("dev")).resolves.toBe("conflict");
      expect(toast.warning).toHaveBeenCalledWith("Rebase paused due to conflicts. Resolve files, then Continue/Skip/Abort.");
    }
  });

  it("reports non-conflict failures", async () => {
    const { actions, toast, state } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "rebase_branch_onto") throw 42;
      if (name === "get_repo_info") return repoInfo();
      return "done";
    });
    await expect(actions.rebaseBranchOnto("dev", true)).resolves.toBe("error");
    expect(state.error.value).toBe("42");
    expect(toast.error).toHaveBeenCalledWith("Rebase failed: 42");
    expect(toast.remove).toHaveBeenCalledWith(5);
  });
});

describe("rebase follow-up actions", () => {
  it("continue, skip and abort delegate with the right command", async () => {
    const { actions, toast } = fixture();
    await expect(actions.rebaseContinue()).resolves.toBe("ok");
    expect(mocks.ipc).toHaveBeenCalledWith("rebase_continue", { path: "/repo" });
    expect(toast.success).toHaveBeenCalledWith("done");

    await expect(actions.rebaseSkip()).resolves.toBe("ok");
    expect(mocks.ipc).toHaveBeenCalledWith("rebase_skip", { path: "/repo" });

    await expect(actions.rebaseAbort()).resolves.toBe("ok");
    expect(mocks.ipc).toHaveBeenCalledWith("rebase_abort", { path: "/repo" });
  });

  it("uses the provided result text or the title", async () => {
    const { actions, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "rebase_continue") return "";
      if (name === "get_repo_info") return repoInfo();
      return "done";
    });
    await actions.rebaseContinue();
    expect(toast.success).toHaveBeenCalledWith("Rebase continue");
  });

  it("returns error without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await expect(actions.rebaseContinue()).resolves.toBe("error");
  });

  it("maps conflicts and failures for follow-up commands", async () => {
    const conflict = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "rebase_skip") throw "rebase conflict";
      if (name === "get_repo_info") return repoInfo();
      return "done";
    });
    await expect(conflict.actions.rebaseSkip()).resolves.toBe("conflict");
    expect(conflict.toast.warning).toHaveBeenCalledWith("Rebase still has conflicts. Resolve files, then Continue/Skip/Abort.");

    const failure = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "rebase_abort") throw "fatal";
      if (name === "get_repo_info") return repoInfo();
      return "done";
    });
    await expect(failure.actions.rebaseAbort()).resolves.toBe("error");
    expect(failure.toast.error).toHaveBeenCalledWith("Rebase abort failed: fatal");
    expect(failure.toast.remove).toHaveBeenCalledWith(5);
  });
});
