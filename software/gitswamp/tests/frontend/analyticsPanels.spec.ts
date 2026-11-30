import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import TimeMachine from "@/view/commit/CommitTimeMachinePanel.vue";
import RiskPanel from "@/view/commit/CommitConflictHeatmapPanel.vue";
import Productivity from "@/view/commit/CommitProductivityPanel.vue";
import Burnout from "@/view/commit/CommitBurnoutAnalyticsPanel.vue";
import type { CommitInfo, ConflictHotspot } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const newSha = "dd1".padEnd(40, "0");
const oldSha = "bb2".padEnd(40, "0");
const timestamp = (day: number, hour: number) => new Date(2025, 1, day, hour).getTime() / 1000;
const commits: CommitInfo[] = [
  { sha: newSha, short_sha: "dd10000", message: "Merge fix for parser", refs: ["main"], parent_shas: [oldSha, "tip"], author_name: "Ana", author_email: "ana@example.invalid", timestamp: timestamp(4, 22), time_ago: "now" },
  { sha: oldSha, short_sha: "bb20000", message: "Introduce parser", refs: [], parent_shas: [], author_name: "Ivo", author_email: "ivo@example.invalid", timestamp: timestamp(3, 11), time_ago: "now" },
];
const hotspots: ConflictHotspot[] = [
  { path: "src/parser.ts", score: 110, merge_touches: 50, conflict_mentions: 20, collision_index: 20 },
  { path: "src/view.ts", score: 64, merge_touches: 20, conflict_mentions: 8, collision_index: 8 },
  { path: "docs/usage.md", score: 14, merge_touches: 8, conflict_mentions: 3, collision_index: 3 },
];

function button(wrapper: VueWrapper, label: string) {
  const match = wrapper.findAll("button").find(item => item.text().trim() === label);
  if (!match) throw new Error(`Missing analytics button: ${label}`);
  return match;
}

enableAutoUnmount(afterEach);
beforeEach(() => { ipc.mockReset(); });
afterEach(() => vi.useRealTimers());

describe("Repository analytics panels", () => {
  it("navigates snapshots from SHA and reads a historical file without touching the worktree", async () => {
    vi.useFakeTimers();
    ipc.mockImplementation(async (name, args) => {
      const { sha } = (args ?? {}) as Record<string, unknown>;
      if (name === "get_commits") return commits as never;
      if (name === "get_commit_files") return [{ path: sha === newSha ? "src/parser.ts" : "docs/usage.md", status: "modified", additions: 5, deletions: 1 }] as never;
      if (name === "get_commit_tree_paths") return (sha === newSha ? ["src/parser.ts", "src/view.ts", "README.md"] : ["docs/usage.md"]) as never;
      if (name === "get_file_content") return (sha === newSha ? "export const historical = 7;" : "Original documentation") as never;
      throw new Error(name);
    });
    const wrapper = mount(TimeMachine, { props: { repoPath: "/samples/time" } });
    await vi.advanceTimersByTimeAsync(400);
    expect(wrapper.text()).toContain("Frame 1 / 2");
    const folder = wrapper.findAll("button.entry-dir").find(item => item.text().includes("src"))!;
    await folder.trigger("click");
    const file = wrapper.findAll("button.entry-file").find(item => item.text().includes("parser.ts"))!;
    await file.trigger("click");
    await vi.advanceTimersByTimeAsync(0);
    expect(ipc).toHaveBeenCalledWith("get_file_content", expect.objectContaining({ path: "/samples/time", filePath: "src/parser.ts" }));
    expect(wrapper.text()).toContain("historical");
    await wrapper.get('input[placeholder="Search commit by SHA..."]').setValue("bb2");
    await vi.advanceTimersByTimeAsync(400);
    expect(wrapper.text()).toContain("Frame 2 / 2");
    expect(wrapper.text()).toContain("Introduce parser");
    expect(wrapper.text()).not.toContain("historical");
    expect(wrapper.text()).toContain("Original documentation");
    expect(ipc.mock.calls.map(([name]) => name).every(name => ["get_commits", "get_commit_files", "get_commit_tree_paths", "get_file_content"].includes(name))).toBe(true);
  });

  it("updates conflict samples and filters independently of the repository tree", async () => {
    ipc.mockImplementation(async name => {
      if (name === "get_conflict_hotspots") return hotspots as never;
      if (name === "get_conflict_pairs") return [{ left_path: "src/parser.ts", right_path: "src/view.ts", co_touches: 8, conflict_touches: 3, score: 11 }] as never;
      if (name === "get_repository_tree_paths") return ["src/parser.ts", "src/view.ts", "docs/usage.md", "unmodified.txt"] as never;
      throw new Error(name);
    });
    const wrapper = mount(RiskPanel, { props: { repoPath: "/samples/risk" } });
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("get_conflict_hotspots", { path: "/samples/risk", maxCount: 500 });
    expect(wrapper.text()).toContain("3 results");
    expect(wrapper.find(".pair-compact-card").text()).toContain("src/view.ts");
    await wrapper.get('input[placeholder="Search suspect file paths..."]').setValue("usage");
    expect(wrapper.text()).toContain("1 result");
    const dir = wrapper.findAll(".repo-tree-row").find(row => row.text().includes("src"))!;
    await dir.trigger("click");
    expect(wrapper.text()).toContain("No suspect files for this filter.");
    await button(wrapper, "Clear tree scope").trigger("click");
    expect(wrapper.text()).toContain("1 result");
    await button(wrapper, "300").trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("get_conflict_hotspots", { path: "/samples/risk", maxCount: 300 });
    expect(wrapper.text()).toContain("1 result");
  });

  it("switches productivity from preview to complete history while preserving the selected author", async () => {
    ipc.mockImplementation(async name => ({
      get_commits: commits, get_author_deletion_stats: [["Ana", 25, 1], ["Ivo", 5, 1]],
      get_conflict_hotspots: hotspots,
    })[name] as never);
    const wrapper = mount(Productivity, { props: { repoPath: "/samples/productivity" } });
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("get_commits", { path: "/samples/productivity", maxCount: 300 });
    expect(wrapper.text()).toContain("Ana");
    await wrapper.get("select").setValue("Ivo");
    await button(wrapper, "Load all").trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("get_commits", { path: "/samples/productivity", maxCount: 60000 });
    expect((wrapper.get("select").element as HTMLSelectElement).value).toBe("Ivo");
    expect(wrapper.findAll("button").some(item => item.text() === "Load all")).toBe(false);
  });

  it("keeps seeded analytics available when background history fails", async () => {
    ipc.mockImplementation(async (_name, args) => {
      const { args: gitArgs } = args as { args: string[] };
      if (!gitArgs.includes("--name-only")) throw new Error("history unavailable");
      return [
        ["__GITSWAMP_COMMIT__", "Ana", "ana@example.invalid", "Fix parser"].join("\x1f"),
        "src/parser.ts", "",
        ["__GITSWAMP_COMMIT__", "Ivo", "ivo@example.invalid", "Update parser"].join("\x1f"),
        "src/parser.ts",
        ["__GITSWAMP_COMMIT__", "Ana", "ana@example.invalid", "Fix startup"].join("\x1f"),
        "src/parser.ts",
      ].join("\n") as never;
    });
    const wrapper = mount(Burnout, { props: { repoPath: "/samples/rhythm", commits } });
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("run_git_command", expect.objectContaining({ args: expect.arrayContaining(["--all"]) }));
    expect(wrapper.text()).toContain("50%");
    expect(wrapper.text()).toContain("Ana");
    expect(wrapper.text()).toContain("src/parser.ts");
    await wrapper.get('[title="Back to Git Graph"]').trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
});
