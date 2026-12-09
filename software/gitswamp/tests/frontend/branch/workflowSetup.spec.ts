import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import WorkflowSetup from "@/features/repository/workflow/WorkflowSetup.vue";
import type { WorkflowConfig } from "@/features/repository/workflow/branchWorkflow";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);
enableAutoUnmount(afterEach);

function mountSetup(overrides: Partial<InstanceType<typeof WorkflowSetup>["$props"]> = {}) {
  return mount(WorkflowSetup, {
    props: { primary: "main", development: "develop", branches: ["main", "develop"], label: "Save strategy", ...overrides },
  });
}

function strategy(wrapper: ReturnType<typeof mountSetup>, name: string) {
  return wrapper.findAll(".choice").find(button => button.text().includes(name))!;
}

function inputByLabel(wrapper: ReturnType<typeof mountSetup>, label: string) {
  return wrapper.findAll("label").find(node => node.text().startsWith(label))!.get("input");
}

beforeEach(() => ipc.mockReset().mockResolvedValue(undefined));
afterEach(() => vi.useRealTimers());

describe("WorkflowSetup", () => {
  it("lists every strategy and marks current and suggested choices", async () => {
    const wrapper = mountSetup({ initial: { ...defaults(), strategy: "gitflow" }, suggestion: "trunk" });
    expect(wrapper.findAll(".choice")).toHaveLength(5);
    expect(wrapper.text()).toContain("GitSwamp Handoff");
    expect(wrapper.text()).toContain("Manual Git");
    expect(strategy(wrapper, "Gitflow").text()).toContain("Current");
    expect(strategy(wrapper, "Trunk-Based").text()).toContain("Suggested");
    expect(wrapper.findAll(".hint")).toHaveLength(2);
  });

  it("emits cancel from the strategy grid", async () => {
    const wrapper = mountSetup();
    const cancel = wrapper.findAll("button").find(button => button.text() === "Cancel")!;
    await cancel.trigger("click");
    expect(wrapper.emitted("cancel")).toHaveLength(1);
  });

  it("returns from a strategy form to the choices and cancels from there", async () => {
    const wrapper = mountSetup();
    await strategy(wrapper, "GitHub Flow").trigger("click");
    expect(wrapper.find("form.setup-form").exists()).toBe(true);
    await wrapper.get('button[aria-label="Back to strategies"]').trigger("click");
    expect(wrapper.find("form.setup-form").exists()).toBe(false);
    await wrapper.findAll("button").find(button => button.text() === "Cancel")!.trigger("click");
    expect(wrapper.emitted("cancel")).toHaveLength(1);
  });

  it("builds a GitHub Flow form and saves trimmed values", async () => {
    const wrapper = mountSetup();
    await strategy(wrapper, "GitHub Flow").trigger("click");
    const inputs = wrapper.findAll(".fields input");
    expect(inputs.map(input => (input.element as HTMLInputElement).value)).toEqual(["main", "feature/", "fix/"]);

    await inputByLabel(wrapper, "Primary branch").setValue("  trunk  ");
    await inputByLabel(wrapper, "Feature prefix").setValue("  feat/ ");
    await inputByLabel(wrapper, "Fix prefix").setValue(" patch/ ");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(ipc).toHaveBeenCalledWith("validate_branch_workflow", { config: expect.objectContaining({
      strategy: "github", primary: "trunk", feature: "feat/", fix: "patch/",
    }) });
    const saved = wrapper.emitted("save")![0][0] as WorkflowConfig;
    expect(saved).toMatchObject({ strategy: "github", primary: "trunk", feature: "feat/", fix: "patch/" });
    expect(saved.development).toBe("develop");
  });

  it("shows trunk toggles and adds release prefixes only when enabled", async () => {
    const wrapper = mountSetup();
    await strategy(wrapper, "Trunk-Based").trigger("click");
    const checks = wrapper.findAll('input[type="checkbox"]');
    expect(checks).toHaveLength(2);
    expect(wrapper.text()).toContain("Short-lived feature and bugfix branches");
    expect(wrapper.text()).toContain("Release branches");
    expect(wrapper.find("label").text()).not.toContain("Release prefix");

    await checks[1].setValue(true);
    const labels = wrapper.findAll("label").map(label => label.text());
    expect(labels.some(text => text.startsWith("Release prefix"))).toBe(true);
    expect(labels.some(text => text.startsWith("Tag prefix"))).toBe(true);

    await checks[0].setValue(false);
    const remaining = wrapper.findAll("label").map(label => label.text());
    expect(remaining.some(text => text.startsWith("Feature prefix"))).toBe(false);
    expect(remaining.some(text => text.startsWith("Fix prefix"))).toBe(false);
  });

  it("shows development and all named prefixes for Gitflow", async () => {
    const wrapper = mountSetup();
    await strategy(wrapper, "Gitflow").trigger("click");
    const labels = wrapper.findAll("label").map(label => label.text());
    for (const text of ["Primary branch", "Development branch", "Feature prefix", "Release prefix", "Hotfix prefix", "Support prefix", "Tag prefix"]) {
      expect(labels.some(label => label.startsWith(text))).toBe(true);
    }
    expect(wrapper.find("datalist").findAll("option")).toHaveLength(2);
  });

  it("uses a bare form for manual Git without branch fields", async () => {
    const wrapper = mountSetup();
    await strategy(wrapper, "Manual Git").trigger("click");
    expect(wrapper.find(".fields").exists()).toBe(false);
    expect(wrapper.findAll('input[type="checkbox"]')).toHaveLength(0);
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.emitted("save")![0][0]).toMatchObject({ strategy: "manual" });
  });

  it("surfaces validation errors and keeps the form editable", async () => {
    ipc.mockRejectedValueOnce(new Error("Primary branch is missing"));
    const wrapper = mountSetup();
    await strategy(wrapper, "GitHub Flow").trigger("click");
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain("Primary branch is missing");
    expect(wrapper.emitted("save")).toBeUndefined();
    expect(wrapper.find("form.setup-form").exists()).toBe(true);
    expect(wrapper.get('button[type="submit"]').attributes("disabled")).toBeUndefined();
  });

  it("disables form actions while validation is in flight", async () => {
    let resolve!: (value: unknown) => void;
    ipc.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const wrapper = mountSetup();
    await strategy(wrapper, "GitHub Flow").trigger("click");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.get('button[type="submit"]').attributes("disabled")).toBeDefined();
    expect(wrapper.findAll("button").find(button => button.text() === "Cancel")!.attributes("disabled")).toBeDefined();
    resolve(undefined);
    await flushPromises();
    expect(wrapper.emitted("save")).toHaveLength(1);
  });

  it("closes a form through cancel without validating", async () => {
    const wrapper = mountSetup();
    await strategy(wrapper, "GitHub Flow").trigger("click");
    await wrapper.findAll("button").find(button => button.text() === "Cancel")!.trigger("click");
    expect(wrapper.emitted("cancel")).toHaveLength(1);
    expect(ipc).not.toHaveBeenCalled();
  });
});

function defaults(): WorkflowConfig {
  return {
    strategy: "gitflow", primary: "main", development: "develop", feature: "feature/", fix: "fix/",
    release: "release/", hotfix: "hotfix/", support: "support/", tag: "v", shortBranches: true, releaseBranches: false,
  };
}
