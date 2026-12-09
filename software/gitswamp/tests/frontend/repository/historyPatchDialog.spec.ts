import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import HistoryPatchDialog from "@/features/repository/HistoryPatchDialog.vue";

enableAutoUnmount(afterEach);

describe("History patch dialog", () => {
  it.each(["/tmp/change.patch", "C:\\workspace\\change.patch"])("shows the base filename and target branch for %s", file => {
    const modal = mount(HistoryPatchDialog, { props: { kind: "import", file, branch: "topic", busy: false, error: "" } });
    expect(modal.get("code").text()).toBe("change.patch");
    expect(modal.get("code").attributes("title")).toBe(file);
    expect(modal.text()).toContain("topic");
  });

  it("allows choosing whether the patch is staged on import", async () => {
    const modal = mount(HistoryPatchDialog, { props: { kind: "import", branch: "main", initialStaged: true, busy: false, error: "" } });
    expect(modal.get<HTMLInputElement>("input").element.checked).toBe(true);
    await modal.get("input").setValue(false);
    await modal.get("form").trigger("submit");
    expect(modal.emitted("import")).toEqual([[false]]);
    expect(modal.emitted("export")).toBeUndefined();
  });

  it.each(["all-tracked", "staged", "unstaged"])("exports the selected scope: %s", async scope => {
    const modal = mount(HistoryPatchDialog, { props: { kind: "export", branch: "main", busy: false, error: "" } });
    await modal.get("select").setValue(scope);
    await modal.get("form").trigger("submit");
    expect(modal.emitted("export")).toEqual([[scope]]);
    expect(modal.emitted("import")).toBeUndefined();
  });

  it("does not submit or cancel twice while an operation is already in flight", async () => {
    const modal = mount(HistoryPatchDialog, { props: { kind: "import", branch: "main", busy: true, error: "" } });
    expect(modal.get("input").attributes("disabled")).toBeDefined();
    expect(modal.get('button[type="submit"]').attributes("disabled")).toBeDefined();
    await modal.get("form").trigger("submit");
    await modal.get("dialog").trigger("cancel");
    expect(modal.emitted("import")).toBeUndefined();
    expect(modal.emitted("close")).toBeUndefined();
  });

  it("exposes a failed operation and permits closing or retrying", async () => {
    const modal = mount(HistoryPatchDialog, { props: { kind: "export", branch: "main", busy: false, error: "No tracked changes" } });
    expect(modal.get('[role="alert"]').text()).toBe("No tracked changes");
    await modal.get("form").trigger("submit");
    expect(modal.emitted("export")).toEqual([["all-tracked"]]);
    await modal.get("dialog").trigger("cancel");
    expect(modal.emitted("close")).toHaveLength(1);
  });
});
