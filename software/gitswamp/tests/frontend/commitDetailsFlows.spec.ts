import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import CommitDetails from "@/view/commit/CommitDetails.vue";
import type { CommitFileInfo, CommitInfo, FileStatusInfo, StashInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const path = "/work/changes";
const sha = "a".repeat(40);
const commit: CommitInfo = {
  sha, short_sha: sha.slice(0, 7), message: "Add request fixtures\n\nPreserve the original description.",
  author_name: "Ana", author_email: "ana@example.invalid", committer_name: "Ivo", committer_email: "ivo@example.invalid",
  parent_shas: ["b".repeat(40)], refs: ["main"], time_ago: "today", timestamp: 1700000000,
};
const changed: CommitFileInfo[] = [
  { path: "src/api/client.ts", status: "modified", additions: 9, deletions: 2 },
  { path: "src/api/removed.ts", status: "deleted", additions: 0, deletions: 8 },
  { path: "docs/start.md", status: "added", additions: 3, deletions: 0 },
];
const staged: FileStatusInfo = { path: "src/api/client.ts", status: "modified", staged: true, conflicted: false };
const untracked: FileStatusInfo = { path: "docs/guide.md", status: "untracked", staged: false, conflicted: false };
const stash: StashInfo = { index: 2, branch: "main", parent_sha: sha, stash_sha: "cc".repeat(20), message: "Paused changes", timestamp: "" };

type Props = InstanceType<typeof CommitDetails>["$props"];
function details(overrides: Partial<Props> = {}) {
  return mount(CommitDetails, { props: {
    commit, isWorkingChanges: false, repoPath: path, commitFiles: changed, stagedFiles: [], unstagedFiles: [], ...overrides,
  }, global: { stubs: { teleport: true } } });
}
function button(wrapper: VueWrapper, label: string) {
  const item = wrapper.findAll("button").find(candidate => candidate.text().trim() === label);
  if (!item) throw new Error("Missing action: " + label);
  return item;
}

enableAutoUnmount(afterEach);
beforeEach(() => {
  localStorage.clear();
  ipc.mockReset();
  ipc.mockImplementation(async name => ({
    get_commit_tree_paths: ["src/api/client.ts", "src/api/sibling.ts", "docs/start.md"],
    get_empty_directories: [], get_available_external_editors: ["vscode", "explorer"],
    get_commit_coauthors: [{ name: "Sara", email: "sara@example.invalid" }],
    get_staged_diff_summary: { total_lines_added: 2, total_lines_removed: 1, files: [] },
  }[name] ?? null) as never);
});

describe("Commit details interactions", () => {
  it("shows the actual authorship and edits the subject without replacing the description", async () => {
    const wrapper = details({
      canAmendSelectedCommit: true,
      commit: { ...commit, message: commit.message + "\n\nCo-authored-by: Sara <sara@example.invalid>" },
    });
    await button(wrapper, "Info").trigger("click");
    await flushPromises();
    for (const name of ["Ana", "Ivo", "Sara"]) expect(wrapper.text()).toContain(name);
    expect(ipc).toHaveBeenCalledWith("get_commit_coauthors", { path, sha });
    await wrapper.setProps({ commit });
    expect(wrapper.find('[aria-label="Co-authors"]').exists()).toBe(false);
    const subject = wrapper.findAll("div.cursor-text").find(node => node.text() === "Add request fixtures")!;
    await subject.trigger("click");
    await wrapper.get('textarea[rows="2"]').setValue("Document request fixtures");
    await button(wrapper, "Update Message").trigger("click");
    expect(wrapper.emitted("amendCommitMessage")).toEqual([["Document request fixtures\n\nPreserve the original description."]]);
  });

  it("opens the selected commit's path and scopes a map to the chosen directory", async () => {
    const wrapper = details();
    await button(wrapper, "Changes").trigger("click");
    await wrapper.findAll("div").find(node => node.text() === "removed.ts")!.trigger("click");
    expect(wrapper.emitted("viewDiff")).toEqual([[{ path: "src/api/removed.ts", sha, staged: false }]]);
    await wrapper.get("button:has(svg.lucide-map)").trigger("click");
    const docs = wrapper.findAll("button").find(node => node.text().trim().startsWith("docs"))!;
    await docs.trigger("click");
    expect(wrapper.text()).toContain("start.md");
    expect(wrapper.text()).not.toContain("removed.ts");
  });

  it("shows a historical tree without confusing changed and unchanged files", async () => {
    const wrapper = details();
    await button(wrapper, "Changes").trigger("click");
    await wrapper.get("button:has(svg.lucide-folder-tree)").trigger("click");
    const all = wrapper.findAll("label").find(node => node.text().includes("View all"))!;
    await all.get("input").setValue(true);
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("get_commit_tree_paths", expect.objectContaining({ path, sha }));
    const folder = wrapper.findAll("button").find(node => node.text() === "src");
    if (folder) await folder.trigger("click");
    expect(wrapper.text()).toContain("Changed files");
    expect(wrapper.text()).toContain("api");
  });

  it("keeps the message after failure and clears only the draft that actually succeeded", async () => {
    const wrapper = details({ commit: null, isWorkingChanges: true, stagedFiles: [staged], unstagedFiles: [untracked] });
    const subject = wrapper.get('input[placeholder="Commit message..."]');
    await subject.setValue("Record API fixtures");
    await button(wrapper, "Commit Changes").trigger("click");
    const [request] = wrapper.emitted("commit")![0] as [{ message: string; allowEmpty: boolean; done: (ok: boolean) => void }];
    expect(request).toMatchObject({ message: "Record API fixtures", allowEmpty: false });
    request.done(false);
    await flushPromises();
    expect((subject.element as HTMLInputElement).value).toBe("Record API fixtures");
    await subject.setValue("Draft written while saving");
    request.done(true);
    await flushPromises();
    expect((subject.element as HTMLInputElement).value).toBe("Draft written while saving");
    await button(wrapper, "Commit Changes").trigger("click");
    (wrapper.emitted("commit")![1][0] as typeof request).done(true);
    await flushPromises();
    expect((subject.element as HTMLInputElement).value).toBe("");
  });

  it("applies or pops only the checked stash entries, preserving the stash identity", async () => {
    const wrapper = details({ commit: null, selectedStash: stash, isStash: true, stashFiles: changed });
    await button(wrapper, "Changes").trigger("click");
    expect(wrapper.text()).toContain("3 of 3 selected");
    await wrapper.get('input[aria-label="Select src/api/removed.ts"]').setValue(false);
    await button(wrapper, "Apply selected").trigger("click");
    await button(wrapper, "Pop selected").trigger("click");
    expect(wrapper.emitted("restoreStashSelection")).toEqual([
      [stash, ["src/api/client.ts", "docs/start.md"], false],
      [stash, ["src/api/client.ts", "docs/start.md"], true],
    ]);
    await button(wrapper, "Select all").trigger("click");
    await button(wrapper, "Clear selection").trigger("click");
    expect(button(wrapper, "Pop selected").attributes("disabled")).toBeDefined();
  });

  it("routes manual conflict resolution and leaves the ordinary commit disabled", async () => {
    const conflicted: FileStatusInfo = { path: "src/shared/locked.ts", status: "conflicted", staged: false, conflicted: true };
    const wrapper = details({ commit: null, isWorkingChanges: true, stagedFiles: [staged], hasConflicts: true, conflictFiles: [conflicted] });
    await wrapper.get('input[placeholder="Commit message..."]').setValue("Try without conflict resolution");
    expect(button(wrapper, "Commit Changes").attributes("disabled")).toBeDefined();
    await wrapper.findAll("div").find(node => node.text() === "locked.ts")!.trigger("click");
    expect(wrapper.emitted("manualResolve")).toEqual([[conflicted.path]]);
    expect(wrapper.emitted("commit")).toBeUndefined();
  });
});
