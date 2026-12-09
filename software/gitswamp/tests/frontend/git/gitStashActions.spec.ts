import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStashActions } from "@/domain/git/composables/gitStashActions";
import { createGitState } from "@/domain/git/composables/gitState";
import { callTauri } from "@/domain/git/composables/gitCall";
import type { FileStatusInfo, StashInfo } from "@/types";
import type { useToast } from "@/shared/notifications/useToast";

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: vi.fn() }));
const ipc = vi.mocked(callTauri);

function stash(index: number, sha = `sha-${index}`): StashInfo {
  return { index, message: `message ${index}`, branch: "main", timestamp: "now", parent_sha: "p", stash_sha: sha };
}

function file(overrides: Partial<FileStatusInfo> = {}): FileStatusInfo {
  return { path: "a.ts", status: "modified", staged: false, ...overrides } as FileStatusInfo;
}

function fixture() {
  const state = createGitState();
  state.repoPath.value = "/repo";
  state.repoInfo.value = {
    path: "/repo", name: "repo", current_branch: "main", is_clean: false, head_sha: "head",
    remotes: [], operation: null,
  };
  const refresh = {
    refreshStatus: vi.fn(async () => {}),
    refreshStashes: vi.fn(async () => {}),
    selectStash: vi.fn(async () => {}),
  };
  const toast = {
    info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn(), action: vi.fn(),
    loading: vi.fn(() => 11), remove: vi.fn(),
  };
  const actions = createStashActions(state, refresh, toast as unknown as ReturnType<typeof useToast>);
  return { state, refresh, toast, actions };
}

beforeEach(() => {
  ipc.mockReset();
  ipc.mockResolvedValue("stashed" as never);
});

describe("stash push", () => {
  it("does nothing without a repository", async () => {
    const { actions, state, toast } = fixture();
    state.repoPath.value = "";
    await actions.stashPush();
    expect(ipc).not.toHaveBeenCalled();
    expect(toast.loading).not.toHaveBeenCalled();
  });

  it("refuses to stash with conflicts", async () => {
    const { actions, state, toast } = fixture();
    state.fileStatuses.value = [file({ conflicted: true })];
    await actions.stashPush();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("conflicts"));
    expect(ipc).not.toHaveBeenCalled();
  });

  it("creates an untracked-inclusive stash and clears statuses", async () => {
    const { actions, state, refresh, toast } = fixture();
    state.fileStatuses.value = [file({ status: "new" }), file({ path: "b.ts", staged: true })];
    state.selectedStash.value = stash(0);
    state.stashes.value = [stash(0), stash(1)];

    await actions.stashPush("wip", true);

    expect(ipc).toHaveBeenCalledWith("stash_push", { path: "/repo", message: "wip", includeUntracked: true });
    expect(state.terminalOutput.value.at(-1)).toContain('git stash push --include-untracked -m "wip"');
    expect(state.fileStatuses.value).toEqual([]);
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("Stash created with untracked files.", 2500);
    expect(toast.remove).toHaveBeenCalledWith(11);
    expect(state.error.value).toBeNull();
    expect(state.selectedStash.value).toEqual(stash(0));
  });

  it("keeps staged files when only tracked changes are stashed", async () => {
    const { actions, state, toast } = fixture();
    state.fileStatuses.value = [
      file({ path: "untracked.ts", status: "untracked", staged: false }),
      file({ path: "new.ts", status: "new", staged: false }),
      file({ path: "staged.ts", status: "modified", staged: true }),
      file({ path: "modified.ts", status: "modified", staged: false }),
    ];
    await actions.stashPush(undefined, false);
    expect(ipc).toHaveBeenCalledWith("stash_push", { path: "/repo", message: null, includeUntracked: false });
    expect(state.fileStatuses.value.map(entry => entry.path)).toEqual(["untracked.ts", "new.ts"]);
    expect(toast.success).toHaveBeenCalledWith("Tracked changes stashed.", 2500);
  });

  it("reports errors and still refreshes", async () => {
    const { actions, state, refresh, toast } = fixture();
    ipc.mockRejectedValueOnce("boom");
    await actions.stashPush();
    expect(state.error.value).toBe("boom");
    expect(state.terminalOutput.value.at(-1)).toContain("Error: boom");
    expect(toast.error).toHaveBeenCalledWith("Failed to create stash: boom");
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
  });

  it("ignores a result that resolves after the repository switched", async () => {
    const { actions, state, refresh } = fixture();
    let resolve: (value: unknown) => void = () => {};
    ipc.mockReturnValueOnce(new Promise((done) => { resolve = done; }) as never);
    const pending = actions.stashPush();
    state.repoPath.value = "/other";
    resolve("late");
    await pending;
    expect(refresh.refreshStatus).not.toHaveBeenCalled();
  });

  it("blocks a second stash operation while one is running", async () => {
    const { actions, toast } = fixture();
    let resolve: (value: unknown) => void = () => {};
    ipc.mockReturnValueOnce(new Promise((done) => { resolve = done; }) as never);
    const first = actions.stashPush();
    await actions.stashPush();
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("already running"));
    resolve("done");
    await first;
  });
});

describe("stash pop, apply and drop", () => {
  it("pops a stash and reports success", async () => {
    const { actions, state, refresh, toast } = fixture();
    await actions.stashPop(2);
    expect(ipc).toHaveBeenCalledWith("stash_pop", { path: "/repo", index: 2 });
    expect(state.terminalOutput.value.at(-1)).toContain("git stash pop stash@{2}");
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("stash@{2} popped.", 2500);
  });

  it("refuses pop with conflicts", async () => {
    const { actions, state, toast } = fixture();
    state.fileStatuses.value = [file({ conflicted: true })];
    await actions.stashPop();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Cannot pop"));
    expect(ipc).not.toHaveBeenCalled();
  });

  it("reports pop errors and refreshes", async () => {
    const { actions, state, refresh, toast } = fixture();
    ipc.mockRejectedValueOnce("bad stash");
    await actions.stashPop(1);
    expect(state.error.value).toBe("bad stash");
    expect(toast.error).toHaveBeenCalledWith("Failed to pop stash@{1}: bad stash");
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
  });

  it("applies a stash without dropping it", async () => {
    const { actions, state, refresh, toast } = fixture();
    await actions.stashApply(3);
    expect(ipc).toHaveBeenCalledWith("stash_apply", { path: "/repo", index: 3 });
    expect(state.terminalOutput.value.at(-1)).toContain("git stash apply stash@{3}");
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
    expect(toast.success).toHaveBeenCalledWith("stash@{3} applied.", 2500);
  });

  it("refuses apply with conflicts and reports apply errors", async () => {
    const { actions, state, refresh, toast } = fixture();
    state.fileStatuses.value = [file({ conflicted: true })];
    await actions.stashApply();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Cannot apply"));

    state.fileStatuses.value = [];
    ipc.mockRejectedValueOnce("apply failed");
    await actions.stashApply(1);
    expect(state.error.value).toBe("apply failed");
    expect(toast.error).toHaveBeenCalledWith("Failed to apply stash@{1}: apply failed");
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
  });

  it("drops a stash and clears the selection when the stash disappears", async () => {
    const { actions, state, refresh, toast } = fixture();
    state.selectedStash.value = stash(4);
    state.stashes.value = [];

    await actions.stashDrop(4);

    expect(ipc).toHaveBeenCalledWith("stash_drop", { path: "/repo", index: 4 });
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
    expect(refresh.selectStash).toHaveBeenCalledWith(null);
    expect(toast.success).toHaveBeenCalledWith("stash@{4} dropped.", 2500);
  });

  it("keeps a selected stash when it still exists after dropping another", async () => {
    const { actions, state, refresh } = fixture();
    state.selectedStash.value = stash(1);
    state.stashes.value = [stash(1)];

    await actions.stashDrop(0);

    expect(refresh.selectStash).not.toHaveBeenCalled();
    expect(state.selectedStash.value).toEqual(stash(1));
  });

  it("reports drop errors without refreshing status", async () => {
    const { actions, state, refresh, toast } = fixture();
    ipc.mockRejectedValueOnce("drop failed");
    await actions.stashDrop();
    expect(state.error.value).toBe("drop failed");
    expect(toast.error).toHaveBeenCalledWith("Failed to drop stash@{0}.");
    expect(refresh.refreshStatus).not.toHaveBeenCalled();
    expect(refresh.refreshStashes).not.toHaveBeenCalled();
  });

  it("skips drop when no repository is open", async () => {
    const { actions, state, toast } = fixture();
    state.repoPath.value = "";
    await actions.stashDrop();
    expect(ipc).not.toHaveBeenCalled();
    expect(toast.loading).not.toHaveBeenCalled();
  });
});

describe("restore selected stash files", () => {
  const target = stash(5, "target-sha");

  it("skips when there is no repository, no files, or conflicts", async () => {
    const { actions, state, toast } = fixture();
    await actions.restoreSelectedStash(target, [], false);
    state.repoPath.value = "";
    await actions.restoreSelectedStash(target, ["a.ts"], false);
    state.repoPath.value = "/repo";
    state.fileStatuses.value = [file({ conflicted: true })];
    await actions.restoreSelectedStash(target, ["a.ts"], false);
    expect(ipc).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith("Resolve existing conflicts before restoring stash files.");
  });

  it("restores files and keeps the stash selected when not popping", async () => {
    const { actions, state, refresh, toast } = fixture();
    state.selectedStash.value = target;
    ipc.mockResolvedValueOnce({ message: "Restored 1 file" } as never);

    await actions.restoreSelectedStash(target, ["a.ts"], false);

    expect(ipc).toHaveBeenCalledWith("restore_selected_stash", {
      path: "/repo", index: 5, sha: "target-sha", paths: ["a.ts"], pop: false,
    });
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshStashes).not.toHaveBeenCalled();
    expect(refresh.selectStash).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith("Restored 1 file");
  });

  it("selects the remainder stash after a popping restore", async () => {
    const { actions, state, refresh } = fixture();
    state.selectedStash.value = target;
    state.stashes.value = [stash(6, "remainder"), stash(5, "target-sha")];
    ipc.mockResolvedValueOnce({ message: "Restored", remainder: "remainder" } as never);

    await actions.restoreSelectedStash(target, ["a.ts", "b.ts"], true);

    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
    expect(refresh.selectStash).toHaveBeenCalledWith(stash(6, "remainder"));
  });

  it("selects null when the popping restore leaves no remainder", async () => {
    const { actions, state, refresh } = fixture();
    state.selectedStash.value = target;
    ipc.mockResolvedValueOnce({ message: "Restored" } as never);
    await actions.restoreSelectedStash(target, ["a.ts"], true);
    expect(refresh.selectStash).toHaveBeenCalledWith(null);
  });

  it("ignores remainder selection when a different stash is selected", async () => {
    const { actions, state, refresh } = fixture();
    state.selectedStash.value = stash(9, "other");
    ipc.mockResolvedValueOnce({ message: "Restored", remainder: "remainder" } as never);
    await actions.restoreSelectedStash(target, ["a.ts"], true);
    expect(refresh.selectStash).not.toHaveBeenCalled();
  });

  it("reports restore failures and refreshes", async () => {
    const { actions, state, refresh, toast } = fixture();
    ipc.mockRejectedValueOnce("restore failed");
    await actions.restoreSelectedStash(target, ["a.ts"], false);
    expect(state.error.value).toBe("restore failed");
    expect(toast.error).toHaveBeenCalledWith("restore failed");
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
  });
});
