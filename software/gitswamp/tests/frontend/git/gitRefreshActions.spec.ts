import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRefreshActions } from "@/domain/git/composables/gitRefreshActions";
import { callTauri } from "@/domain/git/composables/gitCall";
import { createGitState } from "@/domain/git/composables/gitState";
import type { StashInfo } from "@/types";

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: vi.fn() }));

function defer<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

function fixture() {
  const state = createGitState();
  state.repoPath.value = "/repos/a";
  return { state, api: createRefreshActions(state) };
}

function stash(stash_sha: string, index = 0): StashInfo {
  return { stash_sha, index, parent_sha: "base", message: "Local work", timestamp: "", branch: "main" };
}

const invoke = vi.mocked(callTauri);

describe("Repository read isolation", () => {
  beforeEach(() => invoke.mockReset());

  it("ignores a late branch result from another repository", async () => {
    const { api, state } = fixture();
    const delayed = defer<unknown[]>();
    invoke.mockReturnValueOnce(delayed.promise);
    const old = api.refreshBranches();
    state.repoPath.value = "/repos/b";
    const current = [{ name: "feature/current" }];
    invoke.mockResolvedValueOnce(current);
    await api.refreshBranches();

    delayed.resolve([{ name: "old-only" }]);
    await old;
    expect(state.branches.value).toEqual(current);
  });

  it("does not surface a status error from an outdated request in the same repository", async () => {
    const { api, state } = fixture();
    const delayed = defer<unknown[]>();
    invoke.mockReturnValueOnce(delayed.promise);
    const old = api.refreshStatus();
    const current = [{ path: "new.ts", status: "untracked", staged: false, conflicted: false }];
    invoke.mockResolvedValueOnce(current);
    await api.refreshStatus();

    delayed.reject(new Error("Old status read failed"));
    await old;
    expect(state.fileStatuses.value).toEqual(current);
    expect(state.error.value).toBeNull();
  });

  it("keeps a stash selection tied to the latest requested stash SHA", async () => {
    const { api, state } = fixture();
    const delayed = defer<unknown[]>();
    invoke.mockReturnValueOnce(delayed.promise);
    const old = api.selectStash(stash("old"));
    const current = [{ path: "keep.txt", status: "added" }];
    invoke.mockResolvedValueOnce(current);
    await api.selectStash(stash("current", 1));
    expect(invoke).toHaveBeenLastCalledWith("stash_files", { path: "/repos/a", index: 1, sha: "current" });

    delayed.resolve([{ path: "old.txt", status: "modified" }]);
    await old;
    expect(state.selectedStash.value?.stash_sha).toBe("current");
    expect(state.selectedStashFiles.value).toEqual(current);
  });

  it("clearing the stash selection invalidates the outstanding preview request", async () => {
    const { api, state } = fixture();
    const delayed = defer<unknown[]>();
    invoke.mockReturnValueOnce(delayed.promise);
    const opening = api.selectStash(stash("current"));
    api.clearStashSelection();
    delayed.resolve([{ path: "old.txt" }]);
    await opening;
    expect(state.selectedStash.value).toBeNull();
    expect(state.selectedStashFiles.value).toEqual([]);
  });

  it.fails("a late load-all should not overwrite a newer commit refresh", async () => {
    const { api, state } = fixture();
    const delayed = defer<unknown[]>();
    invoke.mockReturnValueOnce(delayed.promise);
    const old = api.loadAllCommits();
    invoke.mockResolvedValueOnce([{ sha: "new-head", refs: [] }]);
    await api.refreshCommits();

    delayed.resolve([{ sha: "old-head", refs: [] }, { sha: "ancestor", refs: [] }]);
    await old;
    expect(state.commits.value[0]?.sha).toBe("new-head");
  });
});
