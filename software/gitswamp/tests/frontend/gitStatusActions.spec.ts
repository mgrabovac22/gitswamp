import { beforeEach, describe, expect, it, vi } from "vitest";
import { callTauri } from "@/domain/git/composables/gitCall";
import { statusHash } from "@/domain/git/composables/gitHelpers";
import { createGitState } from "@/domain/git/composables/gitState";
import { createStatusActions } from "@/domain/git/composables/gitStatusActions";
import { checkCommitSecrets } from "@/domain/git/composables/secretCommitGuard";
import { publishOperationPreview } from "@/shared/notifications/gitOperationPreview";
import { useToast } from "@/shared/notifications/useToast";
import type { FileStatusInfo, RepositoryOperationInfo } from "@/types";

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: vi.fn() }));
vi.mock("@/domain/git/composables/secretCommitGuard", () => ({ checkCommitSecrets: vi.fn() }));
vi.mock("@/shared/notifications/gitOperationPreview", () => ({ publishOperationPreview: vi.fn() }));

const invoke = vi.mocked(callTauri);
const preflight = vi.mocked(checkCommitSecrets);

function file(path: string, staged = false, status = "modified"): FileStatusInfo {
  return { path, staged, status, conflicted: status === "conflicted" };
}

function fixture(operation: RepositoryOperationInfo | null = null) {
  const state = createGitState();
  state.repoPath.value = "/repos/test";
  state.repoInfo.value = { path: "/repos/test", name: "test", current_branch: "main", head_sha: "before", is_clean: false, remotes: [], operation };
  const refresh = {
    requestAbortOperation: vi.fn(), getDestructiveContext: vi.fn(() => "test:before"),
    refreshStatus: vi.fn(async () => {}), requestStatusValidation: vi.fn(),
    refreshCommits: vi.fn(async () => {}), refreshBranches: vi.fn(async () => {}),
    refreshStashes: vi.fn(async () => {}), refreshRepoInfo: vi.fn(async () => {}),
  };
  const toast = {
    ...useToast(), action: vi.fn<ReturnType<typeof useToast>["action"]>(() => 31),
    loading: vi.fn(() => 32), remove: vi.fn(), error: vi.fn(), success: vi.fn(),
  };
  const click = async (label: string) => {
    const button = toast.action.mock.lastCall?.[2].find(action => action.label === label);
    if (!button) throw new Error(`No toast action for ${label}`);
    await button.onClick();
  };
  return { state, refresh, toast, click, actions: createStatusActions(state, refresh, toast) };
}

beforeEach(() => {
  vi.clearAllMocks();
  invoke.mockReset().mockResolvedValue("ok");
  preflight.mockReset().mockResolvedValue({ secretCheck: false, secretApproval: "snapshot" });
});

describe("Working change actions", () => {
  it("does not send an empty batch or mutate a closed repository", async () => {
    const f = fixture();
    await f.actions.stageAll();
    await f.actions.unstageAll();
    await f.actions.discardAll();
    f.state.repoPath.value = "";
    await f.actions.stageFile("gone.txt");
    await f.actions.unstageFile("gone.txt");
    await f.actions.discardFile("gone.txt");
    expect(invoke).not.toHaveBeenCalled();
    expect(f.refresh.requestStatusValidation).not.toHaveBeenCalled();
  });

  it("only stages unstaged non-conflicted paths and collapses two versions of the same file", async () => {
    const f = fixture();
    const conflict = file("conflict.txt", false, "conflicted");
    f.state.fileStatuses.value = [file("note.txt", true), file("note.txt", false, "deleted"), file("draft.txt", false, "new"), conflict];
    await f.actions.stageAll();

    expect(invoke).toHaveBeenCalledExactlyOnceWith("stage_files", { path: "/repos/test", filePaths: ["note.txt", "draft.txt"] });
    expect(f.state.fileStatuses.value).toEqual([file("note.txt", true, "deleted"), file("draft.txt", true, "new"), conflict]);
    expect(f.state.lastStatusHash.value).toBe(statusHash(f.state.fileStatuses.value));
    expect(f.refresh.requestStatusValidation).toHaveBeenCalledOnce();
  });

  it("unstages a staged-only file and keeps the newer unstaged row of a mixed file", async () => {
    const f = fixture();
    f.state.fileStatuses.value = [file("staged.txt", true), file("mixed.txt", true), file("mixed.txt", false, "deleted")];
    await f.actions.unstageAll();
    expect(f.state.fileStatuses.value).toEqual([file("staged.txt"), file("mixed.txt", false, "deleted")]);
  });

  it("discards only the unstaged version of a path", async () => {
    const f = fixture();
    f.state.fileStatuses.value = [file("mixed.txt", true), file("mixed.txt"), file("draft.txt")];
    await f.actions.discardFile("mixed.txt");
    expect(f.state.fileStatuses.value).toEqual([file("mixed.txt", true), file("draft.txt")]);
    await f.actions.discardAll();
    expect(f.state.fileStatuses.value).toEqual([file("mixed.txt", true)]);
  });

  it.each(["stageFile", "unstageFile", "discardFile"] as const)("does not hide changes if %s fails", async action => {
    const f = fixture();
    const original = [file("file.txt"), file("file.txt", true)];
    f.state.fileStatuses.value = original;
    invoke.mockRejectedValueOnce(new Error("Cannot update index"));

    await f.actions[action]("file.txt");

    expect(f.state.fileStatuses.value).toEqual(original);
    expect(f.state.error.value).toContain("Cannot update index");
    expect(f.refresh.requestStatusValidation).not.toHaveBeenCalled();
  });

  it.each(["merge", "cherry-pick"] as const)("asks before discarding during a %s", async kind => {
    const f = fixture({ kind, message: "In progress" });
    await f.actions.discardAll();
    await f.click("Keep working");
    expect(invoke).not.toHaveBeenCalled();
    expect(f.refresh.requestAbortOperation).not.toHaveBeenCalled();
    await f.click(`Abort ${kind}`);
    expect(f.refresh.requestAbortOperation).toHaveBeenCalledExactlyOnceWith(kind);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("ignores an abort action after the operation context changes", async () => {
    const f = fixture({ kind: "merge", message: "In progress" });
    await f.actions.discardFile("file.txt");
    f.refresh.getDestructiveContext.mockReturnValue("test:after");
    await f.click("Abort merge");
    expect(f.refresh.requestAbortOperation).not.toHaveBeenCalled();
  });

  it("does not start abort while another action is busy", async () => {
    const f = fixture({ kind: "cherry-pick", message: "In progress" });
    await f.actions.discardFile("file.txt");
    f.state.loading.value = true;
    await f.click("Abort cherry-pick");
    expect(f.refresh.requestAbortOperation).not.toHaveBeenCalled();
  });

  it("ignores a bulk conflict action after HEAD moves", async () => {
    const f = fixture();
    f.state.fileStatuses.value = [file("conflict.txt", false, "conflicted")];
    f.actions.resolveAllConflicts();
    f.state.repoInfo.value!.head_sha = "new-head";
    await f.click("Keep base");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("runs one bulk conflict resolution and refreshes the result", async () => {
    const f = fixture({ kind: "rebase", message: "Resolve", visual_rebase: true });
    f.state.fileStatuses.value = [file("conflict.txt", false, "conflicted"), file("other.txt", false, "conflicted")];
    f.actions.resolveAllConflicts();
    expect(f.toast.action.mock.lastCall?.[4]).toContain("rebased version");
    await f.click("Keep modified");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("resolve_all_conflicts", { path: "/repos/test", strategy: "keep-modified" });
    expect(f.refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(f.state.loading.value).toBe(false);
  });

  it("keeps the bulk conflict action retryable after an error", async () => {
    const f = fixture();
    f.state.fileStatuses.value = [file("conflict.txt", false, "conflicted")];
    invoke.mockRejectedValueOnce("Cannot write index");
    f.actions.resolveAllConflicts();
    await f.click("Keep base");
    expect(f.state.loading.value).toBe(false);
    expect(f.toast.success).not.toHaveBeenCalled();
    expect(f.toast.error).toHaveBeenCalledWith(expect.stringContaining("Cannot write index"));
    await f.click("Keep base");
    expect(f.refresh.refreshStatus).toHaveBeenCalledOnce();
  });

  it("does not apply a single-file confirmation after changing repositories", async () => {
    const f = fixture();
    f.actions.promptResolveConflict("conflict.txt");
    f.state.repoPath.value = "/repos/other";
    await f.click("Keep base");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("does not show a success toast if a single conflict command fails", async () => {
    const f = fixture();
    invoke.mockRejectedValueOnce("Conflict changed");
    f.actions.promptResolveConflict("removed.txt");
    await f.click("Delete file");
    expect(f.toast.error).toHaveBeenCalledExactlyOnceWith("Resolve conflict failed: Conflict changed");
    expect(f.toast.success).not.toHaveBeenCalled();
  });
});

describe("Commit and stash recovery actions", () => {
  it("does not dispatch a commit when review is cancelled or the repo changes", async () => {
    const f = fixture();
    preflight.mockResolvedValueOnce(null);
    expect(await f.actions.commitChanges("Draft")).toBe(false);
    preflight.mockImplementationOnce(async () => {
      f.state.repoPath.value = "/repos/other";
      return { secretCheck: true, secretApproval: "other" };
    });
    expect(await f.actions.commitChanges("Draft")).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("publishes a merge preview only for the confirmed resulting HEAD", async () => {
    const f = fixture({ kind: "merge", message: "In progress" });
    invoke.mockResolvedValueOnce("merged-tip");
    f.refresh.refreshRepoInfo.mockImplementationOnce(async () => { f.state.repoInfo.value!.head_sha = "merged-tip"; });
    expect(await f.actions.commitChanges("Merge reviewed changes")).toBe(true);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("create_commit", {
      path: "/repos/test", message: "Merge reviewed changes", allowEmpty: false, secretCheck: false, secretApproval: "snapshot",
    });
    expect(publishOperationPreview).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "merge", resultSha: "merged-tip" }));
  });

  it("keeps recovery retryable and refreshes actual status if stash restore fails", async () => {
    const f = fixture();
    invoke.mockRejectedValueOnce("Has conflicts");
    expect(await f.actions.restorePullSafetyStash()).toBe(false);
    expect(f.toast.error).toHaveBeenCalledWith(expect.stringContaining("stash was kept"), 12000);
    expect(f.refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(f.refresh.refreshStashes).toHaveBeenCalledOnce();
    expect(f.toast.remove).toHaveBeenCalledExactlyOnceWith(32);
  });

  it("offers to restore a safety stash after merge without applying it automatically", async () => {
    const f = fixture({ kind: "merge", message: "In progress" });
    f.state.stashes.value = [{ index: 0, branch: "main", message: "GitSwamp pull safety test", timestamp: "", parent_sha: "before", stash_sha: "stash" }];
    expect(await f.actions.commitChanges("Merge")).toBe(true);
    expect(invoke).toHaveBeenCalledOnce();
    await f.click("Keep in Stash");
    expect(invoke).toHaveBeenCalledOnce();
    await f.click("Restore Changes");
    expect(invoke).toHaveBeenLastCalledWith("restore_pull_safety_stash", { path: "/repos/test" });
  });

  it("does not overwrite UI state when a successful commit returns after switching repositories", async () => {
    const f = fixture();
    invoke.mockImplementationOnce(async <T>() => {
      f.state.repoPath.value = "/repos/other";
      return "committed-sha" as T;
    });
    expect(await f.actions.commitChanges("Message")).toBe(true);
    expect(f.refresh.refreshRepoInfo).not.toHaveBeenCalled();
    expect(f.refresh.refreshStatus).not.toHaveBeenCalled();
  });

  it("blocks amend while there are unresolved conflicts", async () => {
    const f = fixture();
    f.state.fileStatuses.value = [file("conflict.txt", false, "conflicted")];
    expect(await f.actions.amendLastCommit({ message: "Amended", resetAuthor: false, signoff: false })).toBe(false);
    expect(preflight).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refreshes the current repo after amend and sends the reviewed snapshot", async () => {
    const f = fixture();
    const updated = { ...f.state.repoInfo.value!, head_sha: "amended-sha" };
    invoke.mockResolvedValueOnce("amended").mockResolvedValueOnce(updated);
    expect(await f.actions.amendLastCommit({ message: "Amended", resetAuthor: true, signoff: true })).toBe(true);
    expect(invoke).toHaveBeenNthCalledWith(1, "amend_commit", expect.objectContaining({ resetAuthor: true, signoff: true, secretApproval: "snapshot" }));
    expect(f.state.repoInfo.value?.head_sha).toBe("amended-sha");
    expect(f.state.loading.value).toBe(false);
  });
});
