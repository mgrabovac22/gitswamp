import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FastScriptsPanel from "@/features/repository/fast-scripts/FastScriptsPanel.vue";
import {
  FAST_SCRIPTS_EVENT,
  FAST_SCRIPTS_STORAGE_KEY,
  FAST_SCRIPT_RUNS_STORAGE_KEY,
  FAST_SCRIPT_SEQUENCES_STORAGE_KEY,
  type FastScript,
  type FastScriptSequence,
} from "@/shared/config/fastScriptsPreferences";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));

vi.mock("@/shared/notifications/useToast", () => ({ useToast: () => toast }));

enableAutoUnmount(afterEach);

const defaultRepo = "/work/repo";

function makeScript(overrides: Partial<FastScript> = {}): FastScript {
  return {
    id: "fs_script",
    name: "Build",
    type: "shell",
    scope: "repo",
    repoPath: defaultRepo,
    body: "npm run build",
    createdAt: 1,
    updatedAt: 10,
    ...overrides,
  };
}

function makeSequence(overrides: Partial<FastScriptSequence> = {}): FastScriptSequence {
  return {
    id: "fs_sequence",
    name: "Release",
    scope: "repo",
    repoPath: defaultRepo,
    scriptIds: [],
    createdAt: 1,
    updatedAt: 10,
    ...overrides,
  };
}

function seedScripts(scripts: FastScript[]): void {
  localStorage.setItem(FAST_SCRIPTS_STORAGE_KEY, JSON.stringify(scripts));
}

function seedSequences(sequences: FastScriptSequence[]): void {
  localStorage.setItem(FAST_SCRIPT_SEQUENCES_STORAGE_KEY, JSON.stringify(sequences));
}

function seedStats(stats: Record<string, { count: number; lastRunAt: number }>): void {
  localStorage.setItem(FAST_SCRIPT_RUNS_STORAGE_KEY, JSON.stringify(stats));
}

function storedScripts(): FastScript[] {
  return JSON.parse(localStorage.getItem(FAST_SCRIPTS_STORAGE_KEY) ?? "[]") as FastScript[];
}

function storedSequences(): FastScriptSequence[] {
  return JSON.parse(localStorage.getItem(FAST_SCRIPT_SEQUENCES_STORAGE_KEY) ?? "[]") as FastScriptSequence[];
}

function storedStats(): Record<string, { count: number; lastRunAt: number }> {
  return JSON.parse(localStorage.getItem(FAST_SCRIPT_RUNS_STORAGE_KEY) ?? "{}") as Record<
    string,
    { count: number; lastRunAt: number }
  >;
}

async function mountPanel(repoPath = defaultRepo): Promise<VueWrapper> {
  const wrapper = mount(FastScriptsPanel, { props: { repoPath } });
  // Scripts load in onMounted; wait for the render that shows them.
  await flushPromises();
  return wrapper;
}

function button(wrapper: VueWrapper, label: string) {
  const found = wrapper.findAll("button").find((item) => item.text().trim() === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function buttonContaining(wrapper: VueWrapper, label: string) {
  const found = wrapper.findAll("button").find((item) => item.text().includes(label));
  if (!found) throw new Error(`Missing button containing: ${label}`);
  return found;
}

function sidebarButton(wrapper: VueWrapper, label: string) {
  const found = wrapper.findAll("aside button").find((item) => item.text().includes(label));
  if (!found) throw new Error(`Missing sidebar script: ${label}`);
  return found;
}

function sequenceBoxes(wrapper: VueWrapper) {
  const boxes = wrapper.findAll(".max-h-72");
  if (boxes.length < 2) throw new Error("Sequence lists are not rendered");
  return { available: boxes[0], steps: boxes[1] };
}

function recentButtons(wrapper: VueWrapper) {
  return wrapper.findAll("button").filter((item) => item.classes().includes("rounded-lg") && item.classes().includes("group"));
}

function overviewNumber(wrapper: VueWrapper, label: string): string {
  const card = wrapper
    .findAll("div")
    .find((item) => item.classes().includes("rounded-lg") && item.classes().includes("p-3") && item.text().includes(label));
  if (!card) throw new Error(`Missing overview card: ${label}`);
  return card.get("p").text();
}

function dispatchKey(key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  globalThis.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("FastScriptsPanel empty state and script creation", () => {
  it("renders the empty state, creates a global Python script and runs it", async () => {
    const wrapper = await mountPanel();
    expect(wrapper.text()).toContain("No scripts yet. Create your first one.");
    expect(wrapper.text()).toContain("Automate your terminal");

    await button(wrapper, "Create a script").trigger("click");
    expect(wrapper.text()).toContain("New script");

    await wrapper.get('input[placeholder="e.g. Rebuild and run tests"]').setValue("Build all");
    await wrapper.get("select").setValue("python");
    expect(wrapper.get("textarea").attributes("placeholder")).toBe('print("Hello from GitSwamp")');
    await wrapper.get("textarea").setValue("print('hi')");
    await button(wrapper, "All repositories").trigger("click");
    await button(wrapper, "Save").trigger("click");

    expect(toast.success).toHaveBeenCalledWith("Script saved.");
    const [created] = storedScripts();
    expect(created).toMatchObject({
      name: "Build all",
      type: "python",
      scope: "global",
      repoPath: "",
      body: "print('hi')",
    });
    expect(wrapper.text()).toContain("Edit script");
    expect(wrapper.text()).toContain("All repositories");

    await button(wrapper, "Save & Run").trigger("click");
    expect(wrapper.emitted("run")).toHaveLength(1);
    expect(wrapper.emitted("run")?.[0]?.[0]).toEqual({
      type: "python",
      body: "print('hi')",
      name: "Build all",
    });

    await wrapper.get('[title="Close Fast Scripts"]').trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("defaults to global scope and disables repository scope without a repository", async () => {
    const wrapper = await mountPanel("");
    await button(wrapper, "Create a script").trigger("click");

    const repoScope = buttonContaining(wrapper, "This repository");
    expect(repoScope.attributes("disabled")).toBeDefined();
    await wrapper.get("textarea").setValue("echo global");
    await button(wrapper, "Save").trigger("click");

    expect(storedScripts()[0]).toMatchObject({ scope: "global", repoPath: "", body: "echo global" });

    await button(wrapper, "Close").trigger("click");
    await button(wrapper, "New sequence").trigger("click");
    expect(buttonContaining(wrapper, "This repository").attributes("disabled")).toBeDefined();
    await sequenceBoxes(wrapper).available.findAll("button")[0].trigger("click");
    await button(wrapper, "Save").trigger("click");

    expect(storedSequences()[0]).toMatchObject({ scope: "global", repoPath: "", scriptIds: [storedScripts()[0].id] });
  });

  it("validates blank script bodies and empty sequences", async () => {
    seedScripts([makeScript()]);
    const wrapper = await mountPanel();

    await button(wrapper, "New Script").trigger("click");
    await button(wrapper, "Save").trigger("click");
    expect(toast.warning).toHaveBeenCalledWith("Add a script body before saving.");
    expect(storedScripts()).toHaveLength(1);

    await button(wrapper, "Save & Run").trigger("click");
    expect(toast.warning).toHaveBeenCalledWith("Nothing to run yet.");
    expect(wrapper.emitted("run")).toBeUndefined();

    await button(wrapper, "Close").trigger("click");
    await button(wrapper, "New sequence").trigger("click");
    await button(wrapper, "Save").trigger("click");
    expect(toast.warning).toHaveBeenCalledWith("Add at least one script to the sequence.");
    await button(wrapper, "Save & Run").trigger("click");
    expect(toast.warning).toHaveBeenCalledTimes(4);
    expect(toast.warning).toHaveBeenLastCalledWith("Add at least one script to the sequence.");
    expect(wrapper.emitted("runSequence")).toBeUndefined();
    expect(storedSequences()).toHaveLength(0);
  });
});

describe("FastScriptsPanel script editing and deletion", () => {
  it("edits, re-scopes, confirms deletion and creates duplicate bodies with unique ids", async () => {
    const repoScript = makeScript({ id: "fs_repo", name: "Repo build", body: "echo repo" });
    const globalScript = makeScript({ id: "fs_global", name: "Global deploy", scope: "global", repoPath: "", body: "echo deploy" });
    seedScripts([repoScript, globalScript]);

    const wrapper = await mountPanel();
    expect(wrapper.text()).toContain("This repository");
    expect(wrapper.text()).toContain("All repositories");
    expect(overviewNumber(wrapper, "Total scripts")).toBe("2");
    expect(overviewNumber(wrapper, "This repo")).toBe("1");
    expect(overviewNumber(wrapper, "Global")).toBe("1");

    await sidebarButton(wrapper, "Repo build").trigger("click");
    expect(wrapper.text()).toContain("Edit script");
    expect(wrapper.get("textarea").element.value).toBe("echo repo");

    await wrapper.get('input[placeholder="e.g. Rebuild and run tests"]').setValue("Renamed build");
    await wrapper.get("textarea").setValue("echo renamed");
    await button(wrapper, "Save").trigger("click");
    expect(storedScripts().find((script) => script.id === "fs_repo")).toMatchObject({
      name: "Renamed build",
      body: "echo renamed",
      scope: "repo",
      repoPath: defaultRepo,
    });

    await button(wrapper, "All repositories").trigger("click");
    await button(wrapper, "Save").trigger("click");
    expect(storedScripts().find((script) => script.id === "fs_repo")).toMatchObject({ scope: "global", repoPath: "" });

    await button(wrapper, "Delete").trigger("click");
    expect(button(wrapper, "Confirm delete")).toBeTruthy();
    expect(storedScripts()).toHaveLength(2);
    await button(wrapper, "Confirm delete").trigger("click");
    expect(storedScripts().map((script) => script.id)).toEqual(["fs_global"]);
    expect(toast.success).toHaveBeenCalledWith("Script deleted.");
    expect(wrapper.text()).not.toContain("Edit script");

    await button(wrapper, "New Script").trigger("click");
    await wrapper.get("textarea").setValue("echo repo");
    await button(wrapper, "Save").trigger("click");
    await button(wrapper, "Close").trigger("click");
    await button(wrapper, "New Script").trigger("click");
    await wrapper.get("textarea").setValue("echo repo");
    await button(wrapper, "Save").trigger("click");

    const generated = storedScripts().filter((script) => script.body === "echo repo");
    expect(generated).toHaveLength(2);
    expect(generated[0].id).not.toBe(generated[1].id);
  });
});

describe("FastScriptsPanel search and statistics", () => {
  it("filters by name, type and body, showing empty search feedback", async () => {
    seedScripts([
      makeScript({ id: "fs_build", name: "Build", body: "npm run build" }),
      makeScript({ id: "fs_deploy", name: "Deploy", scope: "global", repoPath: "", body: "ship it" }),
      makeScript({ id: "fs_python", name: "Python check", type: "python", body: "print('check')" }),
    ]);
    const wrapper = await mountPanel();
    const search = wrapper.get('input[placeholder="Search scripts..."]');

    await search.setValue("BUILD");
    expect(wrapper.findAll("aside button").map((item) => item.text())).toHaveLength(1);
    expect(wrapper.findAll("aside button")[0].text()).toContain("Build");

    await search.setValue("print");
    expect(wrapper.findAll("aside button")).toHaveLength(1);
    expect(wrapper.findAll("aside button")[0].text()).toContain("Python check");

    await search.setValue("shell");
    expect(wrapper.findAll("aside button")).toHaveLength(2);

    await search.setValue("deploy");
    expect(wrapper.findAll("aside button")).toHaveLength(1);
    expect(wrapper.findAll("aside button")[0].text()).toContain("Deploy");
    expect(wrapper.text()).not.toContain("This repository");

    await search.setValue("nope");
    expect(wrapper.findAll("aside button")).toHaveLength(0);
    expect(wrapper.text()).toContain('No scripts match "nope".');

    await search.setValue("   ");
    expect(wrapper.findAll("aside button")).toHaveLength(3);
  });

  it("orders recent scripts by last run, run count and update time and tracks total executions", async () => {
    const alpha = makeScript({ id: "fs_alpha", name: "Alpha", body: "echo a", updatedAt: 10 });
    const beta = makeScript({ id: "fs_beta", name: "Beta", body: "echo b", updatedAt: 20 });
    const gamma = makeScript({ id: "fs_gamma", name: "Gamma", body: "echo c", updatedAt: 30 });
    const delta = makeScript({ id: "fs_delta", name: "Delta", body: "echo d", updatedAt: 40 });
    const epsilon = makeScript({ id: "fs_epsilon", name: "Epsilon", body: "echo e", updatedAt: 50 });
    seedScripts([alpha, beta, gamma, delta, epsilon]);
    seedStats({
      fs_alpha: { count: 1, lastRunAt: 100 },
      fs_beta: { count: 1, lastRunAt: 500 },
      fs_gamma: { count: 9, lastRunAt: 0 },
      fs_delta: { count: 0, lastRunAt: 0 },
      fs_epsilon: { count: 0, lastRunAt: 0 },
    });

    const wrapper = await mountPanel();
    expect(overviewNumber(wrapper, "Executions")).toBe("11");
    expect(recentButtons(wrapper).map((item) => item.text())).toEqual([
      expect.stringContaining("Beta"),
      expect.stringContaining("Alpha"),
      expect.stringContaining("Gamma"),
      expect.stringContaining("Epsilon"),
    ]);
    expect(recentButtons(wrapper)[2].text()).toContain("9 runs");
    expect(recentButtons(wrapper)[3].text()).toContain("never run");
    expect(recentButtons(wrapper).some((item) => item.text().includes("Delta"))).toBe(false);

    await wrapper.findAll('[title="Run script"]')[0].trigger("click");
    expect(wrapper.emitted("run")?.[0]?.[0]).toEqual({ type: "shell", body: "echo a", name: "Alpha" });
    expect(storedStats().fs_alpha.count).toBe(2);

    // Running Alpha makes it the most recent script.
    expect(recentButtons(wrapper)[0].text()).toContain("Alpha");
    await recentButtons(wrapper).find((item) => item.text().includes("Beta"))!.get('[title="Run script"]').trigger("click");
    expect(wrapper.emitted("run")?.[1]?.[0]).toEqual({ type: "shell", body: "echo b", name: "Beta" });
    expect(storedStats().fs_beta.count).toBe(2);
    expect(overviewNumber(wrapper, "Executions")).toBe("13");
  });
});

describe("FastScriptsPanel sequences", () => {
  it("builds a sequence, reorders and removes steps, saves it and runs it", async () => {
    const build = makeScript({ id: "fs_build", name: "Build", body: "npm run build" });
    const test = makeScript({ id: "fs_test", name: "Test", body: "npm test" });
    seedScripts([build, test]);
    const wrapper = await mountPanel();

    await button(wrapper, "New sequence").trigger("click");
    expect(wrapper.text()).toContain("New sequence");
    await wrapper.get('input[placeholder="e.g. Prepare release"]').setValue("Release");
    let boxes = sequenceBoxes(wrapper);
    await boxes.available.findAll("button").find((item) => item.text().includes("Build"))!.trigger("click");
    await boxes.available.findAll("button").find((item) => item.text().includes("Test"))!.trigger("click");
    expect(boxes.steps.text()).toContain("Build");
    expect(boxes.steps.text()).toContain("Test");

    await boxes.steps.findAll('[title="Move up"]')[1].trigger("click");
    expect(boxes.steps.text()).toContain("Test");
    expect(boxes.steps.text()).toContain("Build");
    await boxes.steps.findAll('[title="Remove"]')[0].trigger("click");
    expect(boxes.steps.text()).not.toContain("Test");

    boxes = sequenceBoxes(wrapper);
    await boxes.available.findAll("button").find((item) => item.text().includes("Test"))!.trigger("click");
    await button(wrapper, "Save").trigger("click");
    expect(toast.success).toHaveBeenCalledWith("Sequence saved.");
    expect(storedSequences()[0]).toMatchObject({
      name: "Release",
      scope: "repo",
      repoPath: defaultRepo,
      scriptIds: ["fs_build", "fs_test"],
    });

    await button(wrapper, "All repositories").trigger("click");
    await button(wrapper, "Save").trigger("click");
    expect(storedSequences()[0]).toMatchObject({ scope: "global", repoPath: "" });

    await button(wrapper, "Close").trigger("click");
    expect(wrapper.text()).toContain("2 steps");
    await button(wrapper, "Run").trigger("click");
    expect(wrapper.emitted("runSequence")?.[0]?.[0]).toEqual({
      name: "Release",
      steps: [
        { type: "shell", body: "npm run build", name: "Build" },
        { type: "shell", body: "npm test", name: "Test" },
      ],
    });
    expect(storedStats().fs_build.count).toBe(1);
    expect(storedStats().fs_test.count).toBe(1);
  });

  it("handles missing sequence scripts, edits and deletes sequences", async () => {
    const build = makeScript({ id: "fs_build", name: "Build", body: "npm run build" });
    const broken = makeSequence({ id: "fs_broken", name: "Broken", scriptIds: ["gone"] });
    const extra = makeSequence({ id: "fs_extra", name: "Extra", scriptIds: ["fs_build"] });
    seedScripts([build]);
    seedSequences([broken, extra]);
    const wrapper = await mountPanel();

    expect(wrapper.text()).toContain("1 steps");
    expect(wrapper.text()).toContain("missing");
    await wrapper.findAll("button").find((item) => item.text().trim() === "Run")!.trigger("click");
    expect(toast.warning).toHaveBeenCalledWith("This sequence has no runnable scripts.");
    expect(wrapper.emitted("runSequence")).toBeUndefined();

    await wrapper.findAll('[title="Delete sequence"]')[1].trigger("click");
    await wrapper.get('[title="Confirm delete"]').trigger("click");
    expect(storedSequences().map((sequence) => sequence.id)).toEqual(["fs_broken"]);
    expect(toast.success).toHaveBeenCalledWith("Sequence deleted.");

    await wrapper.get('[title="Edit sequence"]').trigger("click");
    expect(wrapper.text()).toContain("Edit sequence");
    await sequenceBoxes(wrapper).available.findAll("button").find((item) => item.text().includes("Build"))!.trigger("click");
    await button(wrapper, "Save & Run").trigger("click");
    expect(wrapper.emitted("runSequence")?.[0]?.[0]).toEqual({
      name: "Broken",
      steps: [{ type: "shell", body: "npm run build", name: "Build" }],
    });
    expect(storedSequences()[0].scriptIds).toEqual(["fs_build"]);

    await button(wrapper, "Delete").trigger("click");
    await button(wrapper, "Confirm delete").trigger("click");
    expect(storedSequences()).toHaveLength(0);
    expect(toast.success).toHaveBeenCalledWith("Sequence deleted.");
    expect(wrapper.text()).not.toContain("Edit sequence");
  });
});

describe("FastScriptsPanel keyboard shortcuts and external updates", () => {
  it("saves and runs scripts and sequences with Ctrl/Cmd shortcuts", async () => {
    seedScripts([makeScript({ id: "fs_build", name: "Build", body: "npm run build" })]);
    const wrapper = await mountPanel();

    dispatchKey("s", { ctrlKey: true });
    expect(toast.success).not.toHaveBeenCalled();

    await button(wrapper, "New Script").trigger("click");
    await wrapper.get("textarea").setValue("echo hi");
    const saveEvent = dispatchKey("s", { ctrlKey: true });
    expect(saveEvent.defaultPrevented).toBe(true);
    expect(toast.success).toHaveBeenCalledWith("Script saved.");
    expect(storedScripts()).toHaveLength(2);

    await wrapper.get("textarea").setValue("echo bye");
    const runEvent = dispatchKey("Enter", { metaKey: true });
    expect(runEvent.defaultPrevented).toBe(true);
    expect(wrapper.emitted("run")?.[0]?.[0]).toMatchObject({ body: "echo bye", name: "echo bye" });

    dispatchKey("x", { ctrlKey: true });
    dispatchKey("s");
    expect(storedScripts()).toHaveLength(2);

    await button(wrapper, "Close").trigger("click");
    await button(wrapper, "New sequence").trigger("click");
    await sequenceBoxes(wrapper).available.findAll("button").find((item) => item.text().includes("Build"))!.trigger("click");
    const sequenceSaveEvent = dispatchKey("s", { ctrlKey: true });
    expect(sequenceSaveEvent.defaultPrevented).toBe(true);
    expect(storedSequences()).toHaveLength(1);

    const sequenceRunEvent = dispatchKey("Enter", { ctrlKey: true });
    expect(sequenceRunEvent.defaultPrevented).toBe(true);
    expect(wrapper.emitted("runSequence")?.[0]?.[0]).toMatchObject({
      name: "Untitled sequence",
      steps: [{ type: "shell", body: "npm run build", name: "Build" }],
    });
    dispatchKey("x", { ctrlKey: true });
  });

  it("reacts to repository changes and external fast-script events", async () => {
    const repoScript = makeScript({ id: "fs_repo", name: "Repo A", body: "echo repo" });
    const globalScript = makeScript({ id: "fs_global", name: "Global G", scope: "global", repoPath: "", body: "echo global" });
    const otherScript = makeScript({ id: "fs_other", name: "Repo Other", repoPath: "/work/other", body: "echo other" });
    const repoSequence = makeSequence({ id: "fs_seq_repo", name: "Repo sequence", scriptIds: ["fs_repo"] });
    const globalSequence = makeSequence({ id: "fs_seq_global", name: "Global sequence", scope: "global", repoPath: "", scriptIds: ["fs_global"] });
    seedScripts([repoScript, globalScript, otherScript]);
    seedSequences([repoSequence, globalSequence]);

    const wrapper = await mountPanel();
    expect(wrapper.text()).toContain("Repo A");
    expect(wrapper.text()).toContain("Global G");
    expect(wrapper.text()).not.toContain("Repo Other");

    await sidebarButton(wrapper, "Repo A").trigger("click");
    expect(wrapper.text()).toContain("Edit script");
    seedScripts([globalScript, otherScript]);
    globalThis.dispatchEvent(new Event(FAST_SCRIPTS_EVENT));
    await flushPromises();
    expect(wrapper.text()).not.toContain("Edit script");
    expect(wrapper.text()).not.toContain("Repo A");
    expect(wrapper.text()).toContain("Global sequence");

    await wrapper.get('[title="Edit sequence"]').trigger("click");
    expect(wrapper.text()).toContain("Edit sequence");
    seedSequences([]);
    globalThis.dispatchEvent(new Event(FAST_SCRIPTS_EVENT));
    await flushPromises();
    expect(wrapper.text()).not.toContain("Edit sequence");

    await sidebarButton(wrapper, "Global G").trigger("click");
    expect(wrapper.text()).toContain("Edit script");
    await wrapper.setProps({ repoPath: "/work/other" });
    expect(wrapper.text()).not.toContain("Edit script");
    expect(wrapper.text()).toContain("Repo Other");

    await button(wrapper, "New sequence").trigger("click");
    expect(wrapper.find('input[placeholder="e.g. Prepare release"]').exists()).toBe(true);
    await wrapper.setProps({ repoPath: defaultRepo });
    expect(wrapper.find('input[placeholder="e.g. Prepare release"]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain("Repo Other");
  });
});
