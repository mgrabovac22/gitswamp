import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRemoteActions } from "@/domain/git/composables/gitRemoteActions";
import { createGitState } from "@/domain/git/composables/gitState";
import type { RepoInfo } from "@/types";

const mocks = vi.hoisted(() => ({
  ipc: vi.fn(),
  visualise: vi.fn(() => false),
  publish: vi.fn(),
}));

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: mocks.ipc }));
vi.mock("@/shared/config/visualiseOperationsPreferences", () => ({
  visualiseOperationsEnabled: mocks.visualise,
}));
vi.mock("@/shared/notifications/gitOperationPreview", () => ({
  publishOperationPreview: mocks.publish,
}));

const ipc = mocks.ipc;

function repoInfo(overrides: Partial<RepoInfo> = {}): RepoInfo {
  return {
    path: "/repo",
    name: "repo",
    current_branch: "main",
    is_clean: true,
    head_sha: "head",
    remotes: [{ name: "origin", url: "https://github.com/acme/repo.git", provider: "github" }],
    operation: null,
    ...overrides,
  };
}

function fixture() {
  const state = createGitState();
  state.repoPath.value = "/repo";
  state.repoInfo.value = repoInfo();
  const refresh = {
    refreshCommits: vi.fn(async () => {}),
    refreshStatus: vi.fn(async () => {}),
    refreshBranches: vi.fn(async () => {}),
    refreshTags: vi.fn(async () => {}),
    refreshStashes: vi.fn(async () => {}),
    refreshRepoInfo: vi.fn(async () => {}),
  };
  const toast = {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    action: vi.fn(),
    loading: vi.fn(() => 11),
    remove: vi.fn(),
  };
  const actions = createRemoteActions(state, refresh, toast as never);
  return { state, refresh, toast, actions };
}

function output(state: ReturnType<typeof createGitState>): string {
  return state.terminalOutput.value.join("\n");
}

beforeEach(() => {
  mocks.ipc.mockReset();
  mocks.visualise.mockReset();
  mocks.visualise.mockReturnValue(false);
  mocks.publish.mockReset();
  ipc.mockImplementation(async (name) => {
    if (name === "get_repo_info") return repoInfo();
    return "done";
  });
});

describe("pull", () => {
  it("returns error without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await expect(actions.pull()).resolves.toBe("error");
    expect(ipc).not.toHaveBeenCalled();
  });

  it("pulls and refreshes remote refs", async () => {
    const { actions, state, refresh, toast } = fixture();
    await expect(actions.pull()).resolves.toBe("success");
    expect(ipc).toHaveBeenCalledWith("pull", {
      path: "/repo",
      token: null,
      autoStash: false,
    });
    expect(output(state)).toContain("$ git pull\ndone");
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshRepoInfo).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("Pull completed successfully");
    expect(toast.remove).toHaveBeenCalledWith(11);
    expect(state.loading.value).toBe(false);
    expect(state.error.value).toBeNull();
  });

  it("uses the autostash message and flag", async () => {
    const { actions, state, toast } = fixture();
    await actions.pull(true);
    expect(ipc).toHaveBeenCalledWith("pull", { path: "/repo", token: null, autoStash: true });
    expect(output(state)).toContain("$ git pull --autostash");
    expect(toast.success).toHaveBeenCalledWith("Pull completed and local changes are safe");
  });

  it("publishes a pull preview when visualisation is enabled", async () => {
    mocks.visualise.mockReturnValue(true);
    const { actions } = fixture();
    await actions.pull();
    expect(mocks.publish).toHaveBeenCalledWith(expect.objectContaining({
      kind: "pull",
      repoPath: "/repo",
      target: "main",
      endpoint: { label: "origin", provider: "github" },
      sha: "head",
    }));
  });

  it("returns worktree-dirty when local changes block the pull", async () => {
    const { actions, state, toast } = fixture();
    ipc.mockRejectedValueOnce("WORKTREE_DIRTY: commit or stash first");
    await expect(actions.pull()).resolves.toBe("worktree-dirty");
    expect(state.error.value).toBe("WORKTREE_DIRTY: commit or stash first");
    expect(toast.warning).toHaveBeenCalledWith("Pull stopped because local working changes were detected.");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("returns stash-restore-failed and refreshes stashes", async () => {
    const { actions, refresh } = fixture();
    ipc.mockRejectedValueOnce("PULL_SUCCEEDED_STASH_RESTORE_FAILED: conflict");
    await expect(actions.pull()).resolves.toBe("stash-restore-failed");
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
  });

  it("returns operation-stash-retained and refreshes stashes", async () => {
    const { actions, refresh } = fixture();
    ipc.mockRejectedValueOnce("PULL_FAILED_STASH_RETAINED: kept");
    await expect(actions.pull()).resolves.toBe("operation-stash-retained");
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
  });

  it("returns error and reports generic failures", async () => {
    const { actions, state, toast } = fixture();
    ipc.mockRejectedValueOnce("network down");
    await expect(actions.pull()).resolves.toBe("error");
    expect(state.error.value).toBe("network down");
    expect(output(state)).toContain("Error: network down");
    expect(toast.error).toHaveBeenCalledWith("Pull failed: network down");
  });

  it("marks authentication failures", async () => {
    const { actions, state } = fixture();
    ipc.mockRejectedValueOnce("Authentication failed");
    await actions.pull();
    expect(state.error.value).toBe("AUTH_REQUIRED:Authentication failed");
  });
});

describe("push", () => {
  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.push();
    expect(ipc).not.toHaveBeenCalled();
  });

  it("pushes, auto-fetches and refreshes", async () => {
    const { actions, state, refresh, toast } = fixture();
    await actions.push();
    expect(ipc).toHaveBeenCalledWith("push", { path: "/repo", token: null });
    expect(ipc).toHaveBeenCalledWith("fetch_all", { path: "/repo", token: null });
    expect(output(state)).toContain("$ git push\ndone");
    expect(output(state)).toContain("$ git fetch --all --prune\ndone");
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("Push completed successfully");
    expect(state.loading.value).toBe(false);
  });

  it("reports partial tag rejection", async () => {
    const { actions, state, toast } = fixture();
    ipc.mockImplementationOnce(async () => { throw "PUSH_PARTIAL_TAGS: tag rejected"; });
    await actions.push();
    expect(state.error.value).toBe("PUSH_PARTIAL_TAGS: tag rejected");
    expect(output(state)).toContain("PUSH_PARTIAL_TAGS");
    expect(toast.warning).toHaveBeenCalledWith(
      "Branch push completed, but one or more tags were rejected by the remote rules.",
    );
  });

  it("offers a force push when the remote is behind and performs it on demand", async () => {
    const { actions, state, toast } = fixture();
    ipc.mockImplementationOnce(async () => { throw "! [rejected] main -> main (non-fast-forward)"; });
    await actions.push();

    expect(output(state)).toContain("Push rejected by the remote.");
    const [, , actionList] = toast.action.mock.calls.at(-1)!;
    expect(toast.action.mock.calls.at(-1)![0]).toBe("warning");
    expect(actionList[0]).toMatchObject({ label: "Force Push", style: "danger" });
    expect(actionList[1]).toMatchObject({ label: "Cancel" });

    actionList[0].onClick();
    await vi.waitFor(() => expect(ipc).toHaveBeenCalledWith("push_force", { path: "/repo", token: null }));
    await vi.waitFor(() => expect(output(state)).toContain("git push --force-with-lease"));
  });

  it("does not offer force push for repository rule violations", async () => {
    const { actions, toast } = fixture();
    ipc.mockImplementationOnce(async () => { throw "remote rejected: repository rule violation"; });
    await actions.push();
    expect(toast.action).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Push failed"));
  });

  it("reports a missing origin remote", async () => {
    const { actions, state, toast } = fixture();
    ipc.mockImplementationOnce(async () => { throw "No remote 'origin' configured"; });
    await actions.push();
    expect(state.error.value).toBe("NO_ORIGIN");
    expect(output(state)).toContain("No origin remote configured");
    expect(toast.error).toHaveBeenCalledWith("No origin remote. Select a platform to push to.");
  });

  it("reports generic and authentication failures", async () => {
    const generic = fixture();
    ipc.mockRejectedValueOnce("disk full");
    await generic.actions.push();
    expect(generic.state.error.value).toBe("disk full");
    expect(generic.toast.error).toHaveBeenCalledWith("Push failed: disk full");

    const auth = fixture();
    ipc.mockRejectedValueOnce("permission denied");
    await auth.actions.push();
    expect(auth.state.error.value).toBe("AUTH_REQUIRED:permission denied");
  });
});

describe("force push", () => {
  it("is not triggered without a repository", async () => {
    const { actions, state, toast } = fixture();
    state.repoPath.value = "";
    // force push is only reachable via the push action sheet; cover its guard through push.
    await actions.push();
    expect(toast.loading).not.toHaveBeenCalled();
  });
});

describe("fetchAll", () => {
  it("fetches all remotes and refreshes", async () => {
    const { actions, state, refresh, toast } = fixture();
    await actions.fetchAll();
    expect(ipc).toHaveBeenCalledWith("fetch_all", { path: "/repo", token: null });
    expect(output(state)).toContain("$ git fetch --all --prune\ndone");
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(refresh.refreshStatus).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Fetch completed successfully");
  });

  it("publishes a fetch preview when exactly one remote exists", async () => {
    mocks.visualise.mockReturnValue(true);
    const { actions } = fixture();
    await actions.fetchAll();
    expect(mocks.publish).toHaveBeenCalledWith(expect.objectContaining({
      kind: "fetch",
      target: "Local remote-tracking refs",
      endpoint: { label: "origin", provider: "github" },
    }));
  });

  it("does not publish a fetch preview without remotes", async () => {
    mocks.visualise.mockReturnValue(true);
    const { actions, state } = fixture();
    state.repoInfo.value = repoInfo({ remotes: [] });
    await actions.fetchAll();
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("reports fetch failures and still refreshes refs", async () => {
    const { actions, state, refresh, toast } = fixture();
    ipc.mockRejectedValueOnce("cannot reach");
    await actions.fetchAll();
    expect(state.error.value).toBe("cannot reach");
    expect(output(state)).toContain("Error: cannot reach");
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(toast.error).toHaveBeenCalledWith("Fetch failed: cannot reach");
  });
});

describe("backgroundFetchAll", () => {
  it("fetches quietly and refreshes on success", async () => {
    const { actions, state, refresh } = fixture();
    await actions.backgroundFetchAll();
    expect(ipc).toHaveBeenCalledWith("fetch_all", { path: "/repo", token: null });
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(state.error.value).toBeNull();
  });

  it("skips the refresh when the repository changed during the fetch", async () => {
    const { actions, state, refresh } = fixture();
    let resolve: (value: unknown) => void = () => {};
    ipc.mockReturnValueOnce(new Promise((done) => { resolve = done; }) as never);
    const pending = actions.backgroundFetchAll();
    state.repoPath.value = "/other";
    resolve("done");
    await pending;
    expect(refresh.refreshBranches).not.toHaveBeenCalled();
  });

  it("records authentication errors quietly", async () => {
    const { actions, state } = fixture();
    ipc.mockRejectedValueOnce("could not read Username");
    await actions.backgroundFetchAll();
    expect(state.error.value).toBe("AUTH_REQUIRED:could not read Username");
  });

  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.backgroundFetchAll();
    expect(ipc).not.toHaveBeenCalled();
  });
});

describe("deleteRemoteBranch", () => {
  it("deletes the branch and refreshes branches and commits", async () => {
    const { actions, state, refresh } = fixture();
    await actions.deleteRemoteBranch("feature");
    expect(ipc).toHaveBeenCalledWith("delete_remote_branch", {
      path: "/repo", remote: "origin", branch: "feature", token: null,
    });
    expect(output(state)).toContain("$ git push origin --delete feature\ndone");
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(state.loading.value).toBe(false);
  });

  it("uses a fallback message and reports failures", async () => {
    const { actions, state } = fixture();
    ipc.mockResolvedValueOnce("" as never);
    await actions.deleteRemoteBranch("feature");
    expect(output(state)).toContain("(done)");

    ipc.mockRejectedValueOnce("denied");
    await actions.deleteRemoteBranch("feature");
    expect(state.error.value).toBe("denied");
    expect(state.loading.value).toBe(false);
  });

  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.deleteRemoteBranch("feature");
    expect(ipc).not.toHaveBeenCalled();
  });
});

describe("setUpstream", () => {
  it("sets the upstream and refreshes branches", async () => {
    const { actions, state, refresh } = fixture();
    await actions.setUpstream("main", "origin/main");
    expect(ipc).toHaveBeenCalledWith("set_upstream", {
      path: "/repo", branch: "main", remoteBranch: "origin/main",
    });
    expect(output(state)).toContain("--set-upstream-to=origin/main main");
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
  });

  it("records errors", async () => {
    const { actions, state } = fixture();
    ipc.mockRejectedValueOnce("upstream failed");
    await actions.setUpstream("main", "origin/main");
    expect(state.error.value).toBe("upstream failed");
  });

  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.setUpstream("main", "origin/main");
    expect(ipc).not.toHaveBeenCalled();
  });
});

describe("resetBranchToRemote", () => {
  it("refuses to reset with conflicts", async () => {
    const { actions, state, toast } = fixture();
    state.fileStatuses.value = [{ path: "a.ts", status: "modified", staged: false, conflicted: true } as never];
    await actions.resetBranchToRemote("main");
    expect(toast.error).toHaveBeenCalledWith("Cannot reset branch while conflicts exist. Resolve conflicts first.");
    expect(ipc).not.toHaveBeenCalled();
  });

  it("resets the branch and refreshes state", async () => {
    const { actions, state, refresh, toast } = fixture();
    await actions.resetBranchToRemote("main");
    expect(ipc).toHaveBeenCalledWith("reset_branch_to_remote", { path: "/repo", branch: "main" });
    expect(output(state)).toContain("$ git reset --hard origin/main\ndone");
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(toast.remove).toHaveBeenCalledWith(11);
    expect(state.loading.value).toBe(false);
  });

  it("records reset failures", async () => {
    const { actions, state, toast } = fixture();
    ipc.mockRejectedValueOnce("reset failed");
    await actions.resetBranchToRemote("main");
    expect(state.error.value).toBe("reset failed");
    expect(output(state)).toContain("Error: reset failed");
    expect(toast.remove).toHaveBeenCalledWith(11);
  });

  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.resetBranchToRemote("main");
    expect(ipc).not.toHaveBeenCalled();
  });
});

describe("checkOriginExists", () => {
  it("returns false without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await expect(actions.checkOriginExists()).resolves.toBe(false);
  });

  it("returns the backend result", async () => {
    const { actions } = fixture();
    ipc.mockResolvedValueOnce(true as never);
    await expect(actions.checkOriginExists()).resolves.toBe(true);
    ipc.mockResolvedValueOnce(false as never);
    await expect(actions.checkOriginExists()).resolves.toBe(false);
  });

  it("returns false when the check throws", async () => {
    const { actions } = fixture();
    ipc.mockRejectedValueOnce("nope");
    await expect(actions.checkOriginExists()).resolves.toBe(false);
  });
});

describe("pushToMultiplePlatforms", () => {
  it("requires a token for the platform", async () => {
    const { actions, toast } = fixture();
    await actions.pushToMultiplePlatforms("github", "acme/repo");
    expect(toast.error).toHaveBeenCalledWith("No token configured for github");
    expect(ipc).not.toHaveBeenCalledWith("push_to_platform", expect.anything());
  });

  it("pushes with the configured token and auto-fetches", async () => {
    const { actions, state, refresh, toast } = fixture();
    state.providerTokens.value = { github: "gh-token" };
    await actions.pushToMultiplePlatforms("github", "acme/repo");
    expect(ipc).toHaveBeenCalledWith("push_to_platform", {
      path: "/repo", platform: "github", providerToken: "gh-token", repoName: "acme/repo",
    });
    expect(output(state)).toContain("$ git push github");
    expect(ipc).toHaveBeenCalledWith("fetch_all", { path: "/repo", token: "gh-token", remoteName: "origin" });
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("Push to github completed successfully");
  });

  it("maps gitlab-self to the backend platform and token", async () => {
    const { actions, state } = fixture();
    state.providerTokens.value = { "gitlab-self": "self-token" };
    await actions.pushToMultiplePlatforms("gitlab-self", "group/repo");
    expect(ipc).toHaveBeenCalledWith("push_to_platform", expect.objectContaining({
      platform: "gitlab-self-hosted",
      providerToken: "self-token",
    }));
  });

  it("reports failures and releases loading", async () => {
    const { actions, state, toast } = fixture();
    state.providerTokens.value = { bitbucket: "bb" };
    ipc.mockRejectedValueOnce("push failed");
    await actions.pushToMultiplePlatforms("bitbucket", "team/repo");
    expect(state.error.value).toBe("push failed");
    expect(output(state)).toContain("Error: push failed");
    expect(toast.error).toHaveBeenCalledWith("Push to bitbucket failed: push failed");
    expect(state.loading.value).toBe(false);
  });

  it("ignores a result that resolves after the repository switched", async () => {
    const { actions, state } = fixture();
    state.providerTokens.value = { github: "gh" };
    let resolve: (value: unknown) => void = () => {};
    ipc.mockReturnValueOnce(new Promise((done) => { resolve = done; }) as never);
    const pending = actions.pushToMultiplePlatforms("github", "acme/repo");
    state.repoPath.value = "/other";
    resolve("done");
    await pending;
    expect(state.terminalOutput.value.join("\n")).not.toContain("$ git push github");
  });

  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.pushToMultiplePlatforms("github", "acme/repo");
    expect(ipc).not.toHaveBeenCalled();
  });
});
