import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGitState } from "@/domain/git/composables/gitState";
import { createTokenActions } from "@/domain/git/composables/gitTokenActions";
import { createWatcherActions } from "@/domain/git/composables/gitWatcherActions";
import { statusHash } from "@/domain/git/composables/gitHelpers";
import type { CommitInfo, FileStatusInfo } from "@/types";

const call = vi.hoisted(() => vi.fn());

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: call }));

beforeEach(() => {
  call.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("token actions", () => {
  it("loads saved and provider tokens and backfills github", async () => {
    const state = createGitState();
    call.mockImplementation(async (command: string, args?: { provider?: string }) => {
      if (command === "load_token") return "gh-token";
      if (command === "load_provider_token" && args?.provider === "gitlab") return "gl-token";
      if (command === "load_provider_token") return null;
      return null;
    });
    const actions = createTokenActions(state);
    await actions.loadSavedToken();
    expect(state.githubToken.value).toBe("gh-token");
    expect(state.providerTokens.value.github).toBe("gh-token");
    await actions.loadProviderTokens();
    expect(state.providerTokens.value.gitlab).toBe("gl-token");
    expect(state.providerTokens.value.bitbucket).toBeNull();
  });

  it("tolerates token load failures and backfills from provider tokens", async () => {
    const state = createGitState();
    call.mockImplementation(async (command: string, args?: { provider?: string }) => {
      if (command === "load_token") throw "no saved token";
      if (command === "load_provider_token" && args?.provider === "github") return "provider-github";
      if (command === "load_provider_token" && args?.provider === "azure") throw "boom";
      return null;
    });
    const actions = createTokenActions(state);
    await actions.loadSavedToken();
    expect(state.githubToken.value).toBeNull();
    await actions.loadProviderTokens();
    expect(state.githubToken.value).toBe("provider-github");
    expect(state.providerTokens.value.azure).toBeNull();
  });

  it("loads the git path and falls back when missing", async () => {
    const state = createGitState();
    const actions = createTokenActions(state);
    call.mockResolvedValueOnce("/usr/bin/git");
    await actions.loadGitPath();
    expect(state.gitPath.value).toBe("/usr/bin/git");
    call.mockRejectedValueOnce(new Error("missing"));
    await actions.loadGitPath();
    expect(state.gitPath.value).toBe("not found");
  });

  it("saves and deletes the github token", async () => {
    const state = createGitState();
    const actions = createTokenActions(state);
    call.mockResolvedValue(undefined);
    await actions.saveToken("abc");
    expect(call).toHaveBeenCalledWith("save_token", { token: "abc" });
    expect(state.githubToken.value).toBe("abc");
    expect(state.providerTokens.value.github).toBe("abc");
    await actions.deleteToken();
    expect(call).toHaveBeenCalledWith("delete_token");
    expect(state.githubToken.value).toBeNull();
  });

  it("records token save and delete failures", async () => {
    const state = createGitState();
    const actions = createTokenActions(state);
    call.mockRejectedValueOnce("save failed");
    await actions.saveToken("abc");
    expect(state.error.value).toBe("save failed");
    call.mockRejectedValueOnce("delete failed");
    await actions.deleteToken();
    expect(state.error.value).toBe("delete failed");
  });

  it("saves provider tokens and mirrors github into the legacy token", async () => {
    const state = createGitState();
    const actions = createTokenActions(state);
    call.mockResolvedValue(undefined);
    await actions.saveProviderToken("gitlab", "gl");
    expect(state.providerTokens.value.gitlab).toBe("gl");
    expect(call).not.toHaveBeenCalledWith("save_token", expect.anything());
    await actions.saveProviderToken("github", "gh");
    expect(state.githubToken.value).toBe("gh");
    expect(call).toHaveBeenCalledWith("save_token", { token: "gh" });
  });

  it("deletes provider tokens and mirrors github", async () => {
    const state = createGitState();
    state.providerTokens.value.github = "gh";
    state.githubToken.value = "gh";
    const actions = createTokenActions(state);
    call.mockResolvedValue(undefined);
    await actions.deleteProviderToken("bitbucket");
    expect(state.providerTokens.value.bitbucket).toBeNull();
    expect(state.githubToken.value).toBe("gh");
    await actions.deleteProviderToken("github");
    expect(state.githubToken.value).toBeNull();
    expect(call).toHaveBeenCalledWith("delete_token");
  });

  it("records provider token failures", async () => {
    const state = createGitState();
    const actions = createTokenActions(state);
    call.mockRejectedValueOnce("provider save failed");
    await actions.saveProviderToken("azure", "x");
    expect(state.error.value).toBe("provider save failed");
    call.mockRejectedValueOnce("provider delete failed");
    await actions.deleteProviderToken("azure");
    expect(state.error.value).toBe("provider delete failed");
  });

  it("reloads saved and provider tokens together", async () => {
    const state = createGitState();
    const actions = createTokenActions(state);
    call.mockResolvedValue(null);
    await actions.reloadAuthTokens();
    expect(call).toHaveBeenCalledWith("load_token");
    expect(call).toHaveBeenCalledWith("load_provider_token", { provider: "github" });
    expect(call).toHaveBeenCalledWith("load_provider_token", { provider: "bitbucket-dc" });
  });
});

describe("watcher actions", () => {
  const status = (path: string): FileStatusInfo => ({ path, status: "modified", staged: false, conflicted: false });
  const commit = (sha: string): CommitInfo => ({
    sha, short_sha: sha.slice(0, 7), message: "msg", author_name: "a", author_email: "a@b.c",
    timestamp: 1, time_ago: "now", parent_shas: [], refs: [],
  });

  function setup() {
    const state = createGitState();
    const refreshCommits = vi.fn(async () => {});
    const refreshBranches = vi.fn(async () => {});
    const actions = createWatcherActions(state, { refreshCommits, refreshBranches });
    return { state, actions, refreshCommits, refreshBranches };
  }

  it("polls on an interval and stops cleanly", async () => {
    vi.useFakeTimers();
    const { state, actions } = setup();
    state.repoPath.value = "/repo";
    call.mockResolvedValue([]);
    actions.startFileWatcher();
    await vi.advanceTimersByTimeAsync(2000);
    expect(call).toHaveBeenCalledWith("get_status", { path: "/repo" });
    actions.stopFileWatcher();
    call.mockClear();
    await vi.advanceTimersByTimeAsync(4000);
    expect(call).not.toHaveBeenCalled();
    actions.stopFileWatcher();
  });

  it("does nothing without an active repository", async () => {
    vi.useFakeTimers();
    const { actions } = setup();
    actions.startFileWatcher();
    await vi.advanceTimersByTimeAsync(2000);
    expect(call).not.toHaveBeenCalled();
    actions.stopFileWatcher();
  });

  it("stops early when the repository changes while polling", async () => {
    vi.useFakeTimers();
    const { state, actions } = setup();
    state.repoPath.value = "/repo";
    call.mockImplementationOnce(async () => {
      state.repoPath.value = "/other";
      return [status("a.ts")];
    });
    actions.startFileWatcher();
    await vi.advanceTimersByTimeAsync(2000);
    expect(state.fileStatuses.value).toEqual([]);
    expect(state.diskStatusReady.value).toBe(false);
    actions.stopFileWatcher();
  });

  it("skips updates when the status hash is unchanged", async () => {
    vi.useFakeTimers();
    const { state, actions, refreshCommits } = setup();
    const statuses = [status("a.ts")];
    state.repoPath.value = "/repo";
    state.lastStatusHash.value = statusHash(statuses);
    call.mockResolvedValue(statuses);
    actions.startFileWatcher();
    await vi.advanceTimersByTimeAsync(2000);
    expect(state.diskStatusReady.value).toBe(true);
    expect(state.fileStatuses.value).toEqual([]);
    expect(call).not.toHaveBeenCalledWith("get_commits", expect.anything());
    expect(refreshCommits).not.toHaveBeenCalled();
    actions.stopFileWatcher();
  });

  it("updates status and refreshes history when the top commit changed", async () => {
    vi.useFakeTimers();
    const { state, actions, refreshCommits, refreshBranches } = setup();
    const statuses = [status("b.ts")];
    state.repoPath.value = "/repo";
    state.commits.value = [commit("old")];
    call.mockImplementation(async (command: string) => {
      if (command === "get_status") return statuses;
      if (command === "get_commits") return [commit("new")];
      return null;
    });
    actions.startFileWatcher();
    await vi.advanceTimersByTimeAsync(2000);
    expect(state.fileStatuses.value).toEqual(statuses);
    expect(state.lastStatusHash.value).toBe(statusHash(statuses));
    expect(refreshCommits).toHaveBeenCalledOnce();
    expect(refreshBranches).toHaveBeenCalledOnce();
    actions.stopFileWatcher();
  });

  it("does not refresh when the top commit matches", async () => {
    vi.useFakeTimers();
    const { state, actions, refreshCommits, refreshBranches } = setup();
    state.repoPath.value = "/repo";
    state.commits.value = [commit("same")];
    call.mockImplementation(async (command: string) => {
      if (command === "get_status") return [status("c.ts")];
      if (command === "get_commits") return [commit("same")];
      return null;
    });
    actions.startFileWatcher();
    await vi.advanceTimersByTimeAsync(2000);
    expect(refreshCommits).not.toHaveBeenCalled();
    expect(refreshBranches).not.toHaveBeenCalled();
    actions.stopFileWatcher();
  });

  it("aborts when the repository changes during the commit check", async () => {
    vi.useFakeTimers();
    const { state, actions, refreshCommits } = setup();
    state.repoPath.value = "/repo";
    call.mockImplementation(async (command: string) => {
      if (command === "get_status") return [status("d.ts")];
      if (command === "get_commits") {
        state.repoPath.value = "/other";
        return [commit("new")];
      }
      return null;
    });
    actions.startFileWatcher();
    await vi.advanceTimersByTimeAsync(2000);
    expect(refreshCommits).not.toHaveBeenCalled();
    actions.stopFileWatcher();
  });

  it("swallows polling errors", async () => {
    vi.useFakeTimers();
    const { state, actions } = setup();
    state.repoPath.value = "/repo";
    call.mockRejectedValue(new Error("offline"));
    actions.startFileWatcher();
    await vi.advanceTimersByTimeAsync(2000);
    actions.stopFileWatcher();
    expect(call).toHaveBeenCalled();
  });

  it("ignores overlapping ticks while a poll is in flight", async () => {
    vi.useFakeTimers();
    const { state, actions } = setup();
    state.repoPath.value = "/repo";
    let resolveStatus: ((value: FileStatusInfo[]) => void) | undefined;
    call.mockImplementationOnce(() => new Promise<FileStatusInfo[]>(resolve => { resolveStatus = resolve; }));
    actions.startFileWatcher();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(call).toHaveBeenCalledOnce();
    resolveStatus?.([]);
    await vi.advanceTimersByTimeAsync(0);
    actions.stopFileWatcher();
  });
});
