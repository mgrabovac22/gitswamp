import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import SmartGitignoreWizard from "@/view/commit/SmartGitignoreWizard.vue";
import type { FileStatusInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const toast = vi.hoisted(() => ({ info: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("@/shared/notifications/useToast", () => ({ useToast: () => toast }));

const ipc = vi.mocked(invoke);
const repoPath = "/work/ignore";

function untracked(path: string, status = "untracked"): FileStatusInfo {
  return { path, status, staged: false, conflicted: false };
}

function wizard(files: FileStatusInfo[], overrides: Partial<InstanceType<typeof SmartGitignoreWizard>["$props"]> = {}) {
  return mount(SmartGitignoreWizard, {
    props: { repoPath, unstagedFiles: files, ...overrides },
  });
}

function button(wrapper: VueWrapper, label: string) {
  const item = wrapper.findAll("button").find(candidate => candidate.text().trim() === label);
  if (!item) throw new Error("Missing wizard action: " + label);
  return item;
}

function suggestion(wrapper: VueWrapper, label: string) {
  const item = wrapper.findAll(".smart-ignore button").find(candidate => candidate.text().includes(label));
  if (!item) throw new Error("Missing suggestion: " + label);
  return item;
}

function gitignoreReader(content: string | (() => Promise<string>)) {
  return async (command: string) => {
    if (command !== "get_file_content") return null;
    if (typeof content === "function") return (await content()) as never;
    return content as never;
  };
}

enableAutoUnmount(afterEach);
beforeEach(() => {
  ipc.mockReset();
  toast.info.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("Smart .gitignore wizard", () => {
  it("groups only untracked risky files and ignores staged, modified and safe template files", async () => {
    const long = `vendor/${"nested/".repeat(8)}artifact.log`;
    ipc.mockImplementation(gitignoreReader(""));
    const wrapper = wizard([
      untracked("node_modules/react/index.js"),
      untracked("node_modules/vue/index.js"),
      untracked("src/app.log"),
      untracked(long),
      untracked(".env"),
      untracked(".env.example"),
      untracked(".env.local"),
      untracked(".DS_Store"),
      untracked("module.pyc"),
      untracked("dist/bundle.js"),
      untracked("coverage/lcov.info"),
      untracked("scratch.tmp"),
      untracked("local.sqlite"),
      untracked(".terraform/state"),
      untracked("docker-compose.override.yml"),
      untracked("logs/.env"),
      { ...untracked("staged.log"), staged: true },
      { ...untracked("conflicted.log"), conflicted: true },
      untracked("edited.log", "modified"),
    ]);
    await flushPromises();

    expect(wrapper.text()).toContain("Smart .gitignore Assistant");
    expect(wrapper.text()).toContain("Dependency folders");
    expect(wrapper.text()).toContain("Environment secrets");
    expect(wrapper.text()).toContain("Log files");
    expect(wrapper.text()).toContain("OS files");
    expect(wrapper.text()).toContain("Python cache");
    expect(wrapper.text()).toContain("Terraform state");
    expect(wrapper.text()).toContain("Local Docker state");
    expect(wrapper.text()).toContain("node_modules/");
    expect(wrapper.text()).toContain("2");
    // The long sample is compacted rather than expanding the panel.
    expect(wrapper.text()).toContain("...");
    expect(wrapper.text()).not.toContain("staged.log");
    expect(wrapper.text()).not.toContain("edited.log");
    expect(wrapper.text()).not.toContain("conflicted.log");
    // .env.example is a documented template and must never be suggested as a secret.
    expect(wrapper.findAll(".smart-ignore .font-mono").some(node => node.text() === ".env.example")).toBe(false);
    // logs/.env matches two independent groups, so the group totals add up to one more than the file count.
    expect(wrapper.text()).toContain("Found 16 risky untracked matches in 12 groups.");
  });

  it("counts files separately from groups when one file matches several categories", async () => {
    ipc.mockImplementation(gitignoreReader(""));
    const wrapper = wizard([untracked("logs/.env")]);
    await flushPromises();

    expect(wrapper.text()).toContain("Found 2 risky untracked matches in 2 groups.");
    expect(wrapper.text()).toContain("Log folders");
    expect(wrapper.text()).toContain("Environment secrets");
  });

  it("hides suggestions that are fully covered by the current .gitignore", async () => {
    ipc.mockImplementation(gitignoreReader("# already handled\r\nnode_modules/\r\n"));
    const wrapper = wizard([untracked("node_modules/react/index.js")]);
    await flushPromises();

    expect(wrapper.find(".smart-ignore").exists()).toBe(false);
    expect(ipc).toHaveBeenCalledWith("get_file_content", { path: repoPath, filePath: ".gitignore", sha: null });
  });

  it("keeps a partially covered group and previews only the missing patterns", async () => {
    ipc.mockImplementation(gitignoreReader(".env\n"));
    const wrapper = wizard([untracked(".env.local")]);
    await flushPromises();

    const preview = wrapper.get(".smart-ignore pre").text();
    expect(preview).toContain(".env.*");
    expect(preview).toContain("!.env.example");
    expect(preview.split("\n")).not.toContain(".env");
  });

  it("toggles individual suggestions and disables applying when nothing is selected", async () => {
    ipc.mockImplementation(gitignoreReader(""));
    const wrapper = wizard([untracked("node_modules/a.js"), untracked(".env")]);
    await flushPromises();

    const preview = () => wrapper.get(".smart-ignore pre").text();
    expect(preview()).toContain("node_modules/");
    expect(preview()).toContain(".env");

    await suggestion(wrapper, "Dependency folders").trigger("click");
    expect(preview()).not.toContain("node_modules/");
    expect(preview()).toContain(".env");

    await suggestion(wrapper, "Environment secrets").trigger("click");
    expect(wrapper.find(".smart-ignore pre").exists()).toBe(false);
    expect(button(wrapper, "Ignore selected").attributes("disabled")).toBeDefined();

    await button(wrapper, "Ignore selected").trigger("click");
    await flushPromises();
    expect(ipc.mock.calls.some(([name]) => name === "save_file_content")).toBe(false);

    await suggestion(wrapper, "Environment secrets").trigger("click");
    expect(preview()).toContain(".env");
  });

  it("appends a clearly marked block and reports the saved rule count", async () => {
    ipc.mockImplementation(async (command, args) => {
      if (command === "get_file_content") return "existing-rule\n" as never;
      if (command === "save_file_content") return null as never;
      throw new Error(String(command) + JSON.stringify(args));
    });
    const wrapper = wizard([untracked("node_modules/a.js")]);
    await flushPromises();

    await button(wrapper, "Ignore selected").trigger("click");
    await flushPromises();

    expect(ipc).toHaveBeenCalledWith("save_file_content", {
      path: repoPath,
      filePath: ".gitignore",
      content: "existing-rule\n\n# GitSwamp smart ignore\nnode_modules/\n",
    });
    expect(wrapper.emitted("applied")).toHaveLength(1);
    expect(toast.success).toHaveBeenCalledWith("Updated .gitignore with 1 rule.");
    // Once the saved rule is in the file the suggestion no longer has anything left to add.
    expect(wrapper.find(".smart-ignore").exists()).toBe(false);
  });

  it("does not rewrite when the file changed to already contain the selected rules", async () => {
    let reads = 0;
    ipc.mockImplementation(async command => {
      if (command !== "get_file_content") return null;
      reads += 1;
      return (reads === 1 ? "" : "node_modules/\n") as never;
    });
    const wrapper = wizard([untracked("node_modules/a.js")]);
    await flushPromises();

    await button(wrapper, "Ignore selected").trigger("click");
    await flushPromises();

    expect(toast.info).toHaveBeenCalledWith(".gitignore already has selected rules.");
    expect(ipc.mock.calls.some(([name]) => name === "save_file_content")).toBe(false);
    expect(wrapper.emitted("applied")).toBeUndefined();
  });

  it("keeps the suggestions available when saving fails", async () => {
    ipc.mockImplementation(async command => {
      if (command === "get_file_content") return "base\n" as never;
      if (command === "save_file_content") throw new Error("disk full");
      return null;
    });
    const wrapper = wizard([untracked("scratch.tmp")]);
    await flushPromises();

    await button(wrapper, "Ignore selected").trigger("click");
    await flushPromises();

    expect(toast.error).toHaveBeenCalledWith("Could not update .gitignore.");
    expect(wrapper.emitted("applied")).toBeUndefined();
    expect(wrapper.find(".smart-ignore").exists()).toBe(true);
    expect(button(wrapper, "Ignore selected").text()).toBe("Ignore selected");
  });

  it("dismisses only the selected suggestions, then all of them when none are selected", async () => {
    ipc.mockImplementation(gitignoreReader(""));
    const wrapper = wizard([untracked("node_modules/a.js"), untracked(".env")]);
    await flushPromises();

    // Every new suggestion is selected automatically, so deselect the secret group first
    // to leave only "Dependency folders" selected for dismissal.
    await suggestion(wrapper, "Environment secrets").trigger("click");
    await button(wrapper, "Keep tracking").trigger("click");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Dependency folders");
    expect(wrapper.text()).toContain("Environment secrets");
    expect(toast.info).toHaveBeenCalledWith("Smart .gitignore suggestions dismissed for this session.");

    await suggestion(wrapper, "Environment secrets").trigger("click");
    await button(wrapper, "Keep tracking").trigger("click");
    await flushPromises();
    expect(wrapper.find(".smart-ignore").exists()).toBe(false);
  });

  it("resets dismissed suggestions when the repository changes", async () => {
    ipc.mockImplementation(gitignoreReader(""));
    const wrapper = wizard([untracked("node_modules/a.js")]);
    await flushPromises();

    await button(wrapper, "Keep tracking").trigger("click");
    expect(wrapper.find(".smart-ignore").exists()).toBe(false);

    await wrapper.setProps({ repoPath: "/work/other" });
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("get_file_content", { path: "/work/other", filePath: ".gitignore", sha: null });
    expect(wrapper.find(".smart-ignore").exists()).toBe(true);
  });

  it("opens the existing .gitignore without writing anything", async () => {
    ipc.mockImplementation(gitignoreReader(""));
    const wrapper = wizard([untracked("node_modules/a.js")]);
    await flushPromises();

    await button(wrapper, "Open .gitignore").trigger("click");
    expect(wrapper.emitted("openGitignore")).toHaveLength(1);
    expect(ipc.mock.calls.some(([name]) => name === "save_file_content")).toBe(false);
  });

  it("disables applying while the existing file is still loading", async () => {
    let release!: (value: string) => void;
    const pending = new Promise<string>(resolve => { release = resolve; });
    ipc.mockImplementation(gitignoreReader(() => pending));
    const wrapper = wizard([untracked("node_modules/a.js")]);
    await Promise.resolve();

    const apply = button(wrapper, "Ignore selected");
    expect(apply.attributes("disabled")).toBeDefined();
    release("");
    await flushPromises();
    expect(apply.attributes("disabled")).toBeUndefined();
  });

  it("treats an unreadable .gitignore as empty and keeps suggestions visible", async () => {
    ipc.mockImplementation(async () => { throw new Error("missing"); });
    const wrapper = wizard([untracked("node_modules/a.js")]);
    await flushPromises();

    expect(wrapper.find(".smart-ignore").exists()).toBe(true);
    expect(wrapper.text()).toContain("Dependency folders");
    expect(toast.error).not.toHaveBeenCalled();
  });
});
