import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { checkCommitSecrets } from "@/domain/git/composables/secretCommitGuard";
import { useBranchWorkspaceColumn } from "@/features/repository/workspace/useBranchWorkspaceColumn";
import { isOriginalWorktree, sameWorkspacePath } from "@/features/repository/workspace/branchWorkspaceTypes";
import { useWorktreeRemoval } from "@/features/repository/workspace/useWorktreeRemoval";
import { useToast } from "@/shared/notifications/useToast";
import type { CommitInfo, FileStatusInfo, RepositoryOperationInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/domain/git/composables/secretCommitGuard", () => ({ checkCommitSecrets: vi.fn() }));

const ipc = vi.mocked(invoke);
const review = vi.mocked(checkCommitSecrets);
const location = { path: "/worktrees/topic", branch: "topic", isPrimary: false };
const path = "/repos/main";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function commit(id: string): CommitInfo {
  return {
    sha: id, short_sha: id, message: `Commit ${id}`, author_name: "Test", author_email: "test@example.invalid",
    timestamp: 1, time_ago: "now", parent_shas: [], refs: [],
  };
}

function fixture() {
  const status = { headSha: "tip", files: [] as FileStatusInfo[], operation: null as RepositoryOperationInfo | null };
  const pages = new Map<number, CommitInfo[]>();
  const files = new Map<string, unknown[]>();
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "open_branch_workspace": return location;
      case "get_branch_workspace_status": return { ...status };
      case "get_branch_workspace_history": return pages.get(Number(args && "offset" in args ? args.offset : 0)) ?? [];
      case "get_commit_files": return files.get(String(args && "sha" in args ? args.sha : "")) ?? [];
      case "mutate_branch_workspace": return undefined;
      default: throw new Error(`Unexpected IPC command ${command}`);
    }
  });
  let api!: ReturnType<typeof useBranchWorkspaceColumn>;
  const wrapper = mount(defineComponent({ setup() {
    api = useBranchWorkspaceColumn(path, "refs/heads/topic");
    return () => h("div");
  } }));
  return { api, wrapper, status, pages, files };
}

function mutations() {
  return ipc.mock.calls.filter(([command]) => command === "mutate_branch_workspace").map(([, args]) => args);
}

enableAutoUnmount(afterEach);
beforeEach(() => {
  ipc.mockReset();
  review.mockReset().mockResolvedValue({ secretCheck: true, secretApproval: "reviewed-index" });
});
afterEach(() => {
  const toast = useToast();
  for (const { id } of [...toast.toasts.value]) toast.remove(id);
  vi.useRealTimers();
});

describe("Branch workspace column", () => {
  it("loads the selected branch worktree and separates staged, unstaged and duplicate conflicts", async () => {
    const f = fixture();
    const conflicted = { path: "conflict", status: "conflicted", staged: false, conflicted: true };
    f.status.files = [{ path: "index", status: "new", staged: true }, { path: "disk", status: "modified", staged: false }, conflicted, { ...conflicted, staged: true }];
    await f.api.open();
    expect(ipc).toHaveBeenNthCalledWith(1, "open_branch_workspace", { path, branchRef: "refs/heads/topic" });
    expect(ipc).toHaveBeenNthCalledWith(2, "get_branch_workspace_status", { path: location.path, branch: "topic" });
    expect(f.api.staged.value.map(file => file.path)).toEqual(["index"]);
    expect(f.api.unstaged.value.map(file => file.path)).toEqual(["disk"]);
    expect(f.api.conflicts.value).toHaveLength(1);
  });

  it("opens only once while the backend is still creating the worktree", async () => {
    const f = fixture();
    const pending = deferred<typeof location>();
    ipc.mockReturnValueOnce(pending.promise);
    const first = f.api.open();
    await f.api.open();
    expect(f.api.opening.value).toBe(true);
    expect(ipc).toHaveBeenCalledOnce();
    pending.resolve(location);
    await first;
    await f.api.open();
    expect(ipc.mock.calls.filter(([name]) => name === "open_branch_workspace")).toHaveLength(1);
  });

  it("uses a sentinel row to page history and stops requesting after the last page", async () => {
    const f = fixture();
    f.pages.set(0, Array.from({ length: 61 }, (_, i) => commit(String(i))));
    f.pages.set(60, [commit("60")]);
    await f.api.open();
    expect(f.api.commits.value).toHaveLength(60);
    expect(f.api.hasMore.value).toBe(true);
    await f.api.loadHistory();
    expect(f.api.commits.value.map(c => c.sha)).toEqual(Array.from({ length: 61 }, (_, i) => String(i)));
    const length = ipc.mock.calls.length;
    await f.api.loadHistory();
    expect(ipc.mock.calls).toHaveLength(length);
  });

  it("discards late history from the old tip when the branch moves", async () => {
    const f = fixture();
    await f.api.open();
    const pending = deferred<CommitInfo[]>();
    ipc.mockReturnValueOnce(pending.promise);
    const previous = f.api.loadHistory(true);
    f.status.headSha = "next-tip";
    f.pages.set(0, [commit("next-tip")]);
    await f.api.refresh();
    pending.resolve([commit("old-tip")]);
    await previous;
    expect(f.api.commits.value.map(c => c.sha)).toEqual(["next-tip"]);
  });

  it("shows history errors and allows refreshing them without reopening the repo", async () => {
    const f = fixture();
    await f.api.open();
    ipc.mockRejectedValueOnce(new Error("History unavailable"));
    await f.api.loadHistory(true);
    expect(f.api.historyError.value).toContain("History unavailable");
    f.pages.set(0, [commit("tip")]);
    await f.api.loadHistory(true);
    expect(f.api.historyError.value).toBeNull();
    expect(f.api.commits.value).toHaveLength(1);
  });

  it("drops outdated file responses after selecting another commit or clearing the selection", async () => {
    const f = fixture();
    await f.api.open();
    const pending = deferred<unknown[]>();
    ipc.mockReturnValueOnce(pending.promise);
    const old = f.api.selectCommit(commit("previous"));
    f.files.set("current", [{ path: "right.txt", status: "modified", additions: 1, deletions: 1 }]);
    await f.api.selectCommit(commit("current"));
    pending.resolve([{ path: "wrong.txt" }]);
    await old;
    expect(f.api.commitFiles.value.map(file => file.path)).toEqual(["right.txt"]);
    await f.api.selectCommit(null);
    expect(f.api.commitFiles.value).toEqual([]);
    expect(f.api.commitFilesLoading.value).toBe(false);
  });

  it("does not populate a disposed column when opening completes late", async () => {
    const f = fixture();
    const pending = deferred<typeof location>();
    ipc.mockReturnValueOnce(pending.promise);
    const opening = f.api.open();
    f.wrapper.unmount();
    pending.resolve(location);
    await opening;
    expect(f.api.location.value).toBeNull();
    expect(ipc).toHaveBeenCalledOnce();
  });

  it("stages only for its own checkout and ignores overlapping requests while busy", async () => {
    const f = fixture();
    await f.api.open();
    const pending = deferred<undefined>();
    ipc.mockReturnValueOnce(pending.promise);
    f.api.changeStage([], "stage");
    f.api.changeStage(["note.txt"], "stage");
    f.api.changeStage(["other.txt"], "unstage");
    await flushPromises();
    expect(mutations()).toEqual([{ path: location.path, branch: "topic", action: { kind: "stage", paths: ["note.txt"] } }]);
    pending.resolve(undefined);
    await flushPromises();
    expect(f.api.busy.value).toBe(false);
  });

  it("does not commit without an open checkout or when secret review is cancelled", async () => {
    const f = fixture();
    const done = vi.fn();
    await f.api.commit({ message: "Draft", allowEmpty: false, done });
    await f.api.open();
    review.mockResolvedValueOnce(null);
    await f.api.commit({ message: "Draft", allowEmpty: false, done });
    expect(done.mock.calls).toEqual([[false], [false]]);
    expect(mutations()).toEqual([]);
  });

  it("commits the exact reviewed message and snapshot on the selected branch", async () => {
    const f = fixture();
    await f.api.open();
    const done = vi.fn();
    await f.api.commit({ message: "Refine workspace", allowEmpty: true, done });
    expect(review).toHaveBeenCalledWith(location.path, expect.any(Function), expect.any(Function));
    expect(mutations()).toEqual([{ path: location.path, branch: "topic", action: {
      kind: "commit", message: "Refine workspace", allowEmpty: true, secretCheck: true, secretApproval: "reviewed-index",
    } }]);
    expect(done).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("refuses discard during an active merge but allows reviewed conflict resolution", async () => {
    const f = fixture();
    f.status.operation = { kind: "merge", message: "In progress" };
    await f.api.open();
    f.api.discard(["local.txt"]);
    expect(useToast().toasts.value.at(-1)?.message).toContain("active Git operation");
    expect(mutations()).toEqual([]);
    f.api.resolve("conflict.txt");
    await useToast().toasts.value.at(-1)?.actions?.find(action => action.label === "Keep base")?.onClick();
    expect(mutations()).toEqual([{ path: location.path, branch: "topic", action: { kind: "resolve", filePath: "conflict.txt", strategy: "theirs" } }]);
  });

  it("cancels a pending discard when the worktree state changes", async () => {
    vi.useFakeTimers();
    const f = fixture();
    await f.api.open();
    f.api.discard(["note.txt"]);
    expect(useToast().toasts.value.at(-1)?.actions?.[0]?.label).toBe("Undo");
    f.status.headSha = "newer";
    await f.api.refresh();
    await vi.runAllTimersAsync();
    expect(mutations()).toEqual([]);
  });
});

describe("Worktree removal", () => {
  it("uses case-insensitive drive and network paths but does not fold Linux paths", () => {
    expect(sameWorkspacePath("C:\\Repos\\Main\\", "c:/repos/main")).toBe(true);
    expect(sameWorkspacePath("\\\\server\\Share\\Repo", "\\\\SERVER\\SHARE\\repo")).toBe(true);
    expect(sameWorkspacePath("/Repos/Main", "/repos/main")).toBe(false);
    expect(isOriginalWorktree(path, { ...location, path: `${path}/` })).toBe(true);
    expect(isOriginalWorktree(path, { ...location, isPrimary: true })).toBe(true);
  });

  it("blocks removal of the primary checkout and can close a tab without deleting its directory", () => {
    const removed = vi.fn();
    const finish = vi.fn();
    const removal = useWorktreeRemoval(removed);
    removal.requestRemoval({ sourcePath: path, location: { ...location, isPrimary: true }, finish });
    expect(removal.pending.value).toBeNull();
    removal.requestRemoval({ sourcePath: path, location, finish });
    removal.closeOnly();
    expect(finish).toHaveBeenCalledOnce();
    expect(removed).not.toHaveBeenCalled();
    expect(ipc).not.toHaveBeenCalled();
  });

  it("keeps a failed removal open and removes only after a successful retry", async () => {
    const removed = vi.fn();
    const finish = vi.fn();
    const removal = useWorktreeRemoval(removed);
    const request = { sourcePath: path, location, finish };
    removal.requestRemoval(request);
    ipc.mockRejectedValueOnce(new Error("Untracked files exist")).mockResolvedValueOnce(undefined);
    await removal.remove();
    expect(removal.error.value).toContain("Untracked files exist");
    expect(removal.pending.value).toEqual(request);
    expect(finish).not.toHaveBeenCalled();
    await removal.remove();
    expect(ipc).toHaveBeenLastCalledWith("remove_branch_workspace", { path, worktreePath: location.path, branch: "topic" });
    expect(removal.pending.value).toBeNull();
    expect(removed).toHaveBeenCalledExactlyOnceWith(request);
    expect(finish).toHaveBeenCalledOnce();
  });
});
