import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import BranchWorkflowDialog from "@/features/repository/workflow/BranchWorkflowDialog.vue";
import {
  workflowDefaults,
  type Handoff,
  type WorkflowConfig,
  type WorkflowInspection,
  type WorkflowOutcome,
  type WorkflowPlan,
} from "@/features/repository/workflow/branchWorkflow";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);
enableAutoUnmount(afterEach);

const inspection: WorkflowInspection = {
  key: "repo-key",
  current: "feature/login",
  local: ["main", "feature/login", "bugfix/typo"],
  remote: ["main"],
  primary: "main",
  development: "develop",
  suggestion: "github",
  minimal: false,
  unborn: false,
  blocked: null,
};

const handoff: Handoff = {
  source: "feature/login",
  target: "main",
  published: true,
  remote: "origin",
  targetFetched: true,
  sourceSync: "in-sync",
  checkpoint: {
    changedPaths: 3,
    testPaths: 1,
    reviewAreas: ["auth"],
    commits: [{ sha: "abc1234", subject: "Add login" }],
  },
};

const handoffPlan: WorkflowPlan = {
  token: "handoff-token",
  steps: ["Merge feature/login into main"],
  comparisons: [{ target: "main", ahead: 2, behind: 0, conflicts: false }],
  handoff,
};

const plainPlan: WorkflowPlan = {
  token: "plain-token",
  steps: ["Create branch feature/login"],
  comparisons: [],
  handoff: null,
};

const applied: WorkflowOutcome = {
  status: "applied",
  completed: ["Created feature/login"],
  remaining: [],
  error: null,
};

function githubConfig(): WorkflowConfig {
  return workflowDefaults("github", "main", "develop");
}

function savePreference(config: WorkflowConfig = githubConfig(), key = "repo-key") {
  localStorage.setItem(`gitswamp.branch-workflow.v1.repo:${key}`, JSON.stringify(config));
}

function mountDialog(overrides: Partial<InstanceType<typeof BranchWorkflowDialog>["$props"]> = {}) {
  return mount(BranchWorkflowDialog, {
    props: { repoPath: "/repo", canOpenPullRequest: true, remoteName: "origin", ...overrides },
  });
}

function button(wrapper: ReturnType<typeof mountDialog>, text: string) {
  return wrapper.findAll("button").find(node => node.text().includes(text));
}

function chooseStrategy(wrapper: ReturnType<typeof mountDialog>, name: string) {
  return wrapper.findAll(".choice").find(node => node.text().includes(name))!;
}

function backend(overrides: Partial<Record<string, unknown>> = {}) {
  ipc.mockImplementation(async (command) => {
    if (command in overrides) {
      const value = overrides[command];
      return typeof value === "function" ? (value as () => unknown)() : value;
    }
    switch (command) {
      case "inspect_branch_workflow": return clone(inspection);
      case "preview_branch_workflow": return clone(handoffPlan);
      case "execute_branch_workflow": return clone(applied);
      case "verify_branch_handoff": return undefined;
      case "validate_branch_workflow": return undefined;
      default: throw new Error(`Unexpected IPC command ${command}`);
    }
  });
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { value: vi.fn(), configurable: true });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { value: vi.fn(), configurable: true });
});

beforeEach(() => {
  localStorage.clear();
  ipc.mockReset();
  backend();
});

afterEach(() => vi.useRealTimers());

describe("Branch workflow dialog", () => {
  it("inspects the repository and asks for a strategy when none is saved", async () => {
    const wrapper = mountDialog();
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("inspect_branch_workflow", { path: "/repo" });
    expect(wrapper.get("#workflow-title").text()).toBe("Manage branching strategy");
    expect(wrapper.findAll(".choice")).toHaveLength(5);
    expect(chooseStrategy(wrapper, "GitHub Flow").text()).toContain("Suggested");
    expect(wrapper.text()).toContain("feature/login");
  });

  it("saves a strategy and renders the actions for the current branch", async () => {
    const wrapper = mountDialog();
    await flushPromises();
    await chooseStrategy(wrapper, "GitHub Flow").trigger("click");
    await wrapper.get("form").trigger("submit");
    await flushPromises();

    expect(ipc).toHaveBeenCalledWith("validate_branch_workflow", { config: expect.objectContaining({ strategy: "github", primary: "main" }) });
    expect(wrapper.get("#workflow-title").text()).toBe("GitHub Flow");
    expect(wrapper.text()).toContain("Review pull request handoff");
    expect(wrapper.text()).toContain("Start feature");
    expect(wrapper.text()).toContain("Start fix");
    expect(wrapper.text()).toContain("Delete merged branch");
    expect(wrapper.emitted("saved")!.length).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(localStorage.getItem("gitswamp.branch-workflow.v1.repo:repo-key")!)).toMatchObject({ strategy: "github" });
  });

  it("closes the dialog when cancelling setup without a saved strategy", async () => {
    const wrapper = mountDialog();
    await flushPromises();
    await button(wrapper, "Cancel")!.trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("opens strategy management with the saved values and returns without saving", async () => {
    savePreference();
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await button(wrapper, "Manage strategy")!.trigger("click");
    expect(wrapper.get("#workflow-title").text()).toBe("Manage branching strategy");
    expect(wrapper.findAll(".choice").length).toBe(5);
    expect(wrapper.text()).toContain("Current");
    await chooseStrategy(wrapper, "GitHub Flow").trigger("click");
    expect((wrapper.get(".setup-form input").element as HTMLInputElement).value).toBe("main");
    await button(wrapper, "Cancel")!.trigger("click");
    expect(wrapper.get("#workflow-title").text()).toBe("GitHub Flow");
    expect(ipc).not.toHaveBeenCalledWith("validate_branch_workflow", expect.anything());
  });

  it("offers to prepare a locally missing primary branch", async () => {
    savePreference(workflowDefaults("github", "trunk", "develop"));
    const wrapper = mountDialog({
      initial: { ...inspection, primary: "trunk", remote: ["trunk"], local: ["feature/login"] },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("Create local primary branch");
    expect(wrapper.text()).not.toContain("Start feature");
    await button(wrapper, "Create local primary branch")!.trigger("click");
    expect(wrapper.text()).toContain("Create local primary branch");
    expect(wrapper.find(".workflow-form select").exists()).toBe(false);
    expect(wrapper.find(".workflow-form input").exists()).toBe(false);
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("preview_branch_workflow", expect.objectContaining({
      path: "/repo",
      request: expect.objectContaining({ action: "prepare-primary" }),
    }));
  });

  it("previews a handoff, exposes the comparison, and emits the pull request draft", async () => {
    savePreference();
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await button(wrapper, "Review pull request handoff")!.trigger("click");
    expect(wrapper.get(".workflow-form select").findAll("option").map(option => option.text())).toEqual(["feature/login"]);
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();

    expect(wrapper.text()).toContain("2 ahead · 0 behind");
    expect(wrapper.text()).toContain("No conflicts detected in the local preview.");
    expect(wrapper.text()).toContain("3 changed paths · 1 test paths touched. Tests were not run.");
    const open = button(wrapper, "Open pull request form")!;
    expect(open.attributes("disabled")).toBeUndefined();
    await open.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("verify_branch_handoff", expect.objectContaining({
      path: "/repo", token: "handoff-token",
    }));
    expect(wrapper.emitted("pullRequest")![0][0]).toMatchObject({
      source: "feature/login", target: "main", published: true,
    });
  });

  it("blocks the handoff when the provider cannot open a pull request", async () => {
    savePreference();
    const wrapper = mountDialog({ initial: inspection, canOpenPullRequest: false });
    await flushPromises();
    await button(wrapper, "Review pull request handoff")!.trigger("click");
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Use the remote provider to open a pull request.");
    expect(button(wrapper, "Open pull request form")!.attributes("disabled")).toBeDefined();
  });

  it("warns when the handoff source has not been published", async () => {
    savePreference();
    const unpublished = clone(handoffPlan);
    unpublished.handoff!.published = false;
    backend({ preview_branch_workflow: unpublished });
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await button(wrapper, "Review pull request handoff")!.trigger("click");
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Push the source branch and fetch the target before opening a pull request.");
  });

  it("previews and executes an action, then reports the applied outcome", async () => {
    savePreference();
    backend({ preview_branch_workflow: plainPlan });
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await button(wrapper, "Start feature")!.trigger("click");
    const name = wrapper.get(".workflow-form input");
    expect(name.attributes("required")).toBeDefined();
    await name.setValue(" login ");
    expect(wrapper.get(".workflow-form code").text()).toBe("feature/login");
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();

    expect(ipc).toHaveBeenCalledWith("preview_branch_workflow", expect.objectContaining({
      request: expect.objectContaining({ action: "feature", name: "login" }),
    }));
    expect(wrapper.text()).toContain("Create branch feature/login");
    await button(wrapper, "Confirm")!.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("execute_branch_workflow", expect.objectContaining({ path: "/repo", token: "plain-token" }));
    expect(wrapper.text()).toContain("Workflow complete");
    expect(wrapper.text()).toContain("Created feature/login");
    expect(wrapper.emitted("outcome")![0][0]).toMatchObject({ status: "applied" });
    await button(wrapper, "Done")!.trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("keeps the outcome on a conflict and reloads the repository when stopped", async () => {
    savePreference();
    backend({
      preview_branch_workflow: plainPlan,
      execute_branch_workflow: { status: "stopped", completed: ["Checked out"], remaining: ["Merge feature"], error: "Merge conflict" },
    });
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await button(wrapper, "Start feature")!.trigger("click");
    await wrapper.get(".workflow-form input").setValue("login");
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();
    await button(wrapper, "Confirm")!.trigger("click");
    await flushPromises();

    expect(wrapper.text()).toContain("Workflow stopped");
    expect(wrapper.text()).toContain("Not completed");
    expect(wrapper.get('[role="alert"]').text()).toContain("Merge conflict");
    expect(ipc).toHaveBeenCalledWith("inspect_branch_workflow", { path: "/repo" });
    await button(wrapper, "Back to actions")!.trigger("click");
    expect(wrapper.text()).toContain("Start feature");
    expect(wrapper.text()).not.toContain("Workflow stopped");
  });

  it("shows preview and verification failures while keeping the flow recoverable", async () => {
    savePreference();
    backend({ preview_branch_workflow: () => Promise.reject(new Error("Preview failed")) });
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await button(wrapper, "Review pull request handoff")!.trigger("click");
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain("Preview failed");
    expect(wrapper.find(".workflow-form").exists()).toBe(true);

    backend({ verify_branch_handoff: () => Promise.reject(new Error("Remote moved")) });
    const second = mountDialog({ initial: inspection });
    await flushPromises();
    await button(second, "Review pull request handoff")!.trigger("click");
    await second.get(".workflow-form").trigger("submit");
    await flushPromises();
    await button(second, "Open pull request form")!.trigger("click");
    await flushPromises();
    expect(second.get('[role="alert"]').text()).toContain("Remote moved");
    expect(second.emitted("pullRequest")).toBeUndefined();
  });

  it("returns to the request form when execution fails", async () => {
    savePreference();
    backend({
      preview_branch_workflow: plainPlan,
      execute_branch_workflow: () => Promise.reject(new Error("Execution refused")),
    });
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await button(wrapper, "Start feature")!.trigger("click");
    await wrapper.get(".workflow-form input").setValue("login");
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();
    await button(wrapper, "Confirm")!.trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain("Execution refused");
    expect(wrapper.find(".workflow-form").exists()).toBe(true);
    expect(wrapper.emitted("outcome")).toBeUndefined();
  });

  it("reports a plan with nothing to integrate and disables confirmation", async () => {
    savePreference();
    backend({ preview_branch_workflow: { token: "none", steps: [], comparisons: [], handoff: null } });
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await button(wrapper, "Start feature")!.trigger("click");
    await wrapper.get(".workflow-form input").setValue("login");
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Nothing to change. The branch is already integrated.");
    expect(button(wrapper, "Confirm")!.attributes("disabled")).toBeDefined();
  });

  it("describes conflict and unavailable merge previews for each comparison", async () => {
    savePreference();
    backend({
      preview_branch_workflow: {
        token: "t",
        steps: ["Merge"],
        comparisons: [
          { target: "main", ahead: 1, behind: 1, conflicts: true },
          { target: "develop", ahead: 2, behind: 0, conflicts: null },
        ],
        handoff: null,
      },
    });
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await button(wrapper, "Start feature")!.trigger("click");
    await wrapper.get(".workflow-form input").setValue("login");
    await wrapper.get(".workflow-form").trigger("submit");
    await flushPromises();
    expect(wrapper.text()).toContain("Conflicts detected in the merge preview.");
    expect(wrapper.text()).toContain("Conflicts could not be checked.");
    expect(wrapper.text()).toContain("1 ahead · 1 behind");
  });

  it("shows action hints on pointer and focus and clears them on scroll", async () => {
    savePreference();
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    const action = button(wrapper, "Start feature")!;
    const nativeMatches = action.element.matches.bind(action.element);
    let focusVisible = false;
    vi.spyOn(action.element, "matches").mockImplementation((selector: string) =>
      selector === ":focus-visible" ? focusVisible : nativeMatches(selector),
    );
    await action.trigger("pointerenter", { pointerType: "mouse" });
    expect(wrapper.get('[role="tooltip"]').text()).toContain("Create and switch to a feature branch based on 'main'.");
    await action.trigger("pointerleave");
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);

    focusVisible = true;
    await action.trigger("focus");
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
    await wrapper.get("dialog").trigger("scroll");
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
  });

  it("closes through the header and through the dialog cancel event", async () => {
    savePreference();
    const wrapper = mountDialog({ initial: inspection });
    await flushPromises();
    await wrapper.get('[title="Close branching workflow"]').trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
    await wrapper.get("dialog").trigger("cancel");
    expect(wrapper.emitted("close")).toHaveLength(2);
  });

  it("surfaces inspection failures", async () => {
    backend({ inspect_branch_workflow: () => Promise.reject(new Error("Not a repository")) });
    const wrapper = mountDialog();
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain("Not a repository");
  });

  it("explains when a primary branch still has to be chosen", async () => {
    savePreference(workflowDefaults("github", "trunk", "develop"));
    const wrapper = mountDialog({ initial: { ...inspection, primary: "trunk", local: [], remote: [] } });
    await flushPromises();
    expect(wrapper.text()).toContain("Choose an existing primary branch in the strategy settings.");
    expect(wrapper.findAll(".workflow-actions button")).toHaveLength(0);
  });

  it("explains a blocked repository", async () => {
    savePreference();
    const wrapper = mountDialog({ initial: { ...inspection, blocked: "Repository is busy" } });
    await flushPromises();
    expect(wrapper.text()).toContain("Repository is busy");
    expect(wrapper.findAll(".workflow-actions button")).toHaveLength(0);
  });
});
