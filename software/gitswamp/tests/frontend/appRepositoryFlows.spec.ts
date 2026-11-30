import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AppView from "@/view/AppView.vue";
import LandingPage from "@/view/repository/LandingPage.vue";
import RepositoryTabs from "@/view/repository/RepositoryTabs.vue";
import RepositoryWorkspace from "@/view/repository/RepositoryWorkspace.vue";
import RepositoryActionDialogs from "@/view/repository/RepositoryActionDialogs.vue";
import AppHeader from "@/view/shell/AppHeader.vue";
import OptionsDialog from "@/view/shell/OptionsDialog.vue";
import { useGit } from "@/domain/git/UseGit";
import { getStoredBackgroundMaintenanceSettings, hasBackgroundMaintenanceEnabled } from "@/shared/config/backgroundMaintenancePreferences";
import { secretDetectorEnabled } from "@/shared/config/secretDetectorPreferences";
import { invoke } from "@tauri-apps/api/core";
import type { BranchInfo, CommitInfo, FileStatusInfo, RepoInfo } from "@/types";

vi.mock("@/constants/app", () => ({ APP_VERSION: "0.0.0" }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "/work", documentDir: async () => "/work" }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

const command = vi.mocked(invoke);
const root = "1".repeat(40);
const head = "2".repeat(40);
let run = 0;
let main: string;
let secondary: string;
const commits: CommitInfo[] = [
  { sha: head, short_sha: "2222222", parent_shas: [root], refs: ["main"], message: "Improve search", author_name: "Ana", author_email: "ana@example.invalid", timestamp: 1700000000, time_ago: "now" },
  { sha: root, short_sha: "1111111", parent_shas: [], refs: [], message: "Initial structure", author_name: "Ivo", author_email: "ivo@example.invalid", timestamp: 1600000000, time_ago: "earlier" },
];
const dirty: FileStatusInfo = { path: "src/draft.ts", status: "modified", staged: false, conflicted: false };
const branch = (name: string, is_head = false): BranchInfo => ({ name, is_head, is_remote: false, upstream: null, ahead: 0, behind: 0 });
const repo = (path: string, files: FileStatusInfo[]): RepoInfo => ({
  path, name: path.split("/").at(-1)!, current_branch: "main", head_sha: head,
  is_clean: files.length === 0, remotes: [], operation: null,
});

function boot({ changes = [], restore = false, handlers = {} }: {
  changes?: FileStatusInfo[]; restore?: boolean;
  handlers?: Record<string, (payload: Record<string, unknown>) => unknown>;
} = {}) {
  const responses: Record<string, unknown> = {
    get_commits: commits, search_commits: [commits[1]],
    get_branches: [branch("main", true), branch("topic")], get_status: changes,
    get_tags: [], stash_list: [], find_lost_commits: [], get_commit_files: [
      { path: "src/index.ts", status: "modified", additions: 2, deletions: 1 },
    ],
    get_git_path: "git", check_origin: false, get_available_external_editors: [], get_empty_directories: [],
    get_staged_diff_summary: { total_lines_added: 2, total_lines_removed: 1, files: [] },
    get_ghost_branch_state: { active: false, parent_ref: null, parent_sha: null, ghost_sha: null },
  };
  command.mockImplementation(async (name, payload) => {
    const args = (payload || {}) as Record<string, unknown>;
    if (handlers[name]) return handlers[name](args) as never;
    if (name === "get_repo_info") return repo(String(args.path), changes) as never;
    return (responses[name] ?? null) as never;
  });
  if (restore) {
    localStorage.setItem("gitswamp-tabs", JSON.stringify({
      activeTabId: "core",
      tabs: [
        { id: "core", repo: repo(main, changes), label: "core", path: main },
        { id: "side", repo: repo(secondary, []), label: "side", path: secondary },
      ],
    }));
  }
  return mount(AppView, { global: { stubs: { teleport: true, ThemeAmbience: true } } });
}

function button(wrapper: Pick<VueWrapper, "findAll">, label: string) {
  const match = wrapper.findAll("button").find(item => item.text().trim() === label);
  if (!match) throw new Error(`Missing button: ${label}`);
  return match;
}

async function openCore(wrapper: ReturnType<typeof boot>) {
  wrapper.getComponent(LandingPage).vm.$emit("open", main);
  await vi.waitFor(() => expect(wrapper.findComponent(RepositoryWorkspace).exists()).toBe(true));
  return wrapper.getComponent(RepositoryWorkspace);
}

enableAutoUnmount(afterEach);
beforeEach(() => {
  run++;
  main = `/work/${run}/core`;
  secondary = `/work/${run}/side`;
  const git = useGit();
  git.stopFileWatcher();
  git.repoPath.value = "";
  git.repoInfo.value = null;
  git.fileStatuses.value = [];
  git.selectedCommit.value = null;
  git.selectedCommits.value = [];
  command.mockReset();
  localStorage.clear();
});
afterEach(() => useGit().stopFileWatcher());

describe("Desktop repository flows", () => {
  it("opens a repository, displays its history and requests files for the selected SHA", async () => {
    const wrapper = boot();
    const workspace = await openCore(wrapper);
    expect(command).toHaveBeenCalledWith("get_repo_info", { path: main });
    expect(workspace.text()).toContain("Improve search");
    expect(workspace.text()).toContain("Initial structure");
    await workspace.get(`#commit-row-${root}`).trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("get_commit_files", { path: main, sha: root });
    expect(workspace.text()).toContain("Initial structure");
    expect(wrapper.getComponent(RepositoryTabs).props("tabs")[0].path).toBe(main);
  });

  it("selects working changes on open and sends the right path when staging", async () => {
    const wrapper = boot({ changes: [dirty] });
    const workspace = await openCore(wrapper);
    expect(workspace.props("viewingWorkingChanges")).toBe(true);
    expect(workspace.text()).toContain("draft.ts");
    await button(workspace, "Stage All").trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("stage_files", { path: main, filePaths: [dirty.path] });
  });

  it("uses a selected commit as the new branch start point and closes the submit dialog", async () => {
    const wrapper = boot({ handlers: { create_branch: () => root } });
    const workspace = await openCore(wrapper);
    workspace.vm.$emit("createBranchAt", root);
    await flushPromises();
    const dialogs = wrapper.getComponent(RepositoryActionDialogs);
    expect(dialogs.props("showBranchDialog")).toBe(true);
    expect(dialogs.props("branchStartPoint")).toBe(root);
    dialogs.vm.$emit("update:newBranchName", "feature/search");
    await flushPromises();
    dialogs.vm.$emit("submit:branch");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("create_branch", { path: main, name: "feature/search", startPoint: root });
    expect(dialogs.props("showBranchDialog")).toBe(false);
  });

  it("opens settings from the header and keeps the current repository selected", async () => {
    const wrapper = boot();
    await openCore(wrapper);
    wrapper.getComponent(AppHeader).vm.$emit("settings");
    await flushPromises();
    const settings = wrapper.getComponent(OptionsDialog);
    expect(settings.props("initialSection")).toBe("preferences");
    await settings.get('[title="Close options"]').trigger("click");
    expect((settings.element as HTMLElement).style.display).toBe("none");
    expect(wrapper.getComponent(RepositoryTabs).props("tabs")[0].path).toBe(main);
  });

  it("navigates a fuzzy settings result to another section without closing the modal", async () => {
    const wrapper = boot();
    await button(wrapper, "Settings").trigger("click");
    const settings = wrapper.getComponent(OptionsDialog);
    const input = settings.get('input[aria-label="Search settings"]');
    await input.setValue("visualze operat");
    expect(settings.get('[role="option"]').text()).toContain("Visualise operations");
    await input.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(settings.find('[role="listbox"]').exists()).toBe(false);
    expect(settings.text()).toContain("Visualise operations");
    await input.setValue("unmatchableabcdefxyz");
    expect(settings.text()).toContain("No matching settings");
    await settings.get('button[aria-label="Clear settings search"]').trigger("click");
    expect(settings.find('[role="listbox"]').exists()).toBe(false);
  });

  it("asks to protect local work, then reports a retained stash when pull cannot restore changes", async () => {
    const wrapper = boot({
      changes: [dirty],
      handlers: { pull: () => { throw "PULL_SUCCEEDED_STASH_RESTORE_FAILED: draft requires attention"; } },
    });
    await openCore(wrapper);
    wrapper.getComponent(AppHeader).vm.$emit("pull");
    await flushPromises();
    expect(wrapper.text()).toContain("Local changes must be protected before pull");
    expect(command.mock.calls.some(([name]) => name === "pull")).toBe(false);
    await button(wrapper, "Stash & Pull").trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("pull", { path: main, token: null, autoStash: true });
    expect(wrapper.text()).toContain("The safety stash was kept, so no local work was discarded.");
    await button(wrapper, "Keep in Stash").trigger("click");
    expect(command.mock.calls.some(([name]) => name === "discard_all" || name === "stash_drop")).toBe(false);
  });

  it("routes a filtered command palette choice to the requested graph mode", async () => {
    const wrapper = boot();
    const workspace = await openCore(wrapper);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, cancelable: true }));
    await flushPromises();
    const query = 'input[placeholder^="stage all"]';
    const search = wrapper.get(query);
    await search.setValue("Conflict Suspects");
    const result = wrapper.findAll("button").find(item => item.text().includes("Usual Conflict Suspects"))!;
    await result.trigger("click");
    expect(workspace.props("historyViewMode")).toBe("conflict-heatmap");
    expect(wrapper.find(query).exists()).toBe(false);
  });

  it.each([
    ["GitHub", "github-oauth"], ["GitLab", "gitlab-domain"],
    ["Bitbucket", "bitbucket-token"], ["Azure DevOps", "azure-token"],
  ])("switches the integration form to %s without loading a repository", async (platform, option) => {
    const wrapper = boot();
    await button(wrapper, "Settings").trigger("click");
    const settings = wrapper.getComponent(OptionsDialog);
    await button(settings, "Integrations").trigger("click");
    await button(settings, platform).trigger("click");
    expect(settings.find('[data-option="' + option + '"]').exists()).toBe(true);
    expect(command.mock.calls.some(([name]) => name === "get_repo_info")).toBe(false);
  });

  it("stores worktree preferences and replaces background settings with the full selected preset", async () => {
    const wrapper = boot();
    await button(wrapper, "Settings").trigger("click");
    const settings = wrapper.getComponent(OptionsDialog);
    expect(secretDetectorEnabled()).toBe(false);
    await settings.get('input[data-option="secrets"]').setValue(true);
    expect(secretDetectorEnabled()).toBe(true);
    const restore = settings.get('[data-option="restore"]');
    const toggle = restore.element.parentElement!.parentElement!.querySelector("button")!;
    toggle.click();
    await flushPromises();
    expect(localStorage.getItem("gitswamp-restore-session")).toBe("false");
    await button(settings, "Advanced").trigger("click");
    await button(settings, "Guard").trigger("click");
    expect(getStoredBackgroundMaintenanceSettings()).toMatchObject({ conflictReminderEnabled: true, remoteHygieneEnabled: true, commitDetailsPreloadEnabled: false });
    await button(settings, "Speed").trigger("click");
    expect(getStoredBackgroundMaintenanceSettings()).toMatchObject({ conflictReminderEnabled: false, remoteHygieneEnabled: false, commitDetailsPreloadEnabled: true });
    await button(settings, "Off").trigger("click");
    expect(hasBackgroundMaintenanceEnabled(getStoredBackgroundMaintenanceSettings())).toBe(false);
  });

  it("persists a tab drag reorder without changing the active tab", async () => {
    const wrapper = boot({ restore: true });
    await flushPromises();
    expect(wrapper.getComponent(RepositoryTabs).props("tabs").map(tab => tab.id)).toEqual(["core", "side"]);

    wrapper.getComponent(RepositoryTabs).vm.$emit("reorderTabs", { id: "side", toIndex: 0 });
    await flushPromises();

    const saved = JSON.parse(localStorage.getItem("gitswamp-tabs") ?? "{}");
    expect(saved.tabs.map((tab: { id: string }) => tab.id)).toEqual(["side", "core"]);
    expect(saved.activeTabId).toBe("core");
    expect(wrapper.getComponent(RepositoryTabs).props("activeTabId")).toBe("core");
  });
});
