import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import CommitDetails from "@/view/commit/CommitDetails.vue";
import type { CommitFileInfo, CommitInfo, FileStatusInfo, StashInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);
const repoPath = "/repo/details";
const sha = "a".repeat(40);
const parent = "b".repeat(40);

const baseCommit: CommitInfo = {
  sha,
  short_sha: sha.slice(0, 7),
  message: "feat(ui): add details\n\nBody line\n\nCo-authored-by: Co Author <co@example.com>",
  author_name: "Ana Dev",
  author_email: "ana@example.com",
  committer_name: "Ana Dev",
  committer_email: "ana@example.com",
  parent_shas: [parent],
  refs: ["main", "origin/main", "v1.2.3"],
  time_ago: "2 hours ago",
  timestamp: 1_700_000_000,
};

const commitFiles: CommitFileInfo[] = [
  { path: "src/app/main.ts", status: "modified", additions: 4, deletions: 2, commit_shas: [sha] },
  { path: "src/app/old.ts", status: "deleted", additions: 0, deletions: 8, commit_shas: [sha] },
  { path: "assets/logo.bin", status: "added", additions: 0, deletions: 0, commit_shas: [sha] },
];

const staged: FileStatusInfo[] = [
  { path: "src/app/main.ts", status: "modified", staged: true, conflicted: false },
];
const unstaged: FileStatusInfo[] = [
  { path: "src/app/new.ts", status: "untracked", staged: false, conflicted: false },
  { path: "src/app/conflict.ts", status: "conflicted", staged: false, conflicted: true },
];
const stash: StashInfo = { index: 0, branch: "main", parent_sha: sha, stash_sha: "c".repeat(40), message: "WIP", timestamp: "now" };
const stashFiles: CommitFileInfo[] = [
  { path: "src/a.ts", status: "modified", additions: 1, deletions: 0 },
  { path: "src/b.ts", status: "added", additions: 2, deletions: 0 },
];

type Props = InstanceType<typeof CommitDetails>["$props"];

function mountDetails(overrides: Partial<Props> = {}) {
  return mount(CommitDetails, {
    props: {
      commit: baseCommit,
      isWorkingChanges: false,
      repoPath,
      commitFiles,
      stagedFiles: [],
      unstagedFiles: [],
      ...overrides,
    },
    global: { stubs: { teleport: true } },
  });
}

function byText(wrapper: VueWrapper, selector: string, text: string) {
  const found = wrapper.findAll(selector).find((node) => node.text().includes(text));
  if (!found) throw new Error(`Missing ${selector} containing ${text}`);
  return found;
}

async function clickTab(wrapper: VueWrapper, label: string) {
  await byText(wrapper, "button", label).trigger("click");
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  localStorage.clear();
  ipc.mockReset();
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
  ipc.mockImplementation(async (name) => {
    const map: Record<string, unknown> = {
      get_commit_tree_paths: ["src/app/main.ts", "src/app/old.ts", "assets/logo.bin", "README.md"],
      get_empty_directories: ["src/empty"],
      get_available_external_editors: ["vscode", "zed", "explorer"],
      get_commit_coauthors: [{ name: "Co Author", email: "co@example.com" }],
      get_staged_diff_summary: { total_lines_added: 3, total_lines_removed: 1, files: [{ path: "src/app/main.ts", additions: 3, deletions: 1 }] },
    };
    return (map[name] ?? null) as never;
  });
});

describe("CommitDetails coverage", () => {
  it("renders commit info, copies sha, and opens diff from files list", async () => {
    const wrapper = mountDetails();
    await clickTab(wrapper, "Info");
    await flushPromises();

    expect(wrapper.text()).toContain("feat(ui): add details");
    expect(wrapper.text()).toContain("Ana Dev");
    expect(wrapper.text()).toContain("Co Author");
    expect(wrapper.text()).toContain(baseCommit.sha);
    expect(wrapper.text()).toContain("Parent");
    expect(wrapper.text()).toContain("Branches");
    expect(wrapper.text()).toContain("Local & Remote");

    const copyBtn = wrapper.findAll("button").find((b) => b.attributes("title") === "Copy SHA");
    expect(copyBtn).toBeTruthy();
    await copyBtn!.trigger("click");
    expect((navigator.clipboard.writeText as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(baseCommit.sha);

    await clickTab(wrapper, "Changes");
    await wrapper.get('[data-commit-file-path="src/app/main.ts"]').trigger("click");
    expect(wrapper.emitted("viewDiff")?.[0]).toEqual([{ path: "src/app/main.ts", sha, staged: false }]);
  });

  it("supports multi-commit selection mode and uses primary commit sha for diff", async () => {
    const other: CommitInfo = { ...baseCommit, sha: "d".repeat(40), short_sha: "ddddddd", message: "other" };
    const wrapper = mountDetails({
      selectedCommits: [baseCommit, other],
      commitFiles: [{ path: "shared.ts", status: "modified", additions: 1, deletions: 1, commit_shas: [other.sha] }],
    });
    await clickTab(wrapper, "Changes");
    expect(wrapper.text()).toContain("Merged changed files");
    expect(wrapper.text()).toContain("commits:");
    await wrapper.get('[data-commit-file-path="shared.ts"]').trigger("click");
    expect(wrapper.emitted("viewDiff")?.[0]).toEqual([{ path: "shared.ts", sha: other.sha, staged: false }]);
  });

  it("switches change views, shows map folders and filters by folder", async () => {
    const wrapper = mountDetails({ commitFiles });
    await clickTab(wrapper, "Changes");

    await wrapper.get("button:has(svg.lucide-map)").trigger("click");
    expect(wrapper.text()).toContain("File Change Map");
    expect(wrapper.text()).toContain("All changed files");

    const folderBtn = wrapper.findAll("button").find((b) => b.text().includes("src") && b.text().includes("file"));
    expect(folderBtn).toBeTruthy();
    await folderBtn!.trigger("click");
    expect(wrapper.text()).toContain("main.ts");
    expect(wrapper.text()).not.toContain("logo.bin");

    const clear = wrapper.findAll("button").find((b) => b.text() === "Clear");
    expect(clear).toBeTruthy();
    await clear!.trigger("click");
    expect(wrapper.text()).toContain("All changed files");
    expect(wrapper.text()).toContain("logo.bin");
  });

  it("loads full tree and opens file/context actions", async () => {
    const wrapper = mountDetails();
    await clickTab(wrapper, "Changes");
    await wrapper.get("button:has(svg.lucide-folder-tree)").trigger("click");
    const viewAll = wrapper.findAll("label").find((l) => l.text().includes("View all"));
    expect(viewAll).toBeTruthy();
    await viewAll!.get("input").setValue(true);
    await flushPromises();

    expect(ipc).toHaveBeenCalledWith("get_commit_tree_paths", expect.objectContaining({ path: repoPath, sha }));
    expect(wrapper.text()).toContain("src");

    const row = wrapper.findAll("[title]").find((n) => n.attributes("title") === "src/app/main.ts");
    expect(row).toBeTruthy();
    await row!.trigger("click");
    expect(wrapper.emitted("viewDiff")).toBeTruthy();

    await row!.trigger("contextmenu");
    await flushPromises();
    const menu = wrapper.findAll("button").find((b) => b.text().includes("VS Code") || b.text().includes("Open in VS Code"));
    expect(menu).toBeTruthy();
    await menu!.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("open_file_with_editor", { path: repoPath, filePath: "src/app/main.ts", editor: "vscode" });

    // open menu again and use find file location
    await row!.trigger("contextmenu");
    await flushPromises();
    const find = wrapper.findAll("button").find((b) => b.text().includes("Find file location"));
    expect(find).toBeTruthy();
    await find!.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("find_file_location", { path: repoPath, filePath: "src/app/main.ts" });
  });

  it("handles working changes actions, amend options, and conflict/manual resolve", async () => {
    const wrapper = mountDetails({
      commit: null,
      isWorkingChanges: true,
      stagedFiles: staged,
      unstagedFiles: unstaged,
      hasConflicts: true,
      conflictFiles: [{ path: "src/app/conflict.ts", status: "conflicted", staged: false, conflicted: true }],
      operationBusy: false,
      headCommit: baseCommit,
    });

    expect(wrapper.text()).toContain("Changes");
    expect(wrapper.text()).toContain("Unstaged");
    expect(wrapper.text()).toContain("Staged");
    expect(wrapper.text()).toContain("conflict.ts");

    await wrapper.get('button[title="Resolve conflict (line-by-line or simple)"]').trigger("click");
    expect(wrapper.emitted("manualResolve")).toEqual([["src/app/conflict.ts"]]);

    // Amend mode is requested from the graph's context menu.
    await wrapper.setProps({ amendModeRequested: true });
    await flushPromises();
    expect(wrapper.text()).toContain("Reset author to current identity");
    expect(wrapper.text()).toContain("Add Signed-off-by");
    expect(wrapper.text()).toContain("Amend Last Commit");
    await wrapper.setProps({ amendModeRequested: false });
    await flushPromises();

    await byText(wrapper, "button", "Stage All").trigger("click");
    expect(wrapper.emitted("stageAll")).toBeTruthy();
    await byText(wrapper, "button", "Unstage All").trigger("click");
    expect(wrapper.emitted("unstageAll")).toBeTruthy();

    const discard = wrapper.findAll("button").find((b) => b.attributes("title") === "Discard changes");
    expect(discard).toBeTruthy();
    await discard!.trigger("click");
    const modalConfirm = wrapper.findAll("button").find((b) => b.text().trim() === "Discard");
    if (modalConfirm) {
      await modalConfirm.trigger("click");
      expect(wrapper.emitted("discard")).toBeTruthy();
    }

    await wrapper.get('input[placeholder="Commit message..."]').setValue("test msg");
    const commitBtn = byText(wrapper, "button", "Commit Changes");
    expect(commitBtn.attributes("disabled")).toBeDefined();
  });

  it("commits successfully and supports visual builder save", async () => {
    const wrapper = mountDetails({
      commit: null,
      isWorkingChanges: true,
      stagedFiles: staged,
      unstagedFiles: [],
      hasConflicts: false,
    });

    await wrapper.get('input[placeholder="Commit message..."]').setValue("feat: save");
    await byText(wrapper, "button", "Commit Changes").trigger("click");
    const emitted = wrapper.emitted("commit");
    expect(emitted).toBeTruthy();
    const req = emitted![0][0] as { message: string; done: (ok: boolean) => void; allowEmpty: boolean; amend: boolean };
    expect(req.message).toContain("feat: save");
    req.done(true);
    await flushPromises();
    expect((wrapper.get('input[placeholder="Commit message..."]').element as HTMLInputElement).value).toBe("");

    const builderLabel = (b: { attributes: (name: string) => string | undefined }) => `${b.attributes("title") || ""} ${b.attributes("aria-label") || ""}`.toLowerCase();
    const builderBtn = wrapper.findAll("button").find((b) => builderLabel(b).includes("visual commit builder"));
    expect(builderBtn).toBeTruthy();
    await builderBtn!.trigger("click");
    await flushPromises();
    const msg = wrapper.find('input[placeholder="discard only unstaged file changes"]');
    expect(msg.exists()).toBe(true);
    await msg.setValue("improve details panel");
    const save = wrapper.findAll("button").find((b) => b.text() === "Save");
    expect(save).toBeTruthy();
    await save!.trigger("click");
    expect((wrapper.get('input[placeholder="Commit message..."]').element as HTMLInputElement).value.length).toBeGreaterThan(0);
  });

  it("shows stash details, selects files, emits restore/drop and opens stash diff", async () => {
    const wrapper = mountDetails({ commit: null, isStash: true, selectedStash: stash, stashFiles, isWorkingChanges: false });
    await clickTab(wrapper, "Changes");
    expect(wrapper.text()).toContain("stash@{0}");
    expect(wrapper.text()).toContain("WIP");

    await byText(wrapper, "button", "Clear selection").trigger("click");
    const applySelected = byText(wrapper, "button", "Apply selected");
    expect(applySelected.attributes("disabled")).toBeDefined();
    await byText(wrapper, "button", "Select all").trigger("click");

    await byText(wrapper, "button", "Pop Stash").trigger("click");
    expect(wrapper.emitted("restoreStashSelection")?.[0]).toEqual([stash, ["src/a.ts", "src/b.ts"], true]);

    await byText(wrapper, "button", "Apply").trigger("click");
    expect(wrapper.emitted("restoreStashSelection")?.[1]).toEqual([stash, ["src/a.ts", "src/b.ts"], false]);

    await byText(wrapper, "button", "Drop").trigger("click");
    expect(wrapper.emitted("stashDrop")).toEqual([[0]]);

    // click stash row (has path text)
    const stashRow = wrapper.findAll("div").find((n) => n.text().includes("a.ts") && n.attributes("class")?.includes("cursor-pointer"));
    expect(stashRow).toBeTruthy();
    await stashRow!.trigger("click");
    expect(wrapper.emitted("viewDiff")?.some((args) => (args[0] as { path: string }).path === "src/a.ts")).toBe(true);

    await clickTab(wrapper, "Info");
    expect(wrapper.text()).toContain("Original Branch");
    expect(wrapper.text()).toContain("Parent Commit");
  });

  it("shows manual bisect actions when available", async () => {
    const wrapper = mountDetails({ bugAutopsyEnabled: true, manualBisect: null });
    await clickTab(wrapper, "Info");
    expect(wrapper.text()).toContain("Bug Autopsy");
    const start = wrapper.findAll("button").find((b) => b.text().includes("Start Bug Autopsy"));
    expect(start).toBeTruthy();
    await start!.trigger("click");
    expect(wrapper.emitted("startManualBisect")).toEqual([[sha]]);
  });
});
