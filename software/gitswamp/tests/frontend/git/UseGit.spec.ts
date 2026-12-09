import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const asyncFn = () => vi.fn(async () => {});
  return {
    toast: {
      success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(),
      action: vi.fn(), loading: vi.fn(), remove: vi.fn(),
    },
    scheduler: {
      cancelPendingActions: vi.fn(),
      scheduleDestructiveAction: vi.fn(),
    },
    undoEnabled: vi.fn(() => true),
    branches: {
      checkoutBranch: vi.fn(async () => true),
      createBranch: asyncFn(),
      deleteBranch: vi.fn(async () => true),
      renameBranch: asyncFn(),
      mergeBranchIntoCurrent: asyncFn(),
      abortMerge: vi.fn(async () => true),
      abortCherryPick: vi.fn(async () => true),
      rebaseBranchOnto: asyncFn(),
      rebaseContinue: asyncFn(),
      rebaseSkip: asyncFn(),
      rebaseAbort: asyncFn(),
    },
    refresh: {
      refreshCommits: asyncFn(),
      refreshBranches: asyncFn(),
      refreshStatus: asyncFn(),
      refreshStashes: asyncFn(),
      refreshTags: asyncFn(),
      refreshRepoInfo: asyncFn(),
      refreshAll: asyncFn(),
      loadMoreCommits: asyncFn(),
      loadAllCommits: asyncFn(),
      ensureCommitLoaded: vi.fn(async () => true),
      getCommitFiles: asyncFn(),
      searchCommits: asyncFn(),
      clearSearch: vi.fn(),
      selectStash: asyncFn(),
      clearStashSelection: vi.fn(),
      requestStatusValidation: vi.fn(),
    },
    watcher: { startFileWatcher: vi.fn(), stopFileWatcher: vi.fn() },
    tokens: {
      loadSavedToken: vi.fn(), loadProviderTokens: vi.fn(), loadGitPath: vi.fn(),
      saveToken: asyncFn(), deleteToken: asyncFn(), saveProviderToken: asyncFn(),
      deleteProviderToken: asyncFn(), reloadAuthTokens: asyncFn(),
    },
    repo: {
      openRepository: asyncFn(), cloneRepo: asyncFn(), initRepo: asyncFn(),
      initializeEmptyRepository: asyncFn(), searchGithubRepos: asyncFn(),
    },
    status: {
      stageFile: asyncFn(), unstageFile: asyncFn(), stageAll: asyncFn(), unstageAll: asyncFn(),
      commitChanges: asyncFn(), restorePullSafetyStash: asyncFn(), amendLastCommit: asyncFn(),
      discardFile: asyncFn(), discardAll: asyncFn(), resolveAllConflicts: asyncFn(),
      promptResolveConflict: asyncFn(),
    },
    ghost: {
      refreshGhostBranchState: asyncFn(), startGhostBranch: asyncFn(),
      materializeGhostBranch: asyncFn(), discardGhostBranch: asyncFn(),
    },
    remote: {
      pull: asyncFn(), push: asyncFn(), pushToMultiplePlatforms: asyncFn(),
      checkOriginExists: asyncFn(), fetchAll: asyncFn(), backgroundFetchAll: asyncFn(),
      deleteRemoteBranch: asyncFn(), setUpstream: asyncFn(), resetBranchToRemote: asyncFn(),
    },
    stash: {
      stashPush: asyncFn(), stashPop: asyncFn(), stashApply: asyncFn(),
      stashDrop: asyncFn(), restoreSelectedStash: asyncFn(),
    },
    history: {
      checkoutCommit: vi.fn(async () => true), cherryPick: asyncFn(), revertCommit: asyncFn(),
      resetToCommit: asyncFn(), createTagAt: asyncFn(), deleteTag: asyncFn(),
      editCommitMessage: asyncFn(), createAnnotatedTag: asyncFn(),
    },
    terminal: { runTerminalCommand: asyncFn(), runFastScript: asyncFn() },
  };
});

vi.mock("@/shared/notifications/useToast", () => ({ useToast: () => mocks.toast }));
vi.mock("@/shared/notifications/destructiveScheduler", () => ({
  createDestructiveScheduler: () => mocks.scheduler,
}));
vi.mock("@/shared/config/undoPreferences", () => ({
  getStoredDestructiveUndoEnabled: mocks.undoEnabled,
}));
vi.mock("@/domain/git/composables/gitBranchActions", () => ({ createBranchActions: () => mocks.branches }));
vi.mock("@/domain/git/composables/gitRefreshActions", () => ({ createRefreshActions: () => mocks.refresh }));
vi.mock("@/domain/git/composables/gitWatcherActions", () => ({ createWatcherActions: () => mocks.watcher }));
vi.mock("@/domain/git/composables/gitTokenActions", () => ({ createTokenActions: () => mocks.tokens }));
vi.mock("@/domain/git/composables/gitRepositoryActions", () => ({ createRepoActions: () => mocks.repo }));
vi.mock("@/domain/git/composables/gitStatusActions", () => ({ createStatusActions: () => mocks.status }));
vi.mock("@/domain/git/composables/gitGhostActions", () => ({ createGhostActions: () => mocks.ghost }));
vi.mock("@/domain/git/composables/gitRemoteActions", () => ({ createRemoteActions: () => mocks.remote }));
vi.mock("@/domain/git/composables/gitStashActions", () => ({ createStashActions: () => mocks.stash }));
vi.mock("@/domain/git/composables/gitHistoryActions", () => ({ createHistoryActions: () => mocks.history }));
vi.mock("@/domain/git/composables/gitTerminalActions", () => ({ createTerminalActions: () => mocks.terminal }));

import { useGit } from "@/domain/git/UseGit";

const git = useGit();

function info(headSha = "head"): never {
  return {
    path: "/repo", name: "repo", current_branch: "main", is_clean: true,
    head_sha: headSha, remotes: [], operation: null,
  } as never;
}

function activeGhost(branch = "ghost/work"): never {
  return { active: true, base_branch: "main", ghost_branch: branch } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ghost.discardGhostBranch.mockImplementation(async () => {});
  git.repoPath.value = "";
  git.repoInfo.value = null;
  git.loading.value = false;
  git.ghostBranchState.value = { active: false, base_branch: "", ghost_branch: "" };
  vi.stubGlobal("confirm", vi.fn(() => true));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("module wiring", () => {
  it("exposes the state refs and action functions", () => {
    expect(git.repoPath).toBeDefined();
    expect(git.repoInfo).toBeDefined();
    expect(typeof git.openRepository).toBe("function");
    expect(typeof git.stashPush).toBe("function");
    expect(typeof git.runTerminalCommand).toBe("function");
    expect(git.checkoutBranch).not.toBe(mocks.branches.checkoutBranch);
    expect(git.deleteBranch).not.toBe(mocks.branches.deleteBranch);
    expect(git.refreshAll).not.toBe(mocks.refresh.refreshAll);
  });

  it("derives display state from the underlying refs", () => {
    git.repoInfo.value = info();
    git.fileStatuses.value = [
      { path: "staged.ts", status: "modified", staged: true },
      { path: "unstaged.ts", status: "modified", staged: false },
      { path: "conflict.ts", status: "modified", staged: false, conflicted: true },
    ] as never;
    git.branches.value = [
      { name: "main", is_remote: false } as never,
      { name: "origin/main", is_remote: true } as never,
    ];
    expect(git.currentBranch.value).toBe("main");
    expect(git.stagedFiles.value.map(file => file.path)).toEqual(["staged.ts"]);
    expect(git.unstagedFiles.value.map(file => file.path)).toEqual(["unstaged.ts"]);
    expect(git.conflictFiles.value.map(file => file.path)).toEqual(["conflict.ts"]);
    expect(git.hasConflicts.value).toBe(true);
    expect(git.localBranches.value.map(branch => branch.name)).toEqual(["main"]);
    expect(git.remoteBranches.value.map(branch => branch.name)).toEqual(["origin/main"]);
    expect(git.displayedCommits.value).toEqual([]);
  });

  it("serialises the destructive context", () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    git.ghostBranchState.value = activeGhost();
    const parsed = JSON.parse(git.destructiveContext.value);
    expect(parsed[0]).toBe("/repo");
    expect(parsed[1]).toBe("main");
    expect(parsed[2]).toBe("head");
  });
});

describe("openRepositoryWithGhost", () => {
  it("awaits the repository open and refreshes ghost state", async () => {
    await git.openRepository("/repo", { optimisticRepoInfo: null });
    expect(mocks.repo.openRepository).toHaveBeenCalledWith("/repo", { optimisticRepoInfo: null });
    await vi.waitFor(() => expect(mocks.ghost.refreshGhostBranchState).toHaveBeenCalledOnce());
  });

  it("refreshes ghost state after a background open", async () => {
    git.repoPath.value = "/repo";
    await git.openRepository("/repo", { background: true });
    await vi.waitFor(() => expect(mocks.ghost.refreshGhostBranchState).toHaveBeenCalledOnce());
  });

  it("skips the ghost refresh when the repository changed during a background open", async () => {
    let resolve: (value: unknown) => void = () => {};
    mocks.repo.openRepository.mockReturnValueOnce(new Promise((done) => { resolve = done; }) as never);
    await git.openRepository("/repo", { background: true });
    git.repoPath.value = "/other";
    resolve(undefined);
    await new Promise((done) => setTimeout(done, 0));
    expect(mocks.ghost.refreshGhostBranchState).not.toHaveBeenCalled();
  });
});

describe("refreshAllWithGhost", () => {
  it("refreshes everything then the ghost state", async () => {
    await git.refreshAll();
    expect(mocks.refresh.refreshAll).toHaveBeenCalledOnce();
    expect(mocks.ghost.refreshGhostBranchState).toHaveBeenCalledOnce();
  });
});

describe("focusHeadCommit", () => {
  it("warns when there is no repository or HEAD", async () => {
    await expect(git.focusHeadCommit()).resolves.toBe(false);
    expect(mocks.toast.warning).toHaveBeenCalledWith("This repository does not have a HEAD commit yet.");

    git.repoPath.value = "/repo";
    git.repoInfo.value = info("");
    await expect(git.focusHeadCommit()).resolves.toBe(false);
    expect(mocks.toast.warning).toHaveBeenCalledTimes(2);

    await expect(git.focusHeadCommit(false)).resolves.toBe(false);
    expect(mocks.toast.warning).toHaveBeenCalledTimes(2);
  });

  it("dispatches a focus event when the HEAD commit is loaded", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    const dispatch = vi.spyOn(globalThis, "dispatchEvent");
    await expect(git.focusHeadCommit()).resolves.toBe(true);
    expect(mocks.refresh.ensureCommitLoaded).toHaveBeenCalledWith("head");
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "gitswamp-focus-head-commit" }));
    dispatch.mockRestore();
  });

  it("warns when the HEAD commit cannot be loaded", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    mocks.refresh.ensureCommitLoaded.mockResolvedValueOnce(false);
    await expect(git.focusHeadCommit()).resolves.toBe(false);
    expect(mocks.toast.warning).toHaveBeenCalledWith("HEAD could not be located in the first 50,000 commits.");
  });

  it("stops when the repository changes while loading the commit", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    mocks.refresh.ensureCommitLoaded.mockImplementationOnce(async () => {
      git.repoPath.value = "/other";
      return true;
    });
    await expect(git.focusHeadCommit()).resolves.toBe(false);
  });
});

describe("checkoutBranchWithGhostGuard", () => {
  it("checks out and focuses HEAD when ghost mode is inactive", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    await git.checkoutBranch("main");
    expect(mocks.branches.checkoutBranch).toHaveBeenCalledWith("main");
    expect(mocks.refresh.ensureCommitLoaded).toHaveBeenCalledWith("head");
  });

  it("skips focusing when the checkout fails", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    mocks.branches.checkoutBranch.mockResolvedValueOnce(false);
    await git.checkoutBranch("main");
    expect(mocks.refresh.ensureCommitLoaded).not.toHaveBeenCalled();
  });

  it("asks before discarding ghost mode and continues when confirmed", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    git.ghostBranchState.value = activeGhost();
    mocks.ghost.discardGhostBranch.mockImplementation(async () => {
      git.ghostBranchState.value = { active: false, base_branch: "", ghost_branch: "" };
    });
    await git.checkoutBranch("main");
    expect(globalThis.confirm).toHaveBeenCalledWith(expect.stringContaining('Ghost mode is currently active on "ghost/work"'));
    expect(mocks.ghost.discardGhostBranch).toHaveBeenCalledOnce();
    expect(mocks.branches.checkoutBranch).toHaveBeenCalledWith("main");
  });

  it("stops when the user cancels the ghost confirmation", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    git.ghostBranchState.value = activeGhost();
    vi.stubGlobal("confirm", vi.fn(() => false));
    await git.checkoutBranch("main");
    expect(mocks.ghost.discardGhostBranch).not.toHaveBeenCalled();
    expect(mocks.branches.checkoutBranch).not.toHaveBeenCalled();
  });

  it("reports when ghost mode could not be disabled", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    git.ghostBranchState.value = activeGhost();
    await git.checkoutBranch("main");
    expect(mocks.toast.error).toHaveBeenCalledWith("Could not disable Ghost mode. Resolve this first and retry.");
    expect(mocks.branches.checkoutBranch).not.toHaveBeenCalled();
  });

  it("does not ask when checking out the ghost branch itself", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    git.ghostBranchState.value = activeGhost();
    await git.checkoutBranch("origin/ghost/work");
    expect(globalThis.confirm).not.toHaveBeenCalled();
    expect(mocks.branches.checkoutBranch).toHaveBeenCalledWith("origin/ghost/work");
  });

  it("does not ask when the ghost branch is empty", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    git.ghostBranchState.value = { active: true, base_branch: "main", ghost_branch: "" } as never;
    await git.checkoutBranch("main");
    expect(globalThis.confirm).not.toHaveBeenCalled();
    expect(mocks.branches.checkoutBranch).toHaveBeenCalledWith("main");
  });
});

describe("checkoutCommitWithGhostGuard", () => {
  it("checks out the commit and focuses HEAD without ghost mode", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    await git.checkoutCommit("abc123456");
    expect(mocks.history.checkoutCommit).toHaveBeenCalledWith("abc123456");
    expect(mocks.refresh.ensureCommitLoaded).toHaveBeenCalledWith("head");
  });

  it("confirms ghost exit before checking out a commit", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    git.ghostBranchState.value = activeGhost();
    mocks.ghost.discardGhostBranch.mockImplementation(async () => {
      git.ghostBranchState.value = { active: false, base_branch: "", ghost_branch: "" };
    });
    await git.checkoutCommit("abcdef1234");
    expect(globalThis.confirm).toHaveBeenCalledWith(expect.stringContaining("checking out commit abcdef1"));
    expect(mocks.history.checkoutCommit).toHaveBeenCalledWith("abcdef1234");
  });

  it("does not focus HEAD when history checkout fails", async () => {
    git.repoPath.value = "/repo";
    git.repoInfo.value = info();
    mocks.history.checkoutCommit.mockResolvedValueOnce(false);
    await git.checkoutCommit("abc123456");
    expect(mocks.refresh.ensureCommitLoaded).not.toHaveBeenCalled();
  });
});

describe("deleteBranchWithGhostGuard", () => {
  it("refuses to delete the current branch", async () => {
    git.repoInfo.value = info();
    await expect(git.deleteBranch("main")).resolves.toBe(false);
    expect(mocks.toast.warning).toHaveBeenCalledWith(
      'Cannot delete the current branch "main". Check out another branch first.',
    );
    expect(mocks.branches.deleteBranch).not.toHaveBeenCalled();
  });

  it("normalises remote prefixes before comparing to the current branch", async () => {
    git.repoInfo.value = info();
    await expect(git.deleteBranch("origin/main")).resolves.toBe(false);
    expect(mocks.branches.deleteBranch).not.toHaveBeenCalled();
  });

  it("asks before deleting the active ghost branch and does not delete twice", async () => {
    git.repoInfo.value = info();
    git.ghostBranchState.value = activeGhost();
    mocks.ghost.discardGhostBranch.mockImplementation(async () => {
      git.ghostBranchState.value = { active: false, base_branch: "", ghost_branch: "" };
    });
    await git.deleteBranch("remotes/origin/ghost/work");
    expect(globalThis.confirm).toHaveBeenCalledOnce();
    expect(mocks.ghost.discardGhostBranch).toHaveBeenCalledOnce();
    expect(mocks.branches.deleteBranch).not.toHaveBeenCalled();
  });

  it("stops when the ghost deletion confirmation is cancelled", async () => {
    git.repoInfo.value = info();
    git.ghostBranchState.value = activeGhost();
    vi.stubGlobal("confirm", vi.fn(() => false));
    await git.deleteBranch("ghost/work");
    expect(mocks.ghost.discardGhostBranch).not.toHaveBeenCalled();
    expect(mocks.branches.deleteBranch).not.toHaveBeenCalled();
  });

  it("deletes an unrelated branch through the branch actions", async () => {
    git.repoInfo.value = info();
    git.ghostBranchState.value = activeGhost();
    await expect(git.deleteBranch("feature")).resolves.toBe(true);
    expect(mocks.branches.deleteBranch).toHaveBeenCalledWith("feature");
  });
});

describe("scheduleAbortOperation", () => {
  it("ignores operations of a different kind", () => {
    git.repoInfo.value = { ...(info() as unknown as Record<string, unknown>), operation: { kind: "merge", message: "paused" } } as never;
    git.scheduleAbortOperation("cherry-pick");
    expect(mocks.scheduler.scheduleDestructiveAction).not.toHaveBeenCalled();
  });

  it("schedules a merge abort and runs the after-abort callback", async () => {
    git.repoInfo.value = { ...(info() as unknown as Record<string, unknown>), operation: { kind: "merge", message: "paused" } } as never;
    const afterAbort = vi.fn();
    git.scheduleAbortOperation("merge", afterAbort);

    expect(mocks.scheduler.scheduleDestructiveAction).toHaveBeenCalledOnce();
    const request = mocks.scheduler.scheduleDestructiveAction.mock.calls[0][0] as { message: string; run: () => Promise<void> };
    expect(request.message).toBe("Abort merge in 5 seconds.");

    await request.run();
    expect(mocks.branches.abortMerge).toHaveBeenCalledWith(true);
    expect(afterAbort).toHaveBeenCalledOnce();
  });

  it("does not run the after-abort callback when the abort fails", async () => {
    git.repoInfo.value = { ...(info() as unknown as Record<string, unknown>), operation: { kind: "cherry-pick", message: "paused" } } as never;
    mocks.branches.abortCherryPick.mockResolvedValueOnce(false);
    const afterAbort = vi.fn();
    git.scheduleAbortOperation("cherry-pick", afterAbort);
    await (mocks.scheduler.scheduleDestructiveAction.mock.calls[0][0] as { run: () => Promise<void> }).run();
    expect(mocks.branches.abortCherryPick).toHaveBeenCalledOnce();
    expect(afterAbort).not.toHaveBeenCalled();
  });
});

describe("delegated actions", () => {
  it("forwards selected repository and history actions", async () => {
    await git.stashPush("wip", true);
    expect(mocks.stash.stashPush).toHaveBeenCalledWith("wip", true);
    await git.push();
    expect(mocks.remote.push).toHaveBeenCalledOnce();
    await git.cherryPick("sha");
    expect(mocks.history.cherryPick).toHaveBeenCalledWith("sha");
    await git.runTerminalCommand("status");
    expect(mocks.terminal.runTerminalCommand).toHaveBeenCalledWith("status");
    await git.cloneRepo("url", "path");
    expect(mocks.repo.cloneRepo).toHaveBeenCalledWith("url", "path");
    await git.saveToken("token");
    expect(mocks.tokens.saveToken).toHaveBeenCalledWith("token");
    git.startFileWatcher();
    expect(mocks.watcher.startFileWatcher).toHaveBeenCalledOnce();
  });
});
