import { beforeEach, describe, expect, it, vi } from "vitest";
import { createGhostActions } from "@/domain/git/composables/gitGhostActions";
import { createGitState } from "@/domain/git/composables/gitState";
import { callTauri } from "@/domain/git/composables/gitCall";
import type { useToast } from "@/shared/notifications/useToast";

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: vi.fn() }));
const ipc = vi.mocked(callTauri);

const repoInfo = {
  path: "/repo", name: "repo", current_branch: "ghost/main", is_clean: true, head_sha: "head",
  remotes: [], operation: null,
};

const ghostState = { active: true, base_branch: "main", ghost_branch: "ghost/main" };

function fixture() {
  const state = createGitState();
  state.repoPath.value = "/repo";
  const refresh = {
    refreshCommits: vi.fn(async () => {}),
    refreshBranches: vi.fn(async () => {}),
    refreshStatus: vi.fn(async () => {}),
  };
  const toast = { success: vi.fn(), error: vi.fn() };
  const actions = createGhostActions(state, refresh, toast as unknown as ReturnType<typeof useToast>);
  return { state, refresh, toast, actions };
}

beforeEach(() => {
  ipc.mockReset();
  ipc.mockImplementation(async (name) => {
    if (name === "get_repo_info") return repoInfo;
    if (name === "start_ghost_branch" || name === "get_ghost_branch_state") return ghostState;
    return "done";
  });
});

describe("ghost branch state", () => {
  it("resets to empty state without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    state.ghostBranchState.value = ghostState;
    await actions.refreshGhostBranchState();
    expect(ipc).not.toHaveBeenCalled();
    expect(state.ghostBranchState.value).toEqual({ active: false, base_branch: "", ghost_branch: "" });
  });

  it("loads the ghost branch state from the backend", async () => {
    const { actions, state } = fixture();
    await actions.refreshGhostBranchState();
    expect(ipc).toHaveBeenCalledWith("get_ghost_branch_state", { path: "/repo" });
    expect(state.ghostBranchState.value).toEqual(ghostState);
  });

  it("falls back to empty state when loading fails", async () => {
    const { actions, state } = fixture();
    ipc.mockRejectedValueOnce("nope");
    state.ghostBranchState.value = ghostState;
    await actions.refreshGhostBranchState();
    expect(state.ghostBranchState.value).toEqual({ active: false, base_branch: "", ghost_branch: "" });
  });

  it("ignores a stale response after the repository changed", async () => {
    const { actions, state } = fixture();
    let resolve: (value: unknown) => void = () => {};
    ipc.mockReturnValueOnce(new Promise((done) => { resolve = done; }) as never);
    const pending = actions.refreshGhostBranchState();
    state.repoPath.value = "/other";
    resolve(ghostState);
    await pending;
    expect(state.ghostBranchState.value).toEqual({ active: false, base_branch: "", ghost_branch: "" });
  });
});

describe("ghost branch mutations", () => {
  it("starts ghost mode and refreshes dependent state", async () => {
    const { actions, state, refresh, toast } = fixture();
    await actions.startGhostBranch();
    expect(ipc).toHaveBeenCalledWith("start_ghost_branch", { path: "/repo" });
    expect(ipc).toHaveBeenCalledWith("get_repo_info", { path: "/repo" });
    expect(refresh.refreshCommits).toHaveBeenCalledOnce();
    expect(refresh.refreshBranches).toHaveBeenCalledOnce();
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(state.ghostBranchState.value).toEqual(ghostState);
    expect(state.loading.value).toBe(false);
    expect(toast.success).toHaveBeenCalledWith("Ghost mode enabled on ghost/main");
  });

  it("reports start failures and releases loading", async () => {
    const { actions, state, toast } = fixture();
    ipc.mockRejectedValueOnce("cannot start");
    await actions.startGhostBranch();
    expect(state.error.value).toBe("cannot start");
    expect(state.loading.value).toBe(false);
    expect(toast.error).toHaveBeenCalledWith("Ghost mode failed: cannot start");
  });

  it("does nothing without a repository", async () => {
    const { actions, state } = fixture();
    state.repoPath.value = "";
    await actions.startGhostBranch();
    await actions.materializeGhostBranch("work");
    await actions.discardGhostBranch();
    expect(ipc).not.toHaveBeenCalled();
  });

  it("materializes a ghost branch and falls back to a default success message", async () => {
    const { actions, state, toast } = fixture();
    await actions.materializeGhostBranch("work");
    expect(ipc).toHaveBeenCalledWith("materialize_ghost_branch", { path: "/repo", name: "work" });
    expect(toast.success).toHaveBeenCalledWith("done");
    expect(state.loading.value).toBe(false);
  });

  it("uses the default materialize message when the backend returns an empty string", async () => {
    const { actions, toast } = fixture();
    ipc.mockImplementation(async (name) => (name === "materialize_ghost_branch" ? "" : repoInfo) as never);
    await actions.materializeGhostBranch("work");
    expect(toast.success).toHaveBeenCalledWith("Ghost branch materialized.");
  });

  it("reports materialize failures", async () => {
    const { actions, state, toast } = fixture();
    ipc.mockRejectedValueOnce("materialize failed");
    await actions.materializeGhostBranch("work");
    expect(state.error.value).toBe("materialize failed");
    expect(toast.error).toHaveBeenCalledWith("Materialize failed: materialize failed");
    expect(state.loading.value).toBe(false);
  });

  it("discards a ghost branch", async () => {
    const { actions, toast } = fixture();
    await actions.discardGhostBranch();
    expect(ipc).toHaveBeenCalledWith("discard_ghost_branch", { path: "/repo" });
    expect(toast.success).toHaveBeenCalledWith("done");
  });

  it("uses a default discard message and reports discard failures", async () => {
    const { actions, state, toast } = fixture();
    ipc.mockImplementationOnce(async () => "" as never);
    await actions.discardGhostBranch();
    expect(toast.success).toHaveBeenCalledWith("Ghost branch discarded.");

    ipc.mockRejectedValueOnce("discard failed");
    await actions.discardGhostBranch();
    expect(state.error.value).toBe("discard failed");
    expect(toast.error).toHaveBeenCalledWith("Discard ghost failed: discard failed");
    expect(state.loading.value).toBe(false);
  });
});
