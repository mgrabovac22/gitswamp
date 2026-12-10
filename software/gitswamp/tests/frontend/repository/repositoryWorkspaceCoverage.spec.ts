import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick, ref } from "vue";
import RepositoryWorkspace from "@/view/repository/RepositoryWorkspace.vue";
import type { useGit } from "@/domain/git/UseGit";
import type { BranchInfo, CommitInfo, FileStatusInfo, RepoInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "/work", documentDir: async () => "/work" }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

enableAutoUnmount(afterEach);

const headSha = "h".repeat(40);
const rootSha = "r".repeat(40);
const commit = (sha: string, refs: string[], message = "commit"): CommitInfo => ({
  sha, short_sha: sha.slice(0, 7), parent_shas: [], refs, message,
  author_name: "Ana", author_email: "ana@example.invalid", timestamp: 1, time_ago: "now",
});
const branch = (name: string, extra: Partial<BranchInfo> = {}): BranchInfo => ({
  name, is_head: false, is_remote: false, upstream: null, ahead: 0, behind: 0, ...extra,
});
const file = (path: string, status = "modified", staged = true): FileStatusInfo => ({ path, status, staged });
const repoInfo = (overrides: Partial<RepoInfo> = {}): RepoInfo => ({
  path: "/work/repo", name: "repo", current_branch: "main", is_clean: true,
  head_sha: headSha, remotes: [], operation: null, ...overrides,
});

function fakeGit() {
  return {
    repoPath: ref("/work/repo"), repoInfo: ref<RepoInfo | null>(repoInfo()),
    commits: ref<CommitInfo[]>([commit(headSha, ["main"]), commit(rootSha, [])]),
    branches: ref<BranchInfo[]>([branch("main", { is_head: true }), branch("topic")]),
    localBranches: ref<BranchInfo[]>([branch("main", { is_head: true }), branch("topic")]),
    remoteBranches: ref<BranchInfo[]>([branch("origin/main", { is_remote: true })]),
    fileStatuses: ref<FileStatusInfo[]>([]), stagedFiles: ref<FileStatusInfo[]>([]),
    unstagedFiles: ref<FileStatusInfo[]>([]), conflictFiles: ref<FileStatusInfo[]>([]),
    hasConflicts: ref(false),
    selectedCommit: ref<CommitInfo | null>(null), selectedCommits: ref<CommitInfo[]>([]),
    selectedCommitFiles: ref([]), selectedStash: ref(null), selectedStashFiles: ref([]),
    stashes: ref([]), tags: ref([]), currentBranch: ref("main"),
    repositoryOperation: ref<RepoInfo["operation"]>(null),
    loading: ref(false), commitWaveLoading: ref(false), error: ref<string | null>(null),
    searchQuery: ref(""), searchResults: ref<CommitInfo[]>([]), displayedCommits: ref<CommitInfo[]>([]),
    terminalOutput: ref(""), hasMoreCommits: ref(false), destructiveContext: ref("context"),
    checkoutBranch: vi.fn(async () => true), checkoutCommit: vi.fn(async () => true),
    createBranch: vi.fn(async () => true), setUpstream: vi.fn(async () => true),
    stashApply: vi.fn(async () => true), refreshStatus: vi.fn(async () => {}),
    searchCommits: vi.fn(), clearSearch: vi.fn(), loadMoreCommits: vi.fn(), focusHeadCommit: vi.fn(),
    cherryPick: vi.fn(async () => true), revertCommit: vi.fn(async () => true),
    runFastScript: vi.fn(async () => true), runTerminalCommand: vi.fn(async () => true),
    stageFile: vi.fn(), unstageFile: vi.fn(), stageAll: vi.fn(), unstageAll: vi.fn(),
    resolveAllConflicts: vi.fn(), promptResolveConflict: vi.fn(), scheduleAbortOperation: vi.fn(),
    deleteBranch: vi.fn(async () => true), deleteRemoteBranch: vi.fn(async () => true),
    deleteTag: vi.fn(async () => true), resetToCommit: vi.fn(async () => true),
    resetBranchToRemote: vi.fn(async () => true), stashPop: vi.fn(async () => true),
    stashDrop: vi.fn(async () => true), restoreSelectedStash: vi.fn(),
    discardFile: vi.fn(async () => true), discardAll: vi.fn(async () => true),
    editCommitMessage: vi.fn(async () => true), amendLastCommit: vi.fn(async () => true),
    commitChanges: vi.fn(async () => true), refreshCommits: vi.fn(async () => {}),
    refreshBranches: vi.fn(async () => {}), refreshStashes: vi.fn(async () => {}),
    refreshRepoInfo: vi.fn(async () => {}), ensureCommitLoaded: vi.fn(async () => true),
    loadAllCommits: vi.fn(),
  };
}
type FakeGit = ReturnType<typeof fakeGit>;

const stubs: Record<string, boolean> = {
  RepositorySidebar: true, CommitGraph: true, CommitDetails: true, LogsPanel: true, TerminalPanel: true,
  ConflictResolver: true, FileDiffViewer: true, CommitGalaxyPanel: true, RepositoryCityPanel: true,
  CommitProductivityPanel: true, CommitTimeMachinePanel: true, CommitConflictHeatmapPanel: true,
  CommitBurnoutAnalyticsPanel: true, RemoteInsightsPanel: true, LostFoundPanel: true, FastScriptsPanel: true,
  HttpClientPanel: true, BranchWorkspaceView: true, ManualBisectOverlay: true,
};

function mountWorkspace(configure?: (git: FakeGit) => void, overrides: Record<string, unknown> = {}) {
  const git = fakeGit();
  configure?.(git);
  const wrapper = mount(RepositoryWorkspace, {
    props: {
      git: git as unknown as ReturnType<typeof useGit>,
      showTerminal: false, terminalAllowAll: false, showDiffViewer: false, diffFilePath: "",
      diffCommitSha: null, diffStaged: false, detailsPanelCollapsed: false, historyViewMode: "graph",
      timeMachineFocusSha: null, viewingWorkingChanges: false, viewingStash: false, showLogsPanel: false,
      appLogs: [], userLogs: [], errorLogs: [],
      ...overrides,
    } as never,
    global: { stubs },
  });
  return { wrapper, git };
}

function child(wrapper: ReturnType<typeof mountWorkspace>["wrapper"], name: string) {
  const found = wrapper.findComponent({ name });
  if (!found.exists()) throw new Error(`Missing ${name}`);
  return found;
}

/**
 * Everything the workspace passes to a child. Panels loaded with defineAsyncComponent are
 * stubbed without declared props, so their values arrive as (kebab-case) attrs; non-prop
 * bindings such as `style` are attrs as well.
 */
function passedProps(found: ReturnType<typeof child>): Record<string, unknown> {
  const attrs = Object.fromEntries(
    Object.entries(found.vm.$attrs).map(([key, value]) => [key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()), value]),
  );
  return { ...attrs, ...found.props() };
}

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("gitswamp-destructive-undo-enabled", "false");
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
});

describe("RepositoryWorkspace coverage", () => {
  it("wires graph mode, details visibility and computed commit props", async () => {
    const { wrapper } = mountWorkspace(git => {
      git.commits.value = [commit(headSha, ["main", "origin/main"]), commit(rootSha, [])];
      git.selectedCommit.value = git.commits.value[0]!;
      git.selectedCommits.value = [git.commits.value[0]!];
      git.stagedFiles.value = [file("src/a.ts")];
      git.unstagedFiles.value = [
        file("src/new.ts", "??", false),
        file("src/b.ts", "modified", false),
        file("src/c.ts", "new", false),
      ];
    }, { viewingWorkingChanges: true });

    expect(wrapper.find('[title="Resize sidebar"]').exists()).toBe(true);
    const details = child(wrapper, "CommitDetails");
    expect(passedProps(details).isWorkingChanges).toBe(true);
    expect(passedProps(details).canAmendSelectedCommit).toBe(true);
    expect(passedProps(details).headCommitPublished).toBe(true);

    expect(passedProps(child(wrapper, "CommitGraph")).hasWorkingChanges).toBe(true);
    expect(wrapper.findComponent({ name: "TerminalPanel" }).exists()).toBe(false);
    expect(wrapper.findComponent({ name: "LogsPanel" }).exists()).toBe(false);

    await wrapper.get('[title="Collapse panel"]').trigger("click");
    expect(wrapper.emitted("update:detailsPanelCollapsed")).toEqual([[true]]);

    await wrapper.setProps({ detailsPanelCollapsed: true });
    await wrapper.get('[title="Expand panel"]').trigger("click");
    expect(wrapper.emitted("update:detailsPanelCollapsed")).toEqual([[true], [false]]);
  });

  it("only shows details in graph mode for selections, stashes or running operations", async () => {
    const { wrapper } = mountWorkspace();
    expect(wrapper.findComponent({ name: "CommitDetails" }).exists()).toBe(false);

    await wrapper.setProps({ viewingStash: true });
    expect(passedProps(child(wrapper, "CommitDetails")).isStash).toBe(true);

    await wrapper.setProps({ viewingStash: false, historyViewMode: "galaxy" });
    expect(wrapper.findComponent({ name: "CommitDetails" }).exists()).toBe(false);
  });

  it("switches every history panel and forwards their actions", async () => {
    const { wrapper, git } = mountWorkspace(undefined, { viewingWorkingChanges: false });

    await wrapper.setProps({ historyViewMode: "galaxy" });
    const galaxy = child(wrapper, "CommitGalaxyPanel");
    galaxy.vm.$emit("load-more");
    galaxy.vm.$emit("load-all");
    galaxy.vm.$emit("select", { commit: git.commits.value[1]!, additive: false });
    galaxy.vm.$emit("close");
    expect(git.loadMoreCommits).toHaveBeenCalled();
    expect(git.loadAllCommits).toHaveBeenCalled();
    expect(wrapper.emitted("selectCommit")).toHaveLength(1);
    expect(wrapper.emitted("setHistoryView")).toContainEqual(["graph"]);

    await wrapper.setProps({ historyViewMode: "city" });
    const city = child(wrapper, "RepositoryCityPanel");
    expect(passedProps(city).workingFilePaths).toEqual([]);
    city.vm.$emit("open-file", { path: "src/a.ts", sha: rootSha });
    city.vm.$emit("close");
    expect(wrapper.emitted("openDiffViewer")).toEqual([[{ path: "src/a.ts", sha: rootSha, staged: false }]]);

    for (const [mode, name] of [
      ["productivity", "CommitProductivityPanel"],
      ["time-machine", "CommitTimeMachinePanel"],
      ["conflict-heatmap", "CommitConflictHeatmapPanel"],
      ["burnout", "CommitBurnoutAnalyticsPanel"],
      ["lost-found", "LostFoundPanel"],
      ["fast-scripts", "FastScriptsPanel"],
      ["http-client", "HttpClientPanel"],
    ] as const) {
      await wrapper.setProps({ historyViewMode: mode });
      child(wrapper, name).vm.$emit("close");
    }
    expect(wrapper.emitted("setHistoryView")!.length).toBeGreaterThanOrEqual(8);

    await wrapper.setProps({ historyViewMode: "remote-insights", selectedIssue: { number: 7 } as never, selectedPullRequest: { number: 9 } as never });
    const insights = child(wrapper, "RemoteInsightsPanel");
    expect(passedProps(insights).mode).toBe("pull-request-detail");
    expect(passedProps(insights).remoteName).toBe("origin");
    insights.vm.$emit("create-pull-request", { title: "PR" });
    insights.vm.$emit("create-issue", { title: "Issue" });
    insights.vm.$emit("close");
    expect(wrapper.emitted("createPullRequest")).toEqual([[{ title: "PR" }]]);
    expect(wrapper.emitted("createIssue")).toEqual([[{ title: "Issue" }]]);
  });

  it("handles lost-found, fast script and remote insight payloads", async () => {
    const { wrapper, git } = mountWorkspace(undefined, {
      historyViewMode: "lost-found", lostCommits: [{ sha: rootSha }], lostCommitsLoading: true,
      rescuingLostCommitSha: rootSha, remoteInsightsMode: "issue-create",
    });
    const lost = child(wrapper, "LostFoundPanel");
    expect(passedProps(lost).loading).toBe(true);
    expect(passedProps(lost).rescuingSha).toBe(rootSha);
    lost.vm.$emit("refresh");
    lost.vm.$emit("rescue", { sha: rootSha, branchName: "recovered" });
    lost.vm.$emit("open-diff", { path: "src/x.ts", sha: rootSha });
    expect(wrapper.emitted("refreshLostFound")).toHaveLength(1);
    expect(wrapper.emitted("rescueLostCommit")).toEqual([[{ sha: rootSha, branchName: "recovered" }]]);
    expect(wrapper.emitted("openDiffViewer")).toEqual([[{ path: "src/x.ts", sha: rootSha, staged: false }]]);

    await wrapper.setProps({ historyViewMode: "fast-scripts" });
    const scripts = child(wrapper, "FastScriptsPanel");
    scripts.vm.$emit("run", { type: "shell", body: "echo one", name: "one" });
    await flushPromises();
    expect(wrapper.emitted("update:showTerminal")).toEqual([[true]]);
    expect(git.runFastScript).toHaveBeenCalledWith("shell", "echo one", "one");

    scripts.vm.$emit("run-sequence", {
      name: "chain",
      steps: [
        { type: "shell", body: "echo two", name: "two" },
        { type: "shell", body: "echo three", name: "three" },
      ],
    });
    await flushPromises();
    expect(git.runFastScript).toHaveBeenNthCalledWith(2, "shell", "echo two", "two");
    expect(git.runFastScript).toHaveBeenNthCalledWith(3, "shell", "echo three", "three");

    await wrapper.setProps({ historyViewMode: "remote-insights" });
    expect(passedProps(child(wrapper, "RemoteInsightsPanel")).mode).toBe("issue-create");
  });

  it("renders the diff viewer and conflict resolver ahead of history panels", async () => {
    const { wrapper, git } = mountWorkspace(undefined, {
      showDiffViewer: true, diffFilePath: "src/a.ts", diffCommitSha: rootSha, diffStaged: true,
      diffFallbackStatus: "renamed", diffFallbackOldPath: "src/old.ts",
    });
    expect(wrapper.findComponent({ name: "CommitGraph" }).exists()).toBe(false);
    const diff = child(wrapper, "FileDiffViewer");
    expect(passedProps(diff)).toMatchObject({ filePath: "src/a.ts", commitSha: rootSha, staged: true, fallbackStatus: "renamed", fallbackOldPath: "src/old.ts" });
    diff.vm.$emit("refresh");
    expect(git.refreshStatus).toHaveBeenCalled();
    diff.vm.$emit("close");
    expect(wrapper.emitted("closeDiffViewer")).toHaveLength(1);

    await wrapper.setProps({ showDiffViewer: false, historyViewMode: "conflict-resolve", conflictResolverPath: "src/conflict.ts" });
    const resolver = child(wrapper, "ConflictResolver");
    expect(passedProps(resolver)).toMatchObject({ repoPath: "/work/repo", filePath: "src/conflict.ts", embedded: true });
    resolver.vm.$emit("resolved");
    resolver.vm.$emit("close");
    expect(wrapper.emitted("conflictResolved")).toHaveLength(1);
    expect(wrapper.emitted("closeConflictResolver")).toHaveLength(1);
  });

  it("opens the branch workspace from the sidebar and reacts to repo changes", async () => {
    const { wrapper, git } = mountWorkspace();
    const sidebar = child(wrapper, "RepositorySidebar");
    sidebar.vm.$emit("open-branch-workspace", "refs/heads/topic");
    await flushPromises();
    expect(wrapper.emitted("setHistoryView")).toContainEqual(["branch-workspace"]);

    await wrapper.setProps({ historyViewMode: "branch-workspace", removedWorktree: { path: "/work/old" } });
    const workspace = child(wrapper, "BranchWorkspaceView");
    expect(passedProps(workspace).request).toEqual({ branchRef: "refs/heads/topic" });
    expect(passedProps(workspace).removedWorktree).toEqual({ path: "/work/old" });
    workspace.vm.$emit("open-repository", { path: "/work/other", branch: "topic" });
    workspace.vm.$emit("remove-worktree", { path: "/work/old", force: false });
    workspace.vm.$emit("busy-change", true);
    workspace.vm.$emit("request-consumed");
    workspace.vm.$emit("close");
    expect(wrapper.emitted("openWorkspaceRepository")).toHaveLength(1);
    expect(wrapper.emitted("removeWorkspaceWorktree")).toHaveLength(1);
    expect(wrapper.emitted("workspaceBusy")).toEqual([[true]]);
    await nextTick();
    expect(passedProps(child(wrapper, "BranchWorkspaceView")).request).toBeNull();
    expect(wrapper.emitted("setHistoryView")).toContainEqual(["graph"]);

    git.repoPath.value = "/work/second";
    await nextTick();
    expect(passedProps(child(wrapper, "BranchWorkspaceView")).repoPath).toBe("/work/second");
  });

  it("forwards sidebar branch, stash, issue, gist and tracking actions", async () => {
    const { wrapper, git } = mountWorkspace(undefined, {
      openPullRequestBranches: ["topic"],
      issues: [{ number: 2 }],
      pullRequests: [{ number: 3 }],
      gists: [],
      lostCommits: [],
      trackingProvider: "github",
    });
    const sidebar = child(wrapper, "RepositorySidebar");
    const emit = (name: string, ...args: unknown[]) => sidebar.vm.$emit(name, ...args);

    emit("load-tracking", "issue");
    emit("checkout", "topic");
    emit("checkout-remote", "topic");
    emit("checkout-tag", rootSha);
    emit("create-branch", "feature/x");
    emit("create-branch-at", "refs/heads/main");
    emit("rename-branch", "topic");
    emit("request-merge", { source: "topic", sourceRemote: false, target: "main" });
    emit("request-rebase", { source: "main", sourceRemote: false, target: "topic" });
    emit("set-upstream", "topic", "origin/topic");
    emit("delete-remote-branch", "topic");
    emit("stash-apply", 2);
    emit("select-issue", 2);
    emit("select-pull-request", 3);
    emit("load-all-issues");
    emit("load-all-pull-requests");
    emit("open-gist", "https://gist.example/1");
    emit("open-create-issue");
    emit("open-create-pull-request");
    emit("create-gist");
    emit("open-lost-found");
    await flushPromises();

    expect(git.checkoutBranch).toHaveBeenCalledWith("topic");
    expect(git.checkoutCommit).toHaveBeenCalledWith(rootSha);
    expect(git.createBranch).toHaveBeenCalledWith("feature/x");
    expect(git.setUpstream).toHaveBeenCalledWith("topic", "origin/topic");
    expect(git.stashApply).toHaveBeenCalledWith(2);
    expect(git.deleteRemoteBranch).toHaveBeenCalledWith("topic");
    expect(wrapper.emitted("loadTracking")).toEqual([["issue"]]);
    expect(wrapper.emitted("checkoutRemoteBranch")).toEqual([["topic"]]);
    expect(wrapper.emitted("createBranchAt")).toEqual([["refs/heads/main"]]);
    expect(wrapper.emitted("renameBranch")).toEqual([["topic"]]);
    expect(wrapper.emitted("requestMerge")).toHaveLength(1);
    expect(wrapper.emitted("requestRebase")).toHaveLength(1);
    expect(wrapper.emitted("selectIssue")).toEqual([[2]]);
    expect(wrapper.emitted("selectPullRequest")).toEqual([[3]]);
    expect(wrapper.emitted("loadAllIssues")).toHaveLength(1);
    expect(wrapper.emitted("loadAllPullRequests")).toHaveLength(1);
    expect(wrapper.emitted("openGist")).toEqual([["https://gist.example/1"]]);
    expect(wrapper.emitted("openCreateIssue")).toHaveLength(1);
    expect(wrapper.emitted("openCreatePullRequest")).toHaveLength(1);
    expect(wrapper.emitted("createGist")).toHaveLength(1);
    expect(wrapper.emitted("setHistoryView")).toContainEqual(["lost-found"]);
  });

  it("schedules destructive sidebar actions and resets targets", async () => {
    const { wrapper, git } = mountWorkspace();
    const sidebar = child(wrapper, "RepositorySidebar");
    const emit = (name: string, ...args: unknown[]) => sidebar.vm.$emit(name, ...args);

    emit("delete-branch", "topic");
    emit("delete-branch", "main");
    emit("reset-branch-to-remote", "topic");
    emit("stash-pop", 1);
    emit("stash-drop", 2);
    emit("delete-branch-and-remote", "main");
    await flushPromises();
    expect(git.deleteBranch).toHaveBeenCalledWith("topic");
    expect(git.deleteBranch).toHaveBeenCalledWith("main");
    expect(git.resetBranchToRemote).toHaveBeenCalledWith("topic");
    expect(git.stashPop).toHaveBeenCalledWith(1);
    expect(git.stashDrop).toHaveBeenCalledWith(2);
    expect(wrapper.emitted("deleteBranchAndRemote")).toBeUndefined();

    await wrapper.setProps({ historyViewMode: "graph" });
    emit("delete-branch-and-remote", "topic");
    expect(wrapper.emitted("deleteBranchAndRemote")).toEqual([["topic"]]);
  });

  it("forwards commit graph events to git and to the parent", async () => {
    const { wrapper, git } = mountWorkspace();
    const graph = child(wrapper, "CommitGraph");
    const emit = (name: string, ...args: unknown[]) => graph.vm.$emit(name, ...args);

    emit("branch-workflow");
    emit("search", "needle");
    emit("clear-search");
    emit("select-working-changes");
    emit("select-conflicts");
    emit("load-more");
    emit("focus-head");
    emit("checkout", rootSha);
    emit("create-branch-at", rootSha);
    emit("cherry-pick", rootSha);
    emit("revert", rootSha);
    emit("reset-soft", rootSha);
    emit("reset-mixed", rootSha);
    emit("reset-hard", rootSha);
    emit("copy-sha", rootSha);
    emit("create-tag-at", rootSha);
    emit("create-annotated-tag-at", rootSha);
    emit("checkout-branch", "topic");
    emit("checkout-remote-branch", "origin/topic");
    emit("pull");
    emit("push");
    emit("set-upstream", "topic", "origin/topic");
    emit("edit-commit-message", rootSha);
    emit("rename-branch", "topic");
    emit("delete-branch", "topic");
    emit("delete-remote-branch", "topic");
    emit("delete-branch-and-remote", "topic");
    emit("copy-branch-name", "topic");
    emit("reset-branch-to-remote", "topic");
    emit("delete-tag", "v1");
    emit("stash-pop", 0);
    emit("stash-apply", 1);
    emit("stash-drop", 2);
    emit("select-stash", { index: 0 });
    emit("request-merge", { source: "topic", sourceRemote: false, target: "main" });
    emit("request-rebase", { source: "main", sourceRemote: false, target: "topic" });
    emit("request-interactive-rebase", rootSha);
    emit("request-interactive-amend", { sha: rootSha, action: "reword" });
    emit("request-patch", { sha: rootSha, mode: "email" });
    emit("time-machine-blame", rootSha);
    await flushPromises();

    expect(git.searchCommits).toHaveBeenCalledWith("needle");
    expect(git.clearSearch).toHaveBeenCalled();
    expect(git.loadMoreCommits).toHaveBeenCalled();
    expect(git.focusHeadCommit).toHaveBeenCalled();
    expect(git.checkoutCommit).toHaveBeenCalledWith(rootSha);
    expect(git.cherryPick).toHaveBeenCalledWith(rootSha);
    expect(git.revertCommit).toHaveBeenCalledWith(rootSha);
    expect(git.resetToCommit).toHaveBeenCalledWith(rootSha, "soft");
    expect(git.resetToCommit).toHaveBeenCalledWith(rootSha, "mixed");
    expect(git.resetToCommit).toHaveBeenCalledWith(rootSha, "hard");
    expect(git.checkoutBranch).toHaveBeenCalledWith("topic");
    expect(git.setUpstream).toHaveBeenCalledWith("topic", "origin/topic");
    expect(git.deleteBranch).toHaveBeenCalledWith("topic");
    expect(git.deleteRemoteBranch).toHaveBeenCalledWith("topic");
    expect(git.deleteTag).toHaveBeenCalledWith("v1");
    expect(git.stashPop).toHaveBeenCalledWith(0);
    expect(git.stashApply).toHaveBeenCalledWith(1);
    expect(git.stashDrop).toHaveBeenCalledWith(2);
    expect(wrapper.emitted("branchWorkflow")).toHaveLength(1);
    expect(wrapper.emitted("selectWorkingChanges")).toHaveLength(1);
    expect(wrapper.emitted("selectConflicts")).toHaveLength(1);
    expect(wrapper.emitted("createBranchAt")).toEqual([[rootSha]]);
    expect(wrapper.emitted("checkoutRemoteBranch")).toEqual([["origin/topic"]]);
    expect(wrapper.emitted("pull")).toHaveLength(1);
    expect(wrapper.emitted("push")).toHaveLength(1);
    expect(wrapper.emitted("editCommitMessage")).toEqual([[rootSha]]);
    expect(wrapper.emitted("renameBranch")).toEqual([["topic"]]);
    expect(wrapper.emitted("deleteBranchAndRemote")).toEqual([["topic"]]);
    expect(wrapper.emitted("selectStash")).toEqual([[{ index: 0 }]]);
    expect(wrapper.emitted("requestMerge")).toHaveLength(1);
    expect(wrapper.emitted("requestRebase")).toHaveLength(1);
    expect(wrapper.emitted("requestInteractiveRebase")).toEqual([[rootSha]]);
    expect(wrapper.emitted("requestInteractiveAmend")).toHaveLength(1);
    expect(wrapper.emitted("requestPatch")).toHaveLength(1);
    expect(wrapper.emitted("timeMachineBlame")).toEqual([[rootSha]]);
  });

  it("handles amend mode, search jumps and resets amend mode when the repo changes", async () => {
    const { wrapper, git } = mountWorkspace();
    const graph = child(wrapper, "CommitGraph");

    graph.vm.$emit("set-amend-mode", true);
    await nextTick();
    expect(wrapper.emitted("selectWorkingChanges")).toHaveLength(1);
    expect(wrapper.emitted("update:detailsPanelCollapsed")).toContainEqual([false]);
    expect(passedProps(child(wrapper, "CommitGraph")).amendModeActive).toBe(true);

    graph.vm.$emit("set-amend-mode", false);
    await nextTick();
    expect(passedProps(child(wrapper, "CommitGraph")).amendModeActive).toBe(false);

    graph.vm.$emit("jump-to-search-result", rootSha);
    await flushPromises();
    expect(git.ensureCommitLoaded).toHaveBeenCalledWith(rootSha);
    expect(wrapper.emitted("selectCommit")).toHaveLength(1);

    git.ensureCommitLoaded.mockResolvedValueOnce(false);
    graph.vm.$emit("jump-to-search-result", "missing");
    await flushPromises();
    expect(wrapper.emitted("selectCommit")).toHaveLength(1);

    git.repoPath.value = "/work/next";
    await nextTick();
    expect(passedProps(child(wrapper, "RepositorySidebar")).repoPath).toBe("/work/next");
  });

  it("forwards commit detail actions, commit results and refresh", async () => {
    const { wrapper, git } = mountWorkspace(git => {
      git.selectedCommit.value = git.commits.value[0]!;
    });
    await wrapper.setProps({ viewingWorkingChanges: true });
    const details = child(wrapper, "CommitDetails");
    const emit = (name: string, ...args: unknown[]) => details.vm.$emit(name, ...args);

    emit("stage", "src/a.ts");
    emit("unstage", "src/a.ts");
    emit("stage-all");
    emit("unstage-all");
    emit("abort-merge");
    emit("abort-cherry-pick");
    emit("resolve-all-conflicts");
    emit("resolve-conflict", "src/c.ts");
    emit("manual-resolve", "src/c.ts");
    emit("stash-apply", 1);
    emit("restore-stash-selection", { index: 0 }, ["src/a.ts"], false);
    emit("restore-stash-selection", { index: 0 }, ["src/a.ts"], true);
    emit("view-diff", { path: "src/a.ts", sha: rootSha, staged: false });
    emit("refresh-state");
    emit("kickoff-unknown");
    emit("update:amend-mode-requested", true);
    await flushPromises();

    expect(git.stageFile).toHaveBeenCalledWith("src/a.ts");
    expect(git.unstageFile).toHaveBeenCalledWith("src/a.ts");
    expect(git.stageAll).toHaveBeenCalled();
    expect(git.unstageAll).toHaveBeenCalled();
    expect(git.scheduleAbortOperation).toHaveBeenCalledWith("merge");
    expect(git.scheduleAbortOperation).toHaveBeenCalledWith("cherry-pick");
    expect(git.resolveAllConflicts).toHaveBeenCalled();
    expect(git.promptResolveConflict).toHaveBeenCalledWith("src/c.ts");
    expect(git.stashApply).toHaveBeenCalledWith(1);
    expect(git.restoreSelectedStash).toHaveBeenCalledWith({ index: 0 }, ["src/a.ts"], false);
    expect(git.restoreSelectedStash).toHaveBeenCalledWith({ index: 0 }, ["src/a.ts"], true);
    expect(wrapper.emitted("openConflictResolver")).toEqual([["src/c.ts"]]);
    expect(wrapper.emitted("openDiffViewer")).toEqual([[{ path: "src/a.ts", sha: rootSha, staged: false }]]);
    expect(git.refreshStatus).toHaveBeenCalled();
    expect(git.refreshCommits).toHaveBeenCalled();
    expect(git.refreshBranches).toHaveBeenCalled();
    expect(git.refreshStashes).toHaveBeenCalled();
    expect(git.refreshRepoInfo).toHaveBeenCalled();

    const done = vi.fn();
    emit("commit", { message: "msg", allowEmpty: true, done });
    await flushPromises();
    expect(git.commitChanges).toHaveBeenCalledWith("msg", true);
    expect(done).toHaveBeenCalledWith(true);

    emit("amend-commit", { message: "amended", resetAuthor: false, signoff: false });
    await flushPromises();
    expect(git.amendLastCommit).toHaveBeenCalledWith({ message: "amended", resetAuthor: false, signoff: false });
  });

  it("selects the matching commit after amending and stays put when editing fails", async () => {
    const { wrapper, git } = mountWorkspace(git => {
      git.selectedCommit.value = git.commits.value[0]!;
      git.currentBranch.value = "main";
    });
    await wrapper.setProps({ viewingWorkingChanges: true });
    const details = child(wrapper, "CommitDetails");

    details.vm.$emit("amend-commit-message", "new message");
    await flushPromises();
    expect(git.editCommitMessage).toHaveBeenCalledWith(headSha, "new message");
    expect(wrapper.emitted("selectCommit")).toHaveLength(1);

    git.error.value = "nope";
    details.vm.$emit("amend-commit-message", "other");
    await flushPromises();
    expect(wrapper.emitted("selectCommit")).toHaveLength(1);

    git.error.value = null;
    git.selectedCommit.value = null;
    details.vm.$emit("amend-commit-message", "ignored");
    await flushPromises();
    expect(git.editCommitMessage).toHaveBeenCalledTimes(2);
  });

  it("handles discard scheduling with and without an active operation", async () => {
    const { wrapper, git } = mountWorkspace(git => {
      git.stagedFiles.value = [file("src/a.ts")];
    });
    await wrapper.setProps({ viewingWorkingChanges: true });
    const details = child(wrapper, "CommitDetails");
    details.vm.$emit("discard", "src/a.ts");
    details.vm.$emit("discard-all");
    await flushPromises();
    expect(git.discardFile).toHaveBeenCalledWith("src/a.ts");
    expect(git.discardAll).toHaveBeenCalled();

    git.repositoryOperation.value = { kind: "merge", message: "merging" };
    await nextTick();
    await wrapper.setProps({ viewingWorkingChanges: true });
    details.vm.$emit("discard", "src/b.ts");
    details.vm.$emit("discard-all");
    await flushPromises();
    expect(git.discardFile).toHaveBeenCalledWith("src/b.ts");
  });

  it("starts manual bisect and routes overlay actions", async () => {
    const { wrapper, git } = mountWorkspace(git => {
      git.selectedCommit.value = git.commits.value[0]!;
      git.commits.value = [commit("bad0000", ["main"]), commit("good000", [])];
      git.selectedCommit.value = git.commits.value[0]!;
    });
    await wrapper.setProps({ viewingWorkingChanges: true });
    child(wrapper, "CommitDetails").vm.$emit("start-manual-bisect", "bad0000");
    await nextTick();
    const overlay = child(wrapper, "ManualBisectOverlay");
    expect(passedProps(overlay).session).toMatchObject({ phase: "select-good", badSha: "bad0000" });

    overlay.vm.$emit("select-manual-bisect-good", "good000");
    await flushPromises();
    expect(git.checkoutCommit).not.toHaveBeenCalled();

    overlay.vm.$emit("close");
    await nextTick();
    expect(wrapper.findComponent({ name: "ManualBisectOverlay" }).exists()).toBe(false);
  });

  it("closes the details panel when a merge operation starts and loads working changes", async () => {
    const { wrapper } = mountWorkspace(git => {
      git.repositoryOperation.value = { kind: "merge", message: "conflicts" };
    });
    await nextTick();
    expect(wrapper.emitted("selectWorkingChanges")).toHaveLength(1);
    expect(wrapper.emitted("update:detailsPanelCollapsed")).toEqual([[false]]);
    expect(passedProps(child(wrapper, "CommitDetails")).isWorkingChanges).toBe(true);
  });

  it("wires terminal, logs, refresh and resize controls", async () => {
    // happy-dom has no layout. The terminal may grow to 70% of the workspace column, and the
    // height is clamped on mount, so the column needs a real height before mounting.
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    const { wrapper, git } = mountWorkspace(git => {
      git.terminalOutput.value = "ready";
      git.stagedFiles.value = [file("src/a.ts")];
      git.unstagedFiles.value = [file("src/new.ts", "new", false)];
      git.conflictFiles.value = [file("src/c.ts", "conflicted", false)];
    }, { showTerminal: true, showLogsPanel: true, terminalAllowAll: true, appLogs: ["app"], userLogs: ["user"], errorLogs: ["error"] });

    const terminal = child(wrapper, "TerminalPanel");
    expect(passedProps(terminal)).toMatchObject({
      output: "ready", repoPath: "/work/repo", allowAllCommands: true,
      stagedFileCount: 1, unstagedFileCount: 1, untrackedFileCount: 1, conflictFileCount: 1,
      style: { height: "240px" },
    });
    terminal.vm.$emit("run", { command: "git status", allowAll: true, safetyStashFirst: true });
    terminal.vm.$emit("update:allow-all-commands", false);
    terminal.vm.$emit("close");
    expect(git.runTerminalCommand).toHaveBeenCalledWith("git status", true, { safetyStashFirst: true });
    expect(wrapper.emitted("update:terminalAllowAll")).toEqual([[false]]);
    expect(wrapper.emitted("update:showTerminal")).toEqual([[false]]);

    child(wrapper, "LogsPanel").vm.$emit("close");
    expect(wrapper.emitted("update:showLogsPanel")).toEqual([[false]]);

    expect(wrapper.get(".flex-1.flex.overflow-hidden:not(.relative):not(.flex-col)").attributes("style")).toContain("height: calc(100% - 240px)");

    const sidebarHandle = wrapper.get('[title="Resize sidebar"]');
    await sidebarHandle.trigger("mousedown", { clientX: 300 });
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 420 }));
    window.dispatchEvent(new MouseEvent("mouseup", { clientX: 420 }));
    expect(document.body.style.cursor).toBe("");

    const terminalHandle = wrapper.get('[title="Resize terminal"]');
    await terminalHandle.trigger("mousedown", { clientY: 300 });
    window.dispatchEvent(new MouseEvent("mousemove", { clientY: 100 }));
    window.dispatchEvent(new MouseEvent("mouseup", { clientY: 100 }));
    await nextTick();
    expect(passedProps(terminal).style).toEqual({ height: "440px" });
    expect(localStorage.getItem("gitswamp-terminal-height")).toBe("440");

    await wrapper.setProps({ detailsPanelCollapsed: false, viewingWorkingChanges: true });
    const detailsHandle = wrapper.get('[title="Resize details panel"]');
    await detailsHandle.trigger("mousedown", { clientX: 300 });
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 200 }));
    window.dispatchEvent(new MouseEvent("mouseup", { clientX: 200 }));

    const logsHandle = wrapper.get('[title="Resize logs panel"]');
    await logsHandle.trigger("mousedown", { clientX: 300 });
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 250 }));
    window.dispatchEvent(new MouseEvent("mouseup", { clientX: 250 }));
    expect(document.body.style.cursor).toBe("");
  });

  it("keeps details hidden while collapsed and reacts to amend-mode model updates", async () => {
    const { wrapper } = mountWorkspace(git => {
      git.selectedCommit.value = git.commits.value[0]!;
      git.selectedCommits.value = [git.commits.value[0]!];
    }, { detailsPanelCollapsed: true, viewingWorkingChanges: true });
    const details = child(wrapper, "CommitDetails");
    expect(passedProps(details).panelHidden).toBe(true);
    expect(passedProps(details).canAmendSelectedCommit).toBe(true);
    expect(wrapper.get(".relative.flex.h-full").attributes("style")).toContain("width: 0px");
    details.vm.$emit("update:amend-mode-requested", true);
    await nextTick();
    expect(passedProps(details).amendModeRequested).toBe(true);
  });
});
