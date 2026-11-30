import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import FileDiffViewer from "@/shared/ui/FileDiffViewer.vue";
import DiffLineAction from "@/shared/ui/DiffLineAction.vue";
import { clearDiffViewerCaches } from "@/shared/config/diffViewCache";
import type { CommitInfo, FileBlameLine, FileDiff } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/shared/config/code-view/useDiffSyntax", () => ({ useDiffSyntax: () => ({ get: () => undefined }) }));

const ipc = vi.mocked(invoke);
const repoPath = "/work/diff";
const filePath = "src/index.ts";
const root = "a".repeat(40);
const tip = "b".repeat(40);
const unrelated = "c".repeat(40);
const diff: FileDiff = {
  path: filePath, old_path: null, status: "modified", is_binary: false,
  hunks: [{
    old_start: 1, new_start: 1, old_lines: 2, new_lines: 3, header: "@@ -1,2 +1,3 @@",
    lines: [
      { line_type: "context", old_line_no: 1, new_line_no: 1, content: "const stable = true;\n" },
      { line_type: "deletion", old_line_no: 2, new_line_no: null, content: "const value = 1;\n" },
      { line_type: "addition", old_line_no: null, new_line_no: 2, content: "const value = 2;\n" },
      { line_type: "addition", old_line_no: null, new_line_no: 3, content: "const added = true;\n" },
    ],
  }],
};
const commit = (sha: string, message: string, parent_shas: string[] = []): CommitInfo => ({
  sha, short_sha: sha.slice(0, 7), message, parent_shas, refs: [], author_name: "Ana",
  author_email: "ana@example.invalid", timestamp: 1700000000, time_ago: "now",
});
const blame: FileBlameLine[] = [
  { line_no: 1, commit_sha: root, short_sha: "aaaaaaa", author: "Ana", author_email: "ana@example.invalid", summary: "Original", author_time: 1700000000, is_uncommitted: false, code: "const stable = true;" },
  { line_no: 2, commit_sha: root, short_sha: "aaaaaaa", author: "Ana", author_email: "ana@example.invalid", summary: "Original", author_time: 1700000000, is_uncommitted: false, code: "const value = 2;" },
  { line_no: 3, commit_sha: tip, short_sha: "bbbbbbb", author: "Ivo", author_email: "ivo@example.invalid", summary: "Add line", author_time: 1700000010, is_uncommitted: false, code: "const added = true;" },
];
const newContents = "const stable = true;\nconst value = 2;\nconst added = true;\n";
const oldContents = "const stable = true;\nconst value = 1;\n";
type Props = InstanceType<typeof FileDiffViewer>["$props"];
function viewer(overrides: Partial<Props> = {}) {
  return mount(FileDiffViewer, { props: { repoPath, filePath, ...overrides }, global: { stubs: { teleport: true } } });
}
const button = (wrapper: ReturnType<typeof viewer>, label: string) => {
  const item = wrapper.findAll("button").find(candidate => candidate.text().trim() === label);
  if (!item) throw new Error("Missing diff action: " + label);
  return item;
};

enableAutoUnmount(afterEach);
beforeEach(() => {
  clearDiffViewerCaches();
  localStorage.clear();
  ipc.mockReset();
  ipc.mockImplementation(async (command, args) => {
    const { sha } = (args ?? {}) as Record<string, unknown>;
    if (command === "get_working_diff" || command === "get_commit_diff") return diff as never;
    if (command === "get_file_content") return (sha === root ? oldContents : newContents) as never;
    if (command === "get_file_blame") return blame as never;
    if (command === "get_commits") return [commit(tip, "Second version", [root]), commit(unrelated, "Other file"), commit(root, "First version")] as never;
    if (command === "get_commit_files") return [{ path: sha === unrelated ? "README.md" : filePath }] as never;
    return null as never;
  });
});

describe("Working and historical diff views", () => {
  it("renders unified and split rows, pairing an edited line without hiding added content", async () => {
    const wrapper = viewer();
    await flushPromises();
    expect(wrapper.text()).toContain("const value = 1;");
    expect(wrapper.text()).toContain("const value = 2;");
    await wrapper.get('[title="Split view"]').trigger("click");
    expect(wrapper.text()).toContain("const stable = true;");
    expect(wrapper.text()).toContain("const value = 1;");
    expect(wrapper.text()).toContain("const value = 2;");
    expect(wrapper.text()).toContain("const added = true;");
    await wrapper.get('[title="Diff view"]').trigger("click");
    expect(wrapper.findAll("[data-diff-line]")).toHaveLength(3);
  });

  it("applies an exact line or a hunk to the intended branch and never applies a context line", async () => {
    const wrapper = viewer({ expectedBranch: "topic" });
    await flushPromises();
    wrapper.getComponent(DiffLineAction).vm.$emit("apply", 0, 0);
    expect(ipc.mock.calls.some(([name]) => name === "apply_diff_line")).toBe(false);
    wrapper.getComponent(DiffLineAction).vm.$emit("apply", 0, 2);
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("apply_diff_line", {
      path: repoPath, expectedBranch: "topic", filePath, hunkIndex: 0, lineIndex: 2, expected: diff.hunks[0].lines[2], staged: false,
    });
    await button(wrapper, "Stage Hunk").trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("stage_hunk", { path: repoPath, expectedBranch: "topic", filePath, hunkIndex: 0 });
    expect(wrapper.emitted("refresh")).toHaveLength(2);
    await wrapper.setProps({ staged: true });
    await flushPromises();
    await button(wrapper, "Unstage Hunk").trigger("click");
    expect(ipc).toHaveBeenCalledWith("unstage_hunk", expect.objectContaining({ hunkIndex: 0, filePath }));
  });

  it("loads blame for the selected SHA, does not refetch when toggled, and never offers staged commands in history", async () => {
    const wrapper = viewer({ commitSha: tip });
    await flushPromises();
    expect(wrapper.find('[title="Edit file"]').exists()).toBe(false);
    expect(wrapper.findComponent(DiffLineAction).exists()).toBe(false);
    const toggle = wrapper.get('[title="Toggle blame panel"]');
    await toggle.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("get_file_blame", { path: repoPath, filePath, sha: tip });
    expect(wrapper.text()).toContain("Ana");
    expect(wrapper.text()).toContain("Ivo");
    await toggle.trigger("click");
    await toggle.trigger("click");
    expect(ipc.mock.calls.filter(([name]) => name === "get_file_blame")).toHaveLength(1);
    await wrapper.get('[title="File view"]').trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("get_file_content", { path: repoPath, filePath, sha: tip });
  });

  it("orders actual file timeline versions oldest-first and skips unrelated commits", async () => {
    const wrapper = viewer();
    await flushPromises();
    await wrapper.get('[title="Play visual history of this file"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Frame 1 / 2");
    expect(wrapper.text()).toContain("First version");
    expect(ipc).not.toHaveBeenCalledWith("get_file_content", expect.objectContaining({ sha: unrelated }));
    await wrapper.get('[title="Next frame"]').trigger("click");
    expect(wrapper.text()).toContain("Second version");
    expect(wrapper.text()).toContain("Frame 2 / 2");
    await wrapper.get('[title="Previous frame"]').trigger("click");
    expect(wrapper.text()).toContain("First version");
  });

  it("renders a diff load failure and can retry for the same file", async () => {
    ipc.mockRejectedValueOnce(new Error("Diff data temporarily unavailable"));
    const wrapper = viewer();
    await flushPromises();
    expect(wrapper.text()).toContain("Diff data temporarily unavailable");
    await button(wrapper, "Retry").trigger("click");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Diff data temporarily unavailable");
    expect(wrapper.text()).toContain("const value = 2;");
  });
});
