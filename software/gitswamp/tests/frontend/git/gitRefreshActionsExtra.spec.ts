import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRefreshActions } from "@/domain/git/composables/gitRefreshActions";
import { callTauri } from "@/domain/git/composables/gitCall";
import { createGitState, PAGE_SIZE } from "@/domain/git/composables/gitState";
import type { CommitInfo, RepoInfo, StashInfo } from "@/types";

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: vi.fn() }));

const invoke = vi.mocked(callTauri);

function commit(sha: string, refs: string[] = []): CommitInfo {
  return { sha, refs, message: sha, author: "a", date: "2024-01-01" } as unknown as CommitInfo;
}

function repoInfo(): RepoInfo {
  return {
    path: "/repo", name: "repo", current_branch: "main", is_clean: true,
    head_sha: "head", remotes: [], operation: null,
  } as RepoInfo;
}

function stash(sha: string, index = 0): StashInfo {
  return { stash_sha: sha, index, parent_sha: "base", message: "wip", timestamp: "", branch: "main" } as StashInfo;
}

function fixture() {
  const state = createGitState();
  state.repoPath.value = "/repo";
  return { state, api: createRefreshActions(state) };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  invoke.mockReset();
  vi.stubGlobal("requestAnimationFrame", undefined);
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("refreshCommits", () => {
  it("does nothing without a repository", async () => {
    const { state, api } = fixture();
    state.repoPath.value = "";
    await api.refreshCommits();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("loads the first page and tracks whether more commits exist", async () => {
    const { state, api } = fixture();
    invoke.mockResolvedValueOnce([commit("a"), commit("b")] as never);
    await api.refreshCommits();
    expect(invoke).toHaveBeenCalledWith("get_commits", { path: "/repo", maxCount: PAGE_SIZE });
    expect(state.commits.value.map(item => item.sha)).toEqual(["a", "b"]);
    expect(state.hasMoreCommits.value).toBe(false);
  });

  it("keeps the same array when the page has not changed", async () => {
    const { state, api } = fixture();
    const initial = [commit("a", ["HEAD -> main"])];
    state.commits.value = initial;
    invoke.mockResolvedValueOnce([commit("a", ["HEAD -> main"])] as never);
    await api.refreshCommits();
    expect(state.commits.value).toBe(initial);
  });

  it("replaces the page when only refs change", async () => {
    const { state, api } = fixture();
    const initial = [commit("a", ["HEAD -> main"])];
    state.commits.value = initial;
    invoke.mockResolvedValueOnce([commit("a", ["HEAD -> other"])] as never);
    await api.refreshCommits();
    expect(state.commits.value).not.toBe(initial);
  });

  it("records first-page failures", async () => {
    const { state, api } = fixture();
    invoke.mockRejectedValueOnce("cannot list");
    await api.refreshCommits();
    expect(state.error.value).toBe("cannot list");
  });

  it("ignores results from a superseded refresh", async () => {
    const { state, api } = fixture();
    const first = deferred<CommitInfo[]>();
    invoke.mockReturnValueOnce(first.promise as never);
    const old = api.refreshCommits();
    invoke.mockResolvedValueOnce([commit("new")] as never);
    await api.refreshCommits();
    first.resolve([commit("old")]);
    await old;
    expect(state.commits.value.map(item => item.sha)).toEqual(["new"]);
  });

  it("ignores results from another repository", async () => {
    const { state, api } = fixture();
    const first = deferred<CommitInfo[]>();
    invoke.mockReturnValueOnce(first.promise as never);
    const old = api.refreshCommits();
    state.repoPath.value = "/other";
    first.resolve([commit("old")]);
    await old;
    expect(state.commits.value).toEqual([]);
  });

  it("reveals a progressive first page and then completes the full page", async () => {
    const { state, api } = fixture();
    const quick = Array.from({ length: 36 }, (_, index) => commit(`q${index}`));
    const full = Array.from({ length: 200 }, (_, index) => commit(`f${index}`));
    invoke.mockImplementation(async (name, args) => {
      if (name !== "get_commits") return undefined as never;
      const maxCount = (args as { maxCount: number }).maxCount;
      return (maxCount === 36 ? quick : full) as never;
    });
    const running = api.refreshCommits({ progressive: true });
    await vi.runAllTimersAsync();
    await running;
    expect(state.commitWaveLoading.value).toBe(false);
    expect(state.commits.value).toHaveLength(200);
    expect(state.hasMoreCommits.value).toBe(true);
  });

  it("does not wave when commits are already loaded", async () => {
    const { state, api } = fixture();
    state.commits.value = [commit("existing")];
    invoke.mockResolvedValueOnce([commit("existing"), commit("next")] as never);
    await api.refreshCommits({ progressive: true });
    expect(invoke).toHaveBeenCalledWith("get_commits", { path: "/repo", maxCount: PAGE_SIZE });
    expect(state.commitWaveLoading.value).toBe(false);
  });

  it("records progressive failures", async () => {
    const { state, api } = fixture();
    invoke.mockRejectedValueOnce("quick failed");
    await api.refreshCommits({ progressive: true });
    expect(state.error.value).toBe("quick failed");
    expect(state.commitWaveLoading.value).toBe(false);
  });
});

describe("load more and load all", () => {
  it("loads more after the debounce", async () => {
    const { state, api } = fixture();
    state.commits.value = Array.from({ length: PAGE_SIZE }, (_, index) => commit(`c${index}`));
    state.hasMoreCommits.value = true;
    const next = Array.from({ length: PAGE_SIZE * 2 }, (_, index) => commit(`c${index}`));
    invoke.mockResolvedValueOnce(next as never);
    api.loadMoreCommits();
    await vi.advanceTimersByTimeAsync(60);
    expect(invoke).toHaveBeenCalledWith("get_commits", { path: "/repo", maxCount: PAGE_SIZE * 2 });
    expect(state.commits.value).toHaveLength(PAGE_SIZE * 2);
    expect(state.hasMoreCommits.value).toBe(true);
  });

  it("does not load more when there is nothing more", async () => {
    const { state, api } = fixture();
    state.hasMoreCommits.value = false;
    api.loadMoreCommits();
    await vi.advanceTimersByTimeAsync(60);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("loads all commits up to the maximum and clears the more flag", async () => {
    const { state, api } = fixture();
    invoke.mockResolvedValueOnce([commit("a"), commit("b")] as never);
    await api.loadAllCommits(2);
    expect(state.commits.value).toHaveLength(2);
    expect(state.hasMoreCommits.value).toBe(false);
    expect(state.loadingMore.value).toBe(false);
  });

  it("does not load all without a repository or while already loading", async () => {
    const { state, api } = fixture();
    state.repoPath.value = "";
    await api.loadAllCommits();
    expect(invoke).not.toHaveBeenCalled();

    state.repoPath.value = "/repo";
    state.loadingMore.value = true;
    await api.loadAllCommits();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("stops when the backend returns no additional commits", async () => {
    const { state, api } = fixture();
    state.commits.value = [commit("a")];
    invoke.mockResolvedValueOnce([commit("a")] as never);
    await api.loadAllCommits();
    expect(state.hasMoreCommits.value).toBe(false);
  });

  it("records load failures", async () => {
    const { state, api } = fixture();
    invoke.mockRejectedValueOnce("load failed");
    await api.loadAllCommits();
    expect(state.error.value).toBe("load failed");
    expect(state.loadingMore.value).toBe(false);
  });

  it("ignores a load result after the repository changes", async () => {
    const { state, api } = fixture();
    const pending = deferred<CommitInfo[]>();
    invoke.mockReturnValueOnce(pending.promise as never);
    const load = api.loadAllCommits();
    state.repoPath.value = "/other";
    pending.resolve([commit("late")]);
    await load;
    expect(state.commits.value).toEqual([]);
  });
});

describe("ensureCommitLoaded", () => {
  it("returns false without a sha or repository", async () => {
    const { state, api } = fixture();
    await expect(api.ensureCommitLoaded("")).resolves.toBe(false);
    state.repoPath.value = "";
    await expect(api.ensureCommitLoaded("abc")).resolves.toBe(false);
  });

  it("returns true when the commit is already loaded", async () => {
    const { state, api } = fixture();
    state.commits.value = [commit("abc")];
    await expect(api.ensureCommitLoaded("abc")).resolves.toBe(true);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("grows the history until the commit appears", async () => {
    const { state, api } = fixture();
    state.hasMoreCommits.value = true;
    invoke.mockImplementation(async (name, args) => {
      if (name !== "get_commits") return undefined as never;
      const maxCount = (args as { maxCount: number }).maxCount;
      return Array.from({ length: maxCount }, (_, index) => commit(index === maxCount - 1 ? "target" : `c${index}`)) as never;
    });
    await expect(api.ensureCommitLoaded("target")).resolves.toBe(true);
  });

  it("returns false once history is exhausted", async () => {
    const { state, api } = fixture();
    state.hasMoreCommits.value = true;
    invoke.mockResolvedValueOnce([] as never);
    await expect(api.ensureCommitLoaded("missing")).resolves.toBe(false);
  });
});

describe("refreshBranches and repo info", () => {
  it("refreshes branches", async () => {
    const { state, api } = fixture();
    invoke.mockResolvedValueOnce([{ name: "main" }] as never);
    await api.refreshBranches();
    expect(invoke).toHaveBeenCalledWith("get_branches", { path: "/repo" });
    expect(state.branches.value).toEqual([{ name: "main" }]);
  });

  it("records branch failures", async () => {
    const { state, api } = fixture();
    invoke.mockRejectedValueOnce("branches failed");
    await api.refreshBranches();
    expect(state.error.value).toBe("branches failed");
  });

  it("refreshes repo info and records failures", async () => {
    const { state, api } = fixture();
    invoke.mockResolvedValueOnce(repoInfo() as never);
    await api.refreshRepoInfo();
    expect(state.repoInfo.value?.path).toBe("/repo");

    invoke.mockRejectedValueOnce("info failed");
    await api.refreshRepoInfo();
    expect(state.error.value).toBe("info failed");
  });

  it("ignores outdated repo info responses", async () => {
    const { state, api } = fixture();
    const first = deferred<RepoInfo>();
    invoke.mockReturnValueOnce(first.promise as never);
    const old = api.refreshRepoInfo();
    invoke.mockResolvedValueOnce(repoInfo() as never);
    await api.refreshRepoInfo();
    first.resolve({ ...repoInfo(), path: "/stale" } as RepoInfo);
    await old;
    expect(state.repoInfo.value?.path).toBe("/repo");
  });
});

describe("refreshStatus", () => {
  it("stores statuses and marks disk status ready", async () => {
    const { state, api } = fixture();
    const statuses = [{ path: "a.ts", status: "modified", staged: false, conflicted: false }];
    invoke.mockResolvedValueOnce(statuses as never);
    await api.refreshStatus();
    expect(state.fileStatuses.value).toEqual(statuses);
    expect(state.diskStatusReady.value).toBe(true);
    expect(typeof state.lastStatusHash.value).toBe("string");
  });

  it("records status failures", async () => {
    const { state, api } = fixture();
    invoke.mockRejectedValueOnce("status failed");
    await api.refreshStatus();
    expect(state.error.value).toBe("status failed");
  });

  it("does nothing without a repository", async () => {
    const { state, api } = fixture();
    state.repoPath.value = "";
    await api.refreshStatus();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("optional refreshes", () => {
  it("loads stashes and tags", async () => {
    const { state, api } = fixture();
    invoke.mockImplementation(async (name) => {
      if (name === "stash_list") return [{ stash_sha: "s" }] as never;
      if (name === "get_tags") return [{ name: "v1" }] as never;
      return undefined as never;
    });
    await api.refreshStashes();
    await api.refreshTags();
    expect(state.stashes.value).toEqual([{ stash_sha: "s" }]);
    expect(state.tags.value).toEqual([{ name: "v1" }]);
  });

  it("ignores stash and tag failures", async () => {
    const { state, api } = fixture();
    invoke.mockRejectedValueOnce("stash failed");
    await api.refreshStashes();
    invoke.mockRejectedValueOnce("tags failed");
    await api.refreshTags();
    expect(state.error.value).toBeNull();
  });

  it("does nothing without a repository", async () => {
    const { state, api } = fixture();
    state.repoPath.value = "";
    await api.refreshStashes();
    await api.refreshTags();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("refreshAll", () => {
  it("loads repo info and all collections", async () => {
    const { state, api } = fixture();
    invoke.mockImplementation(async (name) => {
      if (name === "get_repo_info") return repoInfo() as never;
      if (name === "get_commits") return [commit("a")] as never;
      if (name === "get_branches") return [{ name: "main" }] as never;
      if (name === "get_status") return [] as never;
      if (name === "stash_list") return [] as never;
      if (name === "get_tags") return [] as never;
      return undefined as never;
    });
    await api.refreshAll();
    expect(state.repoInfo.value?.path).toBe("/repo");
    expect(state.commits.value).toHaveLength(1);
    expect(state.loading.value).toBe(false);
  });

  it("records failures and releases loading", async () => {
    const { state, api } = fixture();
    invoke.mockRejectedValueOnce("refresh failed");
    await api.refreshAll();
    expect(state.error.value).toBe("refresh failed");
    expect(state.loading.value).toBe(false);
  });

  it("does nothing without a repository", async () => {
    const { state, api } = fixture();
    state.repoPath.value = "";
    await api.refreshAll();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("stops when the repository changes while loading info", async () => {
    const { state, api } = fixture();
    const pending = deferred<RepoInfo>();
    invoke.mockReturnValueOnce(pending.promise as never);
    const refresh = api.refreshAll();
    state.repoPath.value = "/other";
    pending.resolve(repoInfo());
    await refresh;
    expect(state.repoInfo.value).toBeNull();
    expect(state.loading.value).toBe(true);
  });
});

describe("requested refreshes", () => {
  it("coalesces refresh kinds after the delay", async () => {
    const { api } = fixture();
    invoke.mockResolvedValue([] as never);
    api.requestRefresh(["commits", "branches"]);
    api.requestRefresh("status");
    await vi.advanceTimersByTimeAsync(400);
    await vi.runAllTimersAsync();
    expect(invoke).toHaveBeenCalledWith("get_commits", expect.anything());
    expect(invoke).toHaveBeenCalledWith("get_branches", expect.anything());
    expect(invoke).toHaveBeenCalledWith("get_status", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith("stash_list", expect.anything());
    expect(invoke).not.toHaveBeenCalledWith("get_tags", expect.anything());
  });

  it("validates status through the coordinator", async () => {
    const { api } = fixture();
    invoke.mockResolvedValue([] as never);
    api.requestStatusValidation();
    await vi.advanceTimersByTimeAsync(400);
    await vi.runAllTimersAsync();
    expect(invoke).toHaveBeenCalledWith("get_status", { path: "/repo" });
  });
});

describe("getCommitFiles", () => {
  it("loads files for a commit", async () => {
    const { state, api } = fixture();
    invoke.mockResolvedValueOnce([{ path: "a.ts" }] as never);
    await api.getCommitFiles("abc");
    expect(invoke).toHaveBeenCalledWith("get_commit_files", { path: "/repo", sha: "abc" });
    expect(state.selectedCommitFiles.value).toEqual([{ path: "a.ts" }]);
  });

  it("clears files and records failures", async () => {
    const { state, api } = fixture();
    state.selectedCommitFiles.value = [{ path: "old" }] as never;
    invoke.mockRejectedValueOnce("files failed");
    await api.getCommitFiles("abc");
    expect(state.error.value).toBe("files failed");
    expect(state.selectedCommitFiles.value).toEqual([]);
  });

  it("does nothing without a repository", async () => {
    const { state, api } = fixture();
    state.repoPath.value = "";
    await api.getCommitFiles("abc");
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("selectStash", () => {
  it("selects a stash and loads its files", async () => {
    const { state, api } = fixture();
    state.selectedCommit.value = commit("old");
    invoke.mockResolvedValueOnce([{ path: "a.ts" }] as never);
    await api.selectStash(stash("s1", 2));
    expect(invoke).toHaveBeenCalledWith("stash_files", { path: "/repo", index: 2, sha: "s1" });
    expect(state.selectedStash.value?.stash_sha).toBe("s1");
    expect(state.selectedCommit.value).toBeNull();
    expect(state.selectedStashFiles.value).toEqual([{ path: "a.ts" }]);
  });

  it("clears the selection for null or without a repository", async () => {
    const { state, api } = fixture();
    await api.selectStash(null);
    expect(state.selectedStash.value).toBeNull();
    expect(state.selectedStashFiles.value).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();

    state.selectedStash.value = stash("old");
    state.repoPath.value = "";
    await api.selectStash(stash("s1"));
    expect(state.selectedStashFiles.value).toEqual([]);
  });

  it("records stash preview failures", async () => {
    const { state, api } = fixture();
    invoke.mockRejectedValueOnce("stash files failed");
    await api.selectStash(stash("s1"));
    expect(state.error.value).toBe("stash files failed");
    expect(state.selectedStashFiles.value).toEqual([]);
  });
});

describe("searchCommits", () => {
  it("does nothing without a repository", async () => {
    const { state, api } = fixture();
    state.repoPath.value = "";
    await api.searchCommits("fix");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("clears the search for a blank query", async () => {
    const { state, api } = fixture();
    state.searchQuery.value = "old";
    state.searchResults.value = [commit("old")];
    await api.searchCommits("   ");
    expect(state.searchQuery.value).toBe("");
    expect(state.searchResults.value).toBeNull();
  });

  it("stores matches and ensures the first match is loaded", async () => {
    const { state, api } = fixture();
    state.commits.value = [commit("hit")];
    const results = [commit("hit")];
    invoke.mockResolvedValueOnce(results as never);
    await api.searchCommits("hit");
    expect(invoke).toHaveBeenCalledWith("search_commits", { path: "/repo", query: "hit", maxCount: 50000 });
    expect(state.searchResults.value).toEqual(results);
    expect(state.searchQuery.value).toBe("hit");
    expect(state.hasMoreSearchResults.value).toBe(false);
  });

  it("records search failures", async () => {
    const { state, api } = fixture();
    invoke.mockRejectedValueOnce("search failed");
    await api.searchCommits("fix");
    expect(state.error.value).toBe("search failed");
  });

  it("ignores results for a superseded query", async () => {
    const { state, api } = fixture();
    const first = deferred<CommitInfo[]>();
    invoke.mockReturnValueOnce(first.promise as never);
    invoke.mockResolvedValueOnce([commit("second")] as never);
    const old = api.searchCommits("first");
    const next = api.searchCommits("second");
    first.resolve([commit("first")]);
    await old;
    await next;
    expect(state.searchQuery.value).toBe("second");
    expect(state.searchResults.value?.map(item => item.sha)).toEqual(["second"]);
  });
});

describe("clearSearch", () => {
  it("resets the search state", () => {
    const { state, api } = fixture();
    state.searchQuery.value = "query";
    state.searchResults.value = [commit("a")];
    state.hasMoreSearchResults.value = true;
    api.clearSearch();
    expect(state.searchQuery.value).toBe("");
    expect(state.searchResults.value).toBeNull();
    expect(state.hasMoreSearchResults.value).toBe(false);
  });
});
