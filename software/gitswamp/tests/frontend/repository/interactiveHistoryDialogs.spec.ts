import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import InteractiveRebaseDialog from "@/features/repository/InteractiveRebaseDialog.vue";
import InteractiveAmendDialog from "@/features/repository/InteractiveAmendDialog.vue";
import type { AmendAction } from "@/features/repository/historyEdits";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);
const repoPath = "/repos/project";
const base = "a".repeat(40);
const first = { sha: "b".repeat(40), message: "First\n\nFirst body" };
const second = { sha: "c".repeat(40), message: "Second" };
const third = { sha: "d".repeat(40), message: "Third" };
const branch = "topic";

function rebasePlan() {
  return { head: third.sha, branch, onto: base, upstream: base, fastForward: false, commits: [first, second, third] };
}

function amendPlan() {
  return { branch, head: third.sha, target: second, parent: first, replay: 1, published: false, dirty: false };
}

function amend(action: AmendAction, plan = amendPlan()) {
  ipc.mockResolvedValueOnce(plan);
  return mount(InteractiveAmendDialog, { props: { repoPath, sha: second.sha, action, busy: false, executionError: "" } });
}

function rebase(plan = rebasePlan()) {
  ipc.mockResolvedValueOnce(plan);
  const dialog = mount(InteractiveRebaseDialog, { props: { repoPath, base, busy: false, executionError: "" } });
  return {
    dialog,
    start: () => dialog.get(".rebase-start"),
    change: (name: string, action: string) => dialog.get(`select[aria-label="Action for ${name}"]`).setValue(action),
  };
}

enableAutoUnmount(afterEach);
beforeEach(() => ipc.mockReset());

describe("Interactive rebase dialog", () => {
  it("loads the reviewed range and disables a no-op plan", async () => {
    const { dialog, start } = rebase();
    expect(dialog.get('[role="status"]').text()).toContain("Loading commits");
    await flushPromises();
    expect(ipc).toHaveBeenCalledExactlyOnceWith("get_interactive_rebase_plan", { path: repoPath, base });
    expect(dialog.findAll("li")).toHaveLength(3);
    expect(start().attributes("disabled")).toBeDefined();
    await start().trigger("click");
    expect(dialog.emitted("start")).toBeUndefined();
  });

  it("submits keyboard reordering with the reviewed branch and HEAD", async () => {
    const { dialog, start } = rebase();
    await flushPromises();
    await dialog.get('[aria-label="Reorder First"]').trigger("keydown.up");
    await dialog.get('[aria-label="Reorder Second"]').trigger("keydown.up");
    await start().trigger("click");
    expect(dialog.emitted("start")?.[0][0]).toMatchObject({
      branch, head: third.sha, steps: [second, first, third].map(({ sha }) => ({ sha, action: "pick" })),
    });
  });

  it("rejects blank reword messages and preserves the new multiline text", async () => {
    const { dialog, start, change } = rebase();
    await flushPromises();
    await change("Second", "reword");
    await dialog.get("textarea").setValue(" \n  ");
    expect(dialog.get('[role="alert"]').text()).toContain("each Reword");
    await dialog.get("textarea").setValue("Updated subject\n\nUpdated body");
    await start().trigger("click");
    expect(dialog.emitted("start")?.[0][0]).toMatchObject({ steps: [
      { action: "pick" }, { action: "reword", sha: second.sha, message: "Updated subject\n\nUpdated body" }, { action: "pick" },
    ] });
  });

  it("blocks squash or fixup without an earlier retained commit", async () => {
    const { dialog, start, change } = rebase();
    await flushPromises();
    await change("First", "drop");
    await change("Second", "fixup");
    expect(dialog.get('[role="alert"]').text()).toContain("preceding commit");
    expect(start().attributes("disabled")).toBeDefined();
  });

  it("shows a combined draft without including a fixup message", async () => {
    const { dialog, start, change } = rebase();
    await flushPromises();
    await change("Second", "squash");
    await change("Third", "fixup");
    expect(dialog.findAll('li[data-grouped="true"]')).toHaveLength(3);
    expect(dialog.get<HTMLTextAreaElement>("textarea").element.value).toBe(`${first.message}\n\n${second.message}`);
    await dialog.get("textarea").setValue(" ");
    expect(dialog.get('[role="alert"]').text()).toContain("each Squash group");
    await dialog.get("textarea").setValue("Combined changes");
    await start().trigger("click");
    expect(dialog.emitted("start")?.[0][0]).toMatchObject({ steps: [
      { sha: first.sha, combinedMessage: "Combined changes" }, { action: "squash" }, { action: "fixup" },
    ] });
  });

  it("restores selected actions after clearing all commits", async () => {
    const { dialog, change } = rebase();
    await flushPromises();
    await change("Second", "edit");
    const click = async (label: string) => dialog.findAll("button").find(button => button.text() === label)!.trigger("click");
    await click("Clear");
    expect(dialog.findAll('li[data-dropped="true"]')).toHaveLength(3);
    await click("Select all");
    expect(dialog.get<HTMLSelectElement>('select[aria-label="Action for Second"]').element.value).toBe("edit");
  });

  it("offers fast-forward with an empty replay list when the target is ahead", async () => {
    const { dialog, start } = rebase({ ...rebasePlan(), fastForward: true, onto: third.sha, commits: [] });
    await flushPromises();
    expect(start().text()).toBe("Fast-forward");
    expect(dialog.text()).toContain("No local commits to replay");
    await start().trigger("click");
    expect(dialog.emitted("start")).toEqual([[{ head: third.sha, branch, steps: [] }]]);
  });

  it("shows load failures and lets the user close without submitting", async () => {
    ipc.mockRejectedValueOnce(new Error("Branch no longer exists"));
    const dialog = mount(InteractiveRebaseDialog, { props: { repoPath, base, busy: false, executionError: "" } });
    await flushPromises();
    expect(dialog.get('[role="alert"]').text()).toContain("Branch no longer exists");
    await dialog.get("dialog").trigger("cancel");
    expect(dialog.emitted("close")).toHaveLength(1);
    expect(dialog.emitted("start")).toBeUndefined();
  });
});

describe("Interactive amend dialog", () => {
  it("blocks unmodified reword text and emits the reviewed replacement", async () => {
    const dialog = amend("reword");
    await flushPromises();
    expect(dialog.get('button[type="submit"]').attributes("disabled")).toBeDefined();
    await dialog.get("textarea").setValue("Updated subject\n\nMore detail");
    await dialog.get("form").trigger("submit");
    expect(dialog.emitted("start")).toEqual([[{ head: third.sha, branch, acknowledgePublished: false, message: "Updated subject\n\nMore detail" }]]);
  });

  it("requires explicit acknowledgement for a remote-published commit", async () => {
    const dialog = amend("drop", { ...amendPlan(), published: true });
    await flushPromises();
    await dialog.get("form").trigger("submit");
    expect(dialog.emitted("start")).toBeUndefined();
    await dialog.get('input[type="checkbox"]').setValue(true);
    await dialog.get("form").trigger("submit");
    expect(dialog.emitted("start")).toEqual([[{ head: third.sha, branch, acknowledgePublished: true }]]);
  });

  it("prefills both messages for squash and refuses a blank combined message", async () => {
    const dialog = amend("squash");
    await flushPromises();
    expect(dialog.get<HTMLTextAreaElement>("textarea").element.value).toBe(`${first.message}\n\n${second.message}`);
    await dialog.get("textarea").setValue(" ");
    await dialog.get("form").trigger("submit");
    expect(dialog.emitted("start")).toBeUndefined();
  });

  it("offers to re-review a dirty checkout and enables edit after a clean result", async () => {
    const dialog = amend("edit", { ...amendPlan(), dirty: true });
    await flushPromises();
    expect(dialog.get('[role="status"]').text()).toContain("Commit or stash");
    ipc.mockResolvedValueOnce(amendPlan());
    await dialog.findAll("button").find(button => button.text().includes("Review again"))!.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledTimes(2);
    await dialog.get("form").trigger("submit");
    expect(dialog.emitted("start")).toHaveLength(1);
  });

  it("discards a late amend plan for a previous commit and action", async () => {
    let resolve!: (value: ReturnType<typeof amendPlan>) => void;
    ipc.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const dialog = mount(InteractiveAmendDialog, { props: { repoPath, sha: second.sha, action: "reword", busy: false, executionError: "" } });
    ipc.mockResolvedValueOnce({ ...amendPlan(), target: third, replay: 0 });
    await dialog.setProps({ sha: third.sha, action: "edit" });
    await flushPromises();
    resolve(amendPlan());
    await flushPromises();
    expect(dialog.text()).toContain("Third");
    expect(dialog.text()).not.toContain("Second");
    expect(dialog.find("textarea").exists()).toBe(false);
  });

  it("locks confirmation and cancel while the operation is running", async () => {
    const dialog = amend("edit");
    await flushPromises();
    await dialog.setProps({ busy: true, executionError: "Could not rewrite" });
    expect(dialog.get('[role="alert"]').text()).toContain("Could not rewrite");
    await dialog.get("dialog").trigger("cancel");
    await dialog.get("form").trigger("submit");
    expect(dialog.emitted("close")).toBeUndefined();
    expect(dialog.emitted("start")).toBeUndefined();
  });
});
