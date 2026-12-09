import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import ConflictResolver from "@/shared/ui/ConflictResolver.vue";
import FastScripts from "@/features/repository/fast-scripts/FastScriptsPanel.vue";
import Pickaxe from "@/features/repository/pickaxe/PickaxeSearchPanel.vue";
import { parseReleaseNotesLog, buildReleaseNotesMarkdown, defaultReleaseNotesFileName } from "@/features/release-notes/releaseNotes";
import { getStoredFastScripts } from "@/shared/config/fastScriptsPreferences";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const repo = "/work/utility";
const file = "src/config.ts";
const sha = "a".repeat(40);
const conflict = [
  "header", "<<<<<<< HEAD", "const ours = 1;", "||||||| base", "const old = 1;", "=======", "const theirs = 2;", ">>>>>>> topic",
  "separator", "<<<<<<< HEAD", "keep local", "=======", "keep incoming", ">>>>>>> topic", "footer", "",
].join("\n");

const button = (wrapper: VueWrapper, label: string) => {
  const match = wrapper.findAll("button").find(item => item.text().trim() === label);
  if (!match) throw new Error("Missing action: " + label);
  return match;
};
function resolver() {
  return mount(ConflictResolver, { props: { repoPath: repo, filePath: file, expectedBranch: "topic", embedded: true } });
}

enableAutoUnmount(afterEach);
beforeEach(() => { localStorage.clear(); ipc.mockReset(); });

describe("Repository utilities", () => {
  it("requires a decision for each conflict and saves only the selected lines before staging", async () => {
    ipc.mockImplementation(async command => (command === "get_file_content" ? conflict : null) as never);
    const ui = resolver();
    await flushPromises();
    expect(ui.text()).toContain("Conflict 2 of 2");
    const save = button(ui, "Save & Stage");
    expect(save.attributes("disabled")).toBeDefined();
    await ui.findAll('[title="Take all from your branch"]')[0].trigger("click");
    expect(save.attributes("disabled")).toBeDefined();
    await ui.findAll('[title="Keep both sections"]')[1].trigger("click");
    expect(save.attributes("disabled")).toBeUndefined();
    await save.trigger("click");
    await flushPromises();
    expect(ipc.mock.calls.map(([name]) => name)).toEqual(["get_file_content", "save_file_content", "stage_file"]);
    expect(ipc).toHaveBeenCalledWith("save_file_content", {
      path: repo, expectedBranch: "topic", filePath: file, content: "header\nconst ours = 1;\nseparator\nkeep local\nkeep incoming\nfooter\n",
    });
    expect(ui.emitted("resolved")).toHaveLength(1);
  });

  it("resets conflict choices and never stages if the resolved file could not be saved", async () => {
    ipc.mockImplementation(async command => {
      if (command === "save_file_content") throw new Error("Read-only");
      return conflict as never;
    });
    const ui = resolver();
    await flushPromises();
    for (const action of ui.findAll('[title="Take all from incoming branch"]')) await action.trigger("click");
    expect(button(ui, "Save & Stage").attributes("disabled")).toBeUndefined();
    await button(ui, "Reset").trigger("click");
    expect(button(ui, "Save & Stage").attributes("disabled")).toBeDefined();
    for (const action of ui.findAll('[title="Take all from incoming branch"]')) await action.trigger("click");
    await button(ui, "Save & Stage").trigger("click");
    await flushPromises();
    expect(ui.text()).toContain("Read-only");
    expect(ipc.mock.calls.some(([name]) => name === "stage_file")).toBe(false);
    expect(ui.emitted("resolved")).toBeUndefined();
  });

  it("recovers from a rejected read and switches to the marker-free resolution UI", async () => {
    ipc.mockRejectedValueOnce("File missing").mockResolvedValueOnce("Plain contents");
    const ui = resolver();
    await flushPromises();
    expect(ui.text()).toContain("File missing");
    await button(ui, "Retry").trigger("click");
    await flushPromises();
    expect(ui.text()).toContain("Resolve Conflicts - Choose Method");
    expect(button(ui, "Save & Stage").attributes("disabled")).toBeDefined();
  });

  it("runs pickaxe for an exact string and opens the matching renamed path at its SHA", async () => {
    ipc.mockImplementation(async (_name, payload) => {
      const { args } = payload as { args: string[] };
      if (args[2] === "log") {
        return ("\x1e" + [sha, "aaaaaaa", "Ana", "1700000000", "2023-11-14", "Rename configuration"].join("\x1f")
          + "\nR099\tsrc/old.ts\tsrc/config.ts\n") as never;
      }
      return "diff --git a/src/old.ts b/src/config.ts\n@@ -1 +1 @@\n-oldName\n+configName\n" as never;
    });
    const ui = mount(Pickaxe, { props: { visible: true, repoPath: repo }, global: { stubs: { teleport: true } } });
    await ui.get('input[placeholder^="Exact string"]').setValue("configName");
    await ui.get('input[placeholder="Path filter"]').setValue("src/");
    await ui.get('input[placeholder^="Exact string"]').trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("run_git_command", { path: repo, args: expect.arrayContaining(["-SconfigName", "--all", "--no-merges", "src/"]) });
    expect(ui.text()).toContain("1 commit, 1 file");
    await ui.findAll("button").find(item => item.text().includes("Rename configuration"))!.trigger("click");
    expect(ui.emitted("openResult")?.[0][0]).toMatchObject({ sha, filePath: file, oldPath: "src/old.ts" });
    expect(ipc).toHaveBeenCalledWith("run_git_command", { path: repo, args: expect.arrayContaining(["show", sha, file]) });
  });

  it("shows a no-results state and ignores an empty history query", async () => {
    ipc.mockResolvedValue("");
    const ui = mount(Pickaxe, { props: { visible: true, repoPath: repo }, global: { stubs: { teleport: true } } });
    const query = ui.get('input[placeholder^="Exact string"]');
    await query.trigger("keydown", { key: "Enter" });
    expect(ipc).not.toHaveBeenCalled();
    await query.setValue("not in history");
    await query.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(ui.text()).toContain("No commits changed that exact string.");
    await ui.get('[title="Close results"]').trigger("click");
    expect(ui.text()).not.toContain("Search results");
  });

  it("saves and runs repository scripts but does not expose them in an unrelated workspace", async () => {
    const ui = mount(FastScripts, { props: { repoPath: repo }, global: { stubs: { teleport: true } } });
    await button(ui, "New Script").trigger("click");
    await ui.get('input[placeholder="e.g. Rebuild and run tests"]').setValue("Report version");
    await ui.get("textarea").setValue("git --version");
    await button(ui, "Save & Run").trigger("click");
    expect(ui.emitted("run")).toEqual([[{ type: "shell", body: "git --version", name: "Report version" }]]);
    expect(getStoredFastScripts()[0]).toMatchObject({ name: "Report version", scope: "repo", repoPath: repo });
    await ui.setProps({ repoPath: "/work/different" });
    expect(ui.text()).not.toContain("Report version");
  });

  it("groups conventional commits into release notes and explicitly reports an empty merge range", () => {
    const text = [
      [sha, "aaaaaaa", "Ana", "2025-02-01", "feat(api)!: Replace the response envelope"],
      ["b".repeat(40), "bbbbbbb", "Ivo", "2025-02-02", "fix(diff): Preserve selected files"],
      ["c".repeat(40), "ccccccc", "Ana", "2025-02-03", "docs(setup): Explain CLI flags"],
    ].map(row => "\x1e" + row.join("\x1f")).join("");
    const parsed = parseReleaseNotesLog(text);
    const generatedAt = new Date("2025-02-04T07:00:00Z");
    const context = { sourceRef: "origin/release/topic", targetRef: "main", fromSha: sha, toSha: "c".repeat(40), generatedAt };
    const markdown = buildReleaseNotesMarkdown(parsed, context);
    expect(markdown).toContain("Breaking Changes");
    expect(markdown).toContain("Preserve selected files");
    expect(markdown).toContain("Explain CLI flags");
    expect(markdown).toContain("2025\\-02\\-01 to 2025\\-02\\-03");
    expect(buildReleaseNotesMarkdown([], context)).toContain("No non-merge commits were found");
    expect(defaultReleaseNotesFileName(context.sourceRef, context.targetRef, generatedAt)).toBe("release-notes-main-release-topic-2025-02-04.md");
  });
});
