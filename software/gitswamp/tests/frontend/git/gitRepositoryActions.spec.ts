import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRepoActions } from "@/domain/git/composables/gitRepositoryActions";
import { createGitState } from "@/domain/git/composables/gitState";
import { callTauri } from "@/domain/git/composables/gitCall";
import type { RepoInfo } from "@/types";

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: vi.fn() }));
const ipc = vi.mocked(callTauri);

function repo(path: string, overrides: Partial<RepoInfo> = {}): RepoInfo {
  return {
    path, name: path.split(/[\\/]/).filter(Boolean).at(-1) || "repo", current_branch: "main",
    is_clean: true, head_sha: "head", remotes: [], operation: null, ...overrides,
  };
}

function fixture() {
  const state = createGitState();
  const refresh = {
    refreshCommits: vi.fn(async () => {}),
    refreshBranches: vi.fn(async () => {}),
    refreshStatus: vi.fn(async () => {}),
    refreshStashes: vi.fn(async () => {}),
    refreshTags: vi.fn(async () => {}),
  };
  const watcher = { startFileWatcher: vi.fn() };
  const actions = createRepoActions(state, refresh, watcher);
  return { state, refresh, watcher, actions };
}

beforeEach(() => {
  ipc.mockReset();
  ipc.mockImplementation(async (name, args) => (
    name === "get_repo_info" ? repo((args as { path: string }).path) : "done"
  ) as never);
});

describe("openRepository", () => {
  it("does nothing when the same repository is already open with info", async () => {
    const { actions, state, refresh } = fixture();
    state.repoPath.value = "/repo";
    state.repoInfo.value = repo("/repo");
    await actions.openRepository("/repo");
    expect(ipc).not.toHaveBeenCalled();
    expect(refresh.refreshCommits).not.toHaveBeenCalled();
  });

  it("loads a fresh repository, refreshes everything and starts the watcher", async () => {
    const { actions, state, refresh, watcher } = fixture();
    await actions.openRepository("/repo");

    expect(state.repoPath.value).toBe("/repo");
    expect(state.repoInfo.value).toMatchObject({ path: "/repo", current_branch: "main" });
    expect(refresh.refreshCommits).toHaveBeenCalledWith({ progressive: true });
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
    expect(refresh.refreshTags).toHaveBeenCalledOnce();
    expect(watcher.startFileWatcher).toHaveBeenCalledOnce();
    expect(state.loading.value).toBe(false);
    expect(state.error.value).toBeNull();
    expect(state.diskStatusReady.value).toBe(false);
    expect(state.loadingMore.value).toBe(false);
  });

  it("uses optimistic info while the disk refresh runs in the background", async () => {
    const { actions, state } = fixture();
    let resolve: (value: unknown) => void = () => {};
    ipc.mockImplementation((name) => (
      name === "get_repo_info" ? new Promise((done) => { resolve = done; }) : Promise.resolve("done")
    ) as never);

    const pending = actions.openRepository("C:\\Projects\\my-repo\\", {
      optimisticRepoInfo: repo("C:\\Projects\\my-repo", {
        name: "custom", current_branch: "feature", is_clean: false, head_sha: "abc",
        remotes: [{ name: "origin", url: "https://example.com/repo.git", provider: "github" }],
        operation: { kind: "merge", message: "paused" },
      }),
    });

    expect(state.repoInfo.value).toMatchObject({
      path: "C:\\Projects\\my-repo\\",
      name: "custom",
      current_branch: "feature",
      is_clean: false,
      head_sha: "abc",
      operation: null,
      remotes: [{ name: "origin", url: "https://example.com/repo.git", provider: "github" }],
    });
    resolve(repo("C:\\Projects\\my-repo\\"));
    await pending;
    expect(state.repoInfo.value).toMatchObject({ path: "C:\\Projects\\my-repo\\" });
  });

  it("derives a repository name from a path when no optimistic info is provided", async () => {
    const { actions, state } = fixture();
    const pending = actions.openRepository("/sources/team/awesome-repo/", {
      background: true,
      optimisticRepoInfo: null,
    });
    expect(state.repoInfo.value).toBeNull();
    await pending;
    expect(state.repoInfo.value?.name).toBe("awesome-repo");
  });

  it("falls back to a default repository name for root-like paths", async () => {
    const { actions, state } = fixture();
    const pending = actions.openRepository("/", { optimisticRepoInfo: { path: "/" } as RepoInfo });
    expect(state.repoInfo.value?.name).toBe("Repository");
    await pending;
  });

  it("records snapshots and restores them when returning to a repository", async () => {
    const { actions, state, refresh } = fixture();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback: () => void) => {
      callback();
      return 1 as never;
    });
    try {
      await actions.openRepository("/repo-a");
      state.commits.value = [{ sha: "a", short_sha: "a", message: "one", author: "", time_ago: "" } as never];
      state.branches.value = [{ name: "main", is_remote: false } as never];
      state.fileStatuses.value = [{ path: "a.ts", status: "modified", staged: false } as never];
      state.stashes.value = [{ index: 0, message: "m", branch: "main", timestamp: "", parent_sha: "", stash_sha: "s" }];
      state.tags.value = [{ name: "v1", sha: "t" } as never];
      state.lastStatusHash.value = "hash";

      await actions.openRepository("/repo-b");
      expect(state.commits.value).toEqual([]);
      expect(state.branches.value).toEqual([]);
      expect(state.fileStatuses.value).toEqual([]);

      ipc.mockClear();
      await actions.openRepository("/repo-a");
      expect(refresh.refreshCommits).toHaveBeenCalledWith({ progressive: false });
      expect(state.commits.value[0]).toMatchObject({ sha: "a" });
      expect(state.branches.value[0]).toMatchObject({ name: "main" });
      expect(state.lastStatusHash.value).toBe("hash");
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it("writes the repository error and releases loading when the initial load fails", async () => {
    const { actions, state } = fixture();
    ipc.mockRejectedValueOnce("cannot open");
    await actions.openRepository("/repo");
    expect(state.error.value).toBe("cannot open");
    expect(state.loading.value).toBe(false);
  });

  it("ignores a stale disk response when another repository was opened meanwhile", async () => {
    const { actions, state } = fixture();
    const resolvers: ((value: unknown) => void)[] = [];
    ipc.mockImplementation((name) => (
      name === "get_repo_info"
        ? new Promise((done) => { resolvers.push(done as (value: unknown) => void); })
        : Promise.resolve("done")
    ) as never);

    const first = actions.openRepository("/repo-a");
    const second = actions.openRepository("/repo-b");
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    resolvers[0](repo("/repo-a"));
    resolvers[1](repo("/repo-b"));
    await Promise.all([first, second]);
    expect(state.repoPath.value).toBe("/repo-b");
    expect(state.repoInfo.value).toEqual(repo("/repo-b"));
  });

  it("keeps large snapshots bounded and drops unnecessary status hashes", async () => {
    const { actions, state } = fixture();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback: () => void) => {
      callback();
      return 1 as never;
    });
    try {
      await actions.openRepository("/big");
      state.commits.value = Array.from({ length: 130 }, (_, index) => ({ sha: String(index) } as never));
      state.fileStatuses.value = Array.from({ length: 700 }, (_, index) => ({ path: `${index}.ts` } as never));
      state.lastStatusHash.value = "ignored";
      await actions.openRepository("/other");
      await actions.openRepository("/big");
      expect(state.commits.value).toHaveLength(120);
      expect(state.fileStatuses.value).toEqual([]);
      expect(state.lastStatusHash.value).toBe("");
      expect(state.hasMoreCommits.value).toBe(true);
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });
});

describe("clone, init and empty repositories", () => {
  it("clones with an explicit token and trims the folder name", async () => {
    const { actions, state } = fixture();
    ipc.mockResolvedValueOnce("cloned" as never);
    await expect(actions.cloneRepo(
      "https://github.com/acme/repo.git", "/sources", true, "explicit", "  folder  ",
    )).resolves.toBe("cloned");
    expect(ipc).toHaveBeenCalledWith("clone_repo", {
      url: "https://github.com/acme/repo.git",
      path: "/sources",
      shallow: true,
      token: "explicit",
      folderName: "folder",
    });
    expect(state.loading.value).toBe(false);
  });

  it("falls back to the stored token and a null folder name", async () => {
    const { actions, state } = fixture();
    state.githubToken.value = "stored";
    ipc.mockResolvedValueOnce("cloned" as never);
    await actions.cloneRepo("https://github.com/acme/repo.git", "/sources");
    expect(ipc).toHaveBeenCalledWith("clone_repo", {
      url: "https://github.com/acme/repo.git", path: "/sources", shallow: false, token: "stored", folderName: null,
    });
  });

  it("returns null and records clone errors", async () => {
    const { actions, state } = fixture();
    ipc.mockRejectedValueOnce("clone failed");
    await expect(actions.cloneRepo("https://example.com/repo.git", "/sources")).resolves.toBeNull();
    expect(state.error.value).toBe("clone failed");
    expect(state.loading.value).toBe(false);
  });

  it("initializes a repository and reports failures", async () => {
    const { actions, state } = fixture();
    ipc.mockResolvedValueOnce("ok" as never);
    await expect(actions.initRepo("/repo", "main")).resolves.toBe(true);
    expect(ipc).toHaveBeenCalledWith("init_repo", { path: "/repo", branchName: "main" });
    expect(state.loading.value).toBe(false);

    ipc.mockRejectedValueOnce("init failed");
    await expect(actions.initRepo("/repo")).resolves.toBe(false);
    expect(state.error.value).toBe("init failed");
  });

  it("initializes an empty repository only when a path is open", async () => {
    const { actions, state } = fixture();
    await expect(actions.initializeEmptyRepository()).resolves.toBe(false);

    state.repoPath.value = "/repo";
    ipc.mockResolvedValueOnce("ok" as never);
    await expect(actions.initializeEmptyRepository()).resolves.toBe(true);
    expect(ipc).toHaveBeenCalledWith("initialize_empty_repo", { path: "/repo" });

    ipc.mockRejectedValueOnce("empty failed");
    await expect(actions.initializeEmptyRepository()).resolves.toBe(false);
    expect(state.error.value).toBe("empty failed");
  });
});

describe("GitHub repository search", () => {
  it("requires a configured token", async () => {
    const { actions, state } = fixture();
    await expect(actions.searchGithubRepos("vue")).resolves.toEqual([]);
    expect(state.error.value).toContain("No GitHub token");
    expect(ipc).not.toHaveBeenCalled();
  });

  it("returns search results", async () => {
    const { actions, state } = fixture();
    state.githubToken.value = "token";
    const results = [{ full_name: "acme/repo" }];
    ipc.mockResolvedValueOnce(results as never);
    await expect(actions.searchGithubRepos("repo")).resolves.toEqual(results);
    expect(ipc).toHaveBeenCalledWith("search_github_repos", { token: "token", query: "repo" });
  });

  it("returns an empty list and records search errors", async () => {
    const { actions, state } = fixture();
    state.githubToken.value = "token";
    ipc.mockRejectedValueOnce("search failed");
    await expect(actions.searchGithubRepos("repo")).resolves.toEqual([]);
    expect(state.error.value).toBe("search failed");
  });
});
