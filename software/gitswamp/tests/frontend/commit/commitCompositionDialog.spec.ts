import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import CommitCompositionDialog from "@/features/repository/CommitCompositionDialog.vue";
import { COMMIT_ANALYZER_SETTINGS_STORAGE_KEY } from "@/shared/config/commitAnalyzerPreferences";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);
const repoPath = "/repos/project";

function plan() {
  return {
    branch: "main", snapshot: "reviewed", maxGroups: 4, limited: false, requiresBuildVerification: false,
    changes: [
      { path: "src/note.ts", status: "modified", staged: true, partial: true, kind: "source", added: 2, removed: 1 },
      { path: "docs/guide.md", status: "added", staged: false, partial: false, kind: "docs", added: 3, removed: 0 },
    ],
    units: [{ id: 0, changes: [0] }, { id: 1, changes: [1] }],
    groups: [{ subject: "Fix(notes): Keep staged lines", description: "Preserve the index state.", units: [0] },
      { subject: "Docs(guide): Explain the workflow", description: "Document the review steps.", units: [1] }],
    review: { findings: [] as { path: string; line: number; kind: string }[], skipped: [] as string[], large_files: [] as { path: string; size: number }[] },
  };
}

function composer(data = plan()) {
  ipc.mockImplementation(async command => {
    if (command === "plan_commit_composition") return data;
    if (command === "apply_commit_composition") return ["first", "second"];
    throw new Error(`Unexpected command: ${command}`);
  });
  const wrapper = mount(CommitCompositionDialog, { props: { repoPath } });
  const row = (index: number) => wrapper.findAll('[aria-label="Proposed commits"] li button')[index];
  const submit = () => wrapper.get(".composer-confirm");
  const button = (label: string) => wrapper.findAll("button").find(item => item.text() === label)!;
  return { wrapper, row, submit, button };
}

enableAutoUnmount(afterEach);
beforeEach(() => {
  ipc.mockReset();
  localStorage.setItem(COMMIT_ANALYZER_SETTINGS_STORAGE_KEY, JSON.stringify({ enabled: false }));
});
afterEach(() => {
  localStorage.removeItem(COMMIT_ANALYZER_SETTINGS_STORAGE_KEY);
  vi.useRealTimers();
});

describe("Commit composition dialog", () => {
  it("shows newest first but creates commits oldest first using the reviewed snapshot", async () => {
    const ui = composer();
    await flushPromises();
    expect(ui.row(0).text()).toContain("Explain the workflow");
    expect(ui.row(1).text()).toContain("Keep staged lines");
    await ui.submit().trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenLastCalledWith("apply_commit_composition", expect.objectContaining({ path: repoPath, snapshot: "reviewed", drafts: plan().groups }));
    expect(ui.wrapper.emitted("committed")).toEqual([[2]]);
  });

  it("reorders the output series and updates both rows", async () => {
    const ui = composer();
    await flushPromises();
    await ui.wrapper.get('[aria-label="Move commit down"]').trigger("click");
    expect(ui.row(0).text()).toContain("Keep staged lines");
    await ui.submit().trigger("click");
    expect(ipc).toHaveBeenLastCalledWith("apply_commit_composition", expect.objectContaining({ drafts: [...plan().groups].reverse() }));
  });

  it("moves a single reviewed change and drops the group that becomes empty", async () => {
    const ui = composer();
    await flushPromises();
    const transfer = ui.wrapper.get<HTMLSelectElement>('select[aria-label="Move docs/guide.md"]');
    const target = [...transfer.element.options].find(option => option.textContent?.includes("Keep staged lines"))!;
    await transfer.setValue(target.value);
    expect(ui.wrapper.findAll(".composer-row")).toHaveLength(1);
    expect(ui.wrapper.findAll('[aria-label="Changed files"] li')).toHaveLength(2);
    expect(ui.wrapper.text()).toContain("Staged only");
    await ui.submit().trigger("click");
    expect(ipc).toHaveBeenLastCalledWith("apply_commit_composition", expect.objectContaining({ drafts: [expect.objectContaining({ units: [0, 1] })] }));
  });

  it("cannot submit an empty draft and can remove it without losing existing commits", async () => {
    const ui = composer();
    await flushPromises();
    await ui.wrapper.get('[aria-label="Add commit"]').trigger("click");
    expect(ui.wrapper.findAll(".composer-row")).toHaveLength(3);
    expect(ui.submit().attributes("disabled")).toBeDefined();
    await ui.button("Remove empty commit").trigger("click");
    expect(ui.wrapper.findAll(".composer-row")).toHaveLength(2);
    expect(ui.submit().attributes("disabled")).toBeUndefined();
  });

  it("keeps the issue-closing line at the end of the selected commit description", async () => {
    const ui = composer();
    await flushPromises();
    await ui.wrapper.get('.composer-bulk input').setValue("#123");
    await ui.button("Apply to all").trigger("click");
    await ui.wrapper.get('.composer-editor input[type="checkbox"]').setValue(true);
    await ui.submit().trigger("click");
    expect(ipc).toHaveBeenLastCalledWith("apply_commit_composition", expect.objectContaining({ drafts: [
      { ...plan().groups[0], subject: "Fix(notes): #123 Keep staged lines" },
      { ...plan().groups[1], subject: "Docs(guide): #123 Explain the workflow", description: "Document the review steps.\n\nCloses #123" },
    ] }));
  });

  it("does not carry an issue-closure confirmation to a different or invalid tag", async () => {
    const ui = composer();
    await flushPromises();
    const tag = ui.wrapper.get(".composer-tag input");
    await tag.setValue("#123");
    await ui.wrapper.get('.composer-editor input[type="checkbox"]').setValue(true);
    await tag.setValue("#124");
    expect(ui.wrapper.get<HTMLInputElement>('.composer-editor input[type="checkbox"]').element.checked).toBe(false);
    await tag.setValue("invalid tag");
    expect(tag.attributes("aria-invalid")).toBe("true");
    expect(ui.submit().attributes("disabled")).toBeDefined();
  });

  it("requires reviewing warnings and blocks oversized files even after approval", async () => {
    const data = plan();
    data.review.skipped = ["A file could not be reviewed"];
    const ui = composer(data);
    await flushPromises();
    expect(ui.submit().attributes("disabled")).toBeDefined();
    await ui.wrapper.get('.composer-notices input[type="checkbox"]').setValue(true);
    expect(ui.submit().attributes("disabled")).toBeUndefined();
    data.review.large_files = [{ path: "large.zip", size: 130 * 1024 ** 2 }];
    await ui.wrapper.get('[aria-label="Regenerate plan"]').trigger("click");
    await flushPromises();
    await ui.wrapper.get('.composer-notices input[type="checkbox"]').setValue(true);
    expect(ui.wrapper.text()).toContain("Git LFS Manager");
    expect(ui.submit().attributes("disabled")).toBeDefined();
  });

  it("requires a build command when verification is necessary for the series", async () => {
    const ui = composer({ ...plan(), requiresBuildVerification: true });
    await flushPromises();
    expect(ui.submit().attributes("disabled")).toBeDefined();
    await ui.wrapper.get('.composer-verify input[type="checkbox"]').setValue(true);
    expect(ui.submit().attributes("disabled")).toBeDefined();
    await ui.wrapper.get('.composer-build-command input').setValue("  cargo check --locked ");
    await ui.submit().trigger("click");
    expect(ipc).toHaveBeenLastCalledWith("apply_commit_composition", expect.objectContaining({ buildCommand: "cargo check --locked" }));
  });

  it("handles regrouping and restores the original groups on Undo", async () => {
    const ui = composer();
    await flushPromises();
    await ui.wrapper.get('.composer-verify input[type="checkbox"]').setValue(true);
    await ui.wrapper.get('.composer-build-command input').setValue("cargo check --locked");
    ipc.mockResolvedValueOnce({ groups: [{ subject: "Fix(notes): Keep the reviewed changes", description: "Reviewed", units: [0, 1] }], review: plan().review });
    await ui.button("Find buildable groups").trigger("click");
    await flushPromises();
    expect(ui.wrapper.findAll(".composer-row")).toHaveLength(1);
    expect(ui.wrapper.text()).toContain("2 to 1 commits");
    await ui.button("Undo regroup").trigger("click");
    expect(ui.wrapper.findAll(".composer-row")).toHaveLength(2);
    expect(ui.row(0).text()).toContain("Explain the workflow");
  });

  it("loads the selected diff and clears it when changing commits", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const ui = composer();
    await flushPromises();
    ipc.mockResolvedValueOnce({ binary: false, limited: true, lines: [{ line_type: "addition", new_line_no: 1, content: "review step" }] });
    await ui.wrapper.get('.composer-file[title="docs/guide.md"]').trigger("click");
    expect(ui.wrapper.text()).toContain("Loading diff");
    await vi.advanceTimersByTimeAsync(121);
    expect(ipc).toHaveBeenLastCalledWith("preview_commit_composition_change", expect.objectContaining({ snapshot: "reviewed", change: 1 }));
    expect(ui.wrapper.get('[aria-label="Diff lines"]').text()).toContain("review step");
    expect(ui.wrapper.text()).toContain("Diff preview shortened");
    await ui.row(1).trigger("click");
    expect(ui.wrapper.find('[aria-label="File diff"]').exists()).toBe(false);
  });
});
