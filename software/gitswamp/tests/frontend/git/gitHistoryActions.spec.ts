import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHistoryActions } from "@/domain/git/composables/gitHistoryActions";
import { createGitState } from "@/domain/git/composables/gitState";
import type { CommitInfo, RepoInfo } from "@/types";

const mocks = vi.hoisted(() => ({
  ipc: vi.fn(),
  visualise: vi.fn(() => true),
  publish: vi.fn(),
}));

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: mocks.ipc }));
vi.mock("@/shared/config/visualiseOperationsPreferences", () => ({
  visualiseOperationsEnabled: mocks.visualise,
}));
vi.mock("@/shared/notifications/gitOperationPreview", () => ({
  publishOperationPreview: mocks.publish,
}));

function repoInfo(overrides: Partial<RepoInfo> = {}): RepoInfo {
  return {
    path: "/repo",
    name: "repo",
    current_branch: "main",
    is_clean: true,
    head_sha: "abcdef123456",
    remotes: [],
    operation: null,
    ...overrides,
  } as RepoInfo;
}

function commit(sha: string, refs: string[] = []): CommitInfo {
  return { sha, message: `commit ${sha}`, author: "a", date: "2024-01-01", refs } as unknown as CommitInfo;
}

function fixture(infoOverrides: Partial<RepoInfo> = {}) {
  const state = createGitState();
  state.repoPath.value = "/repo";
  state.repoInfo.value = repoInfo(infoOverrides);
  const refresh = {
    refreshCommits: vi.fn(async () => {}),
    refreshStatus: vi.fn(async () => {}),
    refreshBranches: vi.fn(async () => {}),
    refreshTags: vi.fn(async () => {}),
  };
  const toast = {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    action: vi.fn(),
    loading: vi.fn(() => 7),
    remove: vi.fn(),
  };
  const actions = createHistoryActions(state, refresh, toast as never);
  return { state, refresh, toast, actions };
}

function output(state: ReturnType<typeof createGitState>): string {
  return state.terminalOutput.value.join("\n");
}

beforeEach(() => {
  mocks.ipc.mockReset();
  mocks.visualise.mockReset();
  mocks.visualise.mockReturnValue(true);
  mocks.publish.mockReset();
  mocks.ipc.mockImplementation(async (name: string) => {
    if (name === "get_repo_info") return repoInfo();
    if (name === "cherry_pick" || name === "revert_commit") return { message: "ok", sha: "abcdef123456" };
    if (name === "reset_to_commit") return { message: "reset ok", previousSha: "0000000" };
    if (name === "get_commit_files") return [];
    return "done";
  });
});

describe("cherryPick", () => {
  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.cherryPick("abcdef123456");
    expect(mocks.ipc).not.toHaveBeenCalled();
  });

  it("refuses while another operation is active", async () => {
    const { actions, toast } = fixture({ operation: { kind: "merge", message: "paused" } as never });
    await actions.cherryPick("abcdef123456");
    expect(toast.warning).toHaveBeenCalledWith("Complete or abort the active merge first.");
    expect(mocks.ipc).not.toHaveBeenCalled();
  });

  it("refuses while conflicts exist", async () => {
    const { actions, state, toast } = fixture();
    state.fileStatuses.value = [{ path: "a", status: "modified", staged: false, conflicted: true } as never];
    await actions.cherryPick("abcdef123456");
    expect(toast.error).toHaveBeenCalledWith("Cannot cherry-pick while conflicts exist. Resolve conflicts first.");
  });

  it("cherry-picks, refreshes and publishes a preview when the new HEAD matches", async () => {
    const { actions, state, refresh, toast } = fixture();
    await actions.cherryPick("1234567890ab");
    expect(mocks.ipc).toHaveBeenCalledWith("cherry_pick", { path: "/repo", sha: "1234567890ab" });
    expect(output(state)).toContain("$ git cherry-pick 1234567");
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(state.loading.value).toBe(false);
    expect(toast.remove).toHaveBeenCalledWith(7);
    expect(mocks.publish).toHaveBeenCalledWith(expect.objectContaining({
      kind: "cherry-pick",
      repoPath: "/repo",
      source: "1234567",
      target: "main",
      resultSha: "abcdef123456",
    }));
  });

  it("does not publish a preview when the result sha is not HEAD", async () => {
    const { actions } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "get_repo_info") return repoInfo({ head_sha: "other" });
      if (name === "cherry_pick") return { message: "ok", sha: "abcdef123456" };
      return "done";
    });
    await actions.cherryPick("abcdef123456");
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("records cherry-pick failures and still refreshes", async () => {
    const { actions, state, refresh, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "cherry_pick") throw "conflict";
      if (name === "get_repo_info") return repoInfo();
      return "done";
    });
    await actions.cherryPick("abcdef123456");
    expect(state.error.value).toBe("conflict");
    expect(output(state)).toContain("Error: conflict");
    expect(toast.warning).toHaveBeenCalledWith("Cherry-pick stopped: conflict");
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
  });

  it("reports refresh failures separately", async () => {
    const { actions, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "get_repo_info") throw "no info";
      if (name === "cherry_pick") return { message: "ok", sha: "abcdef123456" };
      return "done";
    });
    await actions.cherryPick("abcdef123456");
    expect(toast.error).toHaveBeenCalledWith("Could not refresh cherry-pick state: no info");
  });
});

describe("revertCommit", () => {
  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.revertCommit("abcdef123456");
    expect(mocks.ipc).not.toHaveBeenCalled();
  });

  it("refuses while conflicts exist", async () => {
    const { actions, state, toast } = fixture();
    state.fileStatuses.value = [{ path: "a", status: "modified", staged: false, conflicted: true } as never];
    await actions.revertCommit("abcdef123456");
    expect(toast.error).toHaveBeenCalledWith("Cannot revert while conflicts exist. Resolve conflicts first.");
  });

  it("reverts and publishes to the current branch", async () => {
    const { actions, state, toast } = fixture();
    await actions.revertCommit("1234567890ab");
    expect(mocks.ipc).toHaveBeenCalledWith("revert_commit", { path: "/repo", sha: "1234567890ab" });
    expect(output(state)).toContain("$ git revert 1234567");
    expect(mocks.publish).toHaveBeenCalledWith(expect.objectContaining({
      kind: "revert", target: "main", source: "1234567",
    }));
    expect(toast.remove).toHaveBeenCalledWith(7);
  });

  it("falls back to HEAD and records errors", async () => {
    const { actions, state } = fixture({ current_branch: "" });
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "revert_commit") throw "cannot revert";
      return "done";
    });
    await actions.revertCommit("abcdef123456");
    expect(state.error.value).toBe("cannot revert");
    expect(output(state)).toContain("$ git revert\nError: cannot revert");
    expect(state.loading.value).toBe(false);
  });
});

describe("resetToCommit", () => {
  it("does nothing without a repository or with conflicts", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.resetToCommit("abcdef123456", "hard");
    expect(mocks.ipc).not.toHaveBeenCalled();

    const conflicted = fixture();
    conflicted.state.fileStatuses.value = [{ path: "a", status: "modified", staged: false, conflicted: true } as never];
    await conflicted.actions.resetToCommit("abcdef123456", "soft");
    expect(conflicted.toast.error).toHaveBeenCalledWith("Cannot reset while conflicts exist. Resolve conflicts first.");
  });

  it("resets, refreshes and publishes a preview", async () => {
    const { actions, state, refresh, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "reset_to_commit") return { message: "reset ok", previousSha: "1111111" };
      if (name === "get_repo_info") return repoInfo({ head_sha: "abcdef123456" });
      return "done";
    });
    await actions.resetToCommit("abcdef123456", "mixed");
    expect(mocks.ipc).toHaveBeenCalledWith("reset_to_commit", {
      path: "/repo", sha: "abcdef123456", mode: "mixed", visualise: true,
    });
    expect(output(state)).toContain("$ git reset --mixed abcdef1");
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(mocks.publish).toHaveBeenCalledWith(expect.objectContaining({
      kind: "reset", mode: "mixed", previousSha: "1111111", resultSha: "abcdef123456",
    }));
    expect(toast.success).toHaveBeenCalledWith("Reset to abcdef1 (mixed)");
  });

  it("skips the preview when the head, sha or previous sha do not indicate a real move", async () => {
    const cases = [
      { previousSha: null, head: "abcdef123456" },
      { previousSha: "abcdef123456", head: "abcdef123456" },
      { previousSha: "1111111", head: "other" },
    ];
    for (const item of cases) {
      const { actions } = fixture();
      mocks.ipc.mockImplementation(async (name) => {
        if (name === "reset_to_commit") return { message: "ok", previousSha: item.previousSha };
        if (name === "get_repo_info") return repoInfo({ head_sha: item.head });
        return "done";
      });
      await actions.resetToCommit("abcdef123456", "hard");
      expect(mocks.publish).not.toHaveBeenCalled();
    }
  });

  it("skips updating repo info when the repository changed meanwhile", async () => {
    const { actions, state } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "reset_to_commit") {
        state.repoPath.value = "/other";
        return { message: "ok", previousSha: "1111111" };
      }
      return "done";
    });
    await actions.resetToCommit("abcdef123456", "soft");
    expect(state.repoInfo.value?.path).toBe("/repo");
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("records reset failures", async () => {
    const { actions, state, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "reset_to_commit") throw "nope";
      return "done";
    });
    await actions.resetToCommit("abcdef123456", "hard");
    expect(state.error.value).toBe("nope");
    expect(output(state)).toContain("$ git reset\nError: nope");
    expect(toast.error).toHaveBeenCalledWith("Reset failed: nope");
    expect(state.loading.value).toBe(false);
  });
});

describe("checkoutCommit", () => {
  it("returns false without a repository or when conflicted", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await expect(actions.checkoutCommit("abcdef123456")).resolves.toBe(false);
    const conflicted = fixture();
    conflicted.state.fileStatuses.value = [{ path: "a", status: "modified", staged: false, conflicted: true } as never];
    await expect(conflicted.actions.checkoutCommit("abcdef123456")).resolves.toBe(false);
    expect(conflicted.toast.error).toHaveBeenCalledWith("Cannot checkout commit while conflicts exist. Resolve conflicts first.");
  });

  it("checks out, refreshes and reports success", async () => {
    const { actions, state, refresh, toast } = fixture();
    await expect(actions.checkoutCommit("1234567890ab")).resolves.toBe(true);
    expect(mocks.ipc).toHaveBeenCalledWith("checkout_commit", { path: "/repo", sha: "1234567890ab" });
    expect(output(state)).toContain("$ git checkout 1234567");
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("Checked out 1234567");
    expect(state.loading.value).toBe(false);
  });

  it("prints a fallback message and records failures", async () => {
    const { actions, state, toast } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "checkout_commit") return "";
      if (name === "get_repo_info") return repoInfo();
      return "done";
    });
    await actions.checkoutCommit("abcdef123456");
    expect(output(state)).toContain("(done)");

    mocks.ipc.mockImplementation(async (name) => {
      if (name === "checkout_commit") throw "detached";
      return "done";
    });
    await expect(actions.checkoutCommit("abcdef123456")).resolves.toBe(false);
    expect(state.error.value).toBe("detached");
    expect(toast.error).toHaveBeenCalledWith("Checkout failed: detached");
  });
});

describe("tags", () => {
  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.createTagAt("v1", "abcdef123456");
    await actions.deleteTag("v1");
    await actions.createAnnotatedTag("v1", "abcdef123456", "msg");
    expect(mocks.ipc).not.toHaveBeenCalled();
  });

  it("creates lightweight tags", async () => {
    const { actions, state, refresh, toast } = fixture();
    await actions.createTagAt("v1", "1234567890ab");
    expect(mocks.ipc).toHaveBeenCalledWith("create_tag_at", { path: "/repo", name: "v1", sha: "1234567890ab" });
    expect(output(state)).toContain("$ git tag v1 1234567");
    expect(refresh.refreshTags).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith('Tag "v1" created');
  });

  it("records lightweight tag failures", async () => {
    const { actions, state, toast } = fixture();
    mocks.ipc.mockRejectedValueOnce("bad tag");
    await actions.createTagAt("v1", "abcdef123456");
    expect(state.error.value).toBe("bad tag");
    expect(toast.error).toHaveBeenCalledWith("Create tag failed: bad tag");
  });

  it("deletes tags with a fallback message", async () => {
    const { actions, state, refresh } = fixture();
    mocks.ipc.mockResolvedValueOnce("");
    await actions.deleteTag("v1");
    expect(mocks.ipc).toHaveBeenCalledWith("delete_tag", { path: "/repo", name: "v1" });
    expect(output(state)).toContain("$ git tag -d v1\n(done)");
    expect(refresh.refreshTags).toHaveBeenCalledOnce();
  });

  it("records delete tag failures", async () => {
    const { actions, state } = fixture();
    mocks.ipc.mockRejectedValueOnce("no tag");
    await actions.deleteTag("v1");
    expect(state.error.value).toBe("no tag");
    expect(output(state)).toContain("$ git tag -d v1\nError: no tag");
  });

  it("creates annotated tags", async () => {
    const { actions, state, refresh } = fixture();
    await actions.createAnnotatedTag("v2", "1234567890ab", "release");
    expect(mocks.ipc).toHaveBeenCalledWith("create_annotated_tag", {
      path: "/repo", name: "v2", sha: "1234567890ab", message: "release",
    });
    expect(output(state)).toContain("$ git tag -a v2 1234567");
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
  });

  it("records annotated tag failures", async () => {
    const { actions, state } = fixture();
    mocks.ipc.mockRejectedValueOnce("denied");
    await actions.createAnnotatedTag("v2", "abcdef123456", "release");
    expect(state.error.value).toBe("denied");
    expect(state.loading.value).toBe(false);
  });
});

describe("editCommitMessage", () => {
  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.editCommitMessage("abcdef123456", "new");
    expect(mocks.ipc).not.toHaveBeenCalled();
  });

  it("selects the commit that carries the current branch ref", async () => {
    const { actions, state, refresh } = fixture();
    const onBranch = commit("branch1", ["HEAD -> main", "origin/main"]);
    state.commits.value = [commit("other"), onBranch];
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "edit_commit_message") return "amended";
      if (name === "get_repo_info") return repoInfo();
      if (name === "get_commit_files") return [{ path: "a.ts" }];
      return "done";
    });
    await actions.editCommitMessage("abcdef123456", "new message");
    expect(mocks.ipc).toHaveBeenCalledWith("edit_commit_message", {
      path: "/repo", sha: "abcdef123456", newMessage: "new message",
    });
    expect(output(state)).toContain("$ git commit --amend\namended");
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(state.selectedCommit.value?.sha).toBe("branch1");
    expect(state.selectedCommits.value.map(item => item.sha)).toEqual(["branch1"]);
    expect(state.selectedCommitFiles.value).toEqual([{ path: "a.ts" }]);
  });

  it("falls back to the first commit and a fallback message", async () => {
    const { actions, state } = fixture();
    state.commits.value = [commit("first"), commit("second")];
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "edit_commit_message") return "";
      if (name === "get_repo_info") return repoInfo();
      if (name === "get_commit_files") return [];
      return "done";
    });
    await actions.editCommitMessage("abcdef123456", "new");
    expect(output(state)).toContain("(done)");
    expect(state.selectedCommit.value?.sha).toBe("first");
  });

  it("clears the selection when there are no commits", async () => {
    const { actions, state } = fixture();
    state.commits.value = [];
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "edit_commit_message") return "amended";
      if (name === "get_repo_info") return repoInfo({ current_branch: "" });
      return "done";
    });
    await actions.editCommitMessage("abcdef123456", "new");
    expect(state.selectedCommit.value).toBeNull();
    expect(state.selectedCommits.value).toEqual([]);
    expect(state.selectedCommitFiles.value).toEqual([]);
  });

  it("records edit failures", async () => {
    const { actions, state } = fixture();
    mocks.ipc.mockImplementation(async (name) => {
      if (name === "edit_commit_message") throw "rejected";
      return "done";
    });
    await actions.editCommitMessage("abcdef123456", "new");
    expect(state.error.value).toBe("rejected");
    expect(output(state)).toContain("$ git commit --amend\nError: rejected");
    expect(state.loading.value).toBe(false);
  });
});
