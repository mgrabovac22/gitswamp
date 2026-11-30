import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { createTerminalActions } from "@/domain/git/composables/gitTerminalActions";
import { createGitState } from "@/domain/git/composables/gitState";
import TerminalPanel from "@/view/shell/TerminalPanel.vue";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const path = "/workspace/terminal";

function terminal() {
  const state = createGitState();
  state.repoPath.value = path;
  const refresh = { refreshStatus: vi.fn(async () => {}), refreshStashes: vi.fn(async () => {}) };
  return { state, refresh, ...createTerminalActions(state, refresh) };
}

function terminalPanel(conflicts = 0) {
  return mount(TerminalPanel, { props: {
    output: [], repoPath: path, allowAllCommands: false, stagedFileCount: 1,
    unstagedFileCount: 2, untrackedFileCount: 1, conflictFileCount: conflicts,
  } });
}

async function enter(wrapper: ReturnType<typeof terminalPanel>, text: string) {
  await wrapper.get("input[placeholder]").setValue(text);
  await wrapper.get("input[placeholder]").trigger("keyup", { key: "Enter" });
}

function button(wrapper: ReturnType<typeof terminalPanel>, label: string) {
  const match = wrapper.findAll("button").find(item => item.text().trim() === label);
  if (!match) throw new Error("Cannot find terminal action: " + label);
  return match;
}

enableAutoUnmount(afterEach);
beforeEach(() => {
  localStorage.clear();
  ipc.mockReset();
  ipc.mockImplementation(async name => ({
    get_status: [{ path: "draft.ts", status: "modified", staged: false, conflicted: false }],
    get_available_external_tools: ["vscode", "explorer", "vscode"],
    stash_list: [{ index: 0, branch: "main", message: "Before rebase" }],
  }[name] ?? "done") as never);
});

describe("Terminal commands", () => {
  it.each([
    ["st", "get_status", { path }],
    ["pl", "pull", { path, token: null }],
    ["ps", "push", { path, token: null }],
    ["git fetch --all", "fetch_all", { path, token: null }],
    ["git rm -r cached .", "remove_cached_all", { path }],
    ["git stash list", "stash_list", { path }],
    ['git log -- "with spaces.ts"', "run_git_command", { path, args: ["log", "--", "with spaces.ts"] }],
    ["git show -- path\\ with\\ spaces.ts", "run_git_command", { path, args: ["show", "--", "path with spaces.ts"] }],
  ] as const)("routes %s to %s with the correct arguments", async (command, ipcName, payload) => {
    const api = terminal();
    await api.runTerminalCommand(command);
    expect(ipc).toHaveBeenCalledExactlyOnceWith(ipcName, payload);
    expect(api.state.terminalOutput.value.at(-1)).toContain("$ git");
  });

  it("shows help and validates command syntax before IPC", async () => {
    const api = terminal();
    await api.runTerminalCommand("help");
    expect(api.state.terminalOutput.value.join("\n")).toContain("git");
    await api.runTerminalCommand('git log "missing end');
    expect(api.state.terminalOutput.value.at(-1)).toContain("Invalid command syntax");
    await api.runTerminalCommand("git");
    expect(api.state.terminalOutput.value.at(-1)).toContain("Missing git arguments");
    await api.runTerminalCommand("clear");
    expect(api.state.terminalOutput.value).toEqual([]);
    expect(ipc).not.toHaveBeenCalled();
  });

  it("uses a verified executable for a shell fallback and preserves quoted arguments", async () => {
    ipc.mockImplementation(async name => {
      if (name === "run_git_command") throw new Error("native command unavailable");
      if (name === "get_git_path") return "C:\\Program Files\\Git\\bin\\git.exe" as never;
      return "shown" as never;
    });
    const api = terminal();
    await api.runTerminalCommand('git show -- "folder name/file.ts"');
    expect(ipc).toHaveBeenLastCalledWith("run_shell_command", {
      path, command: expect.stringMatching(/Program Files.*show.*folder name\/file\.ts/),
    });
    expect(api.state.terminalOutput.value.at(-1)).toContain("(shell fallback)");
  });

  it("does not run a destructive Git command after a failed safety stash", async () => {
    ipc.mockRejectedValueOnce(new Error("Cannot write stash"));
    const api = terminal();
    await api.runTerminalCommand("git reset --hard HEAD", false, { safetyStashFirst: true });
    expect(ipc).toHaveBeenCalledExactlyOnceWith("stash_push", {
      path, message: "GitSwamp safety stash before git reset --hard HEAD", includeUntracked: true,
    });
    expect(api.state.terminalOutput.value.at(-1)).toContain("Command was not run");
    expect(api.refresh.refreshStatus).not.toHaveBeenCalled();
  });

  it("refreshes after a successful safety stash and only then runs the original command", async () => {
    const api = terminal();
    await api.runTerminalCommand("git reset --hard HEAD", false, { safetyStashFirst: true });
    expect(ipc.mock.calls.map(([name]) => name)).toEqual(["stash_push", "run_git_command"]);
    expect(api.refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(api.refresh.refreshStashes).toHaveBeenCalledOnce();
  });

  it("lists tools once and does not attempt to open an unavailable editor", async () => {
    const api = terminal();
    await api.runTerminalCommand("tools");
    expect(api.state.terminalOutput.value.at(-1)).toContain("vscode");
    await api.runTerminalCommand("open intellij");
    expect(api.state.terminalOutput.value.at(-1)).toContain("Tool not available");
    await api.runTerminalCommand("open vscode");
    expect(ipc.mock.calls.map(([name]) => name)).toEqual(["get_available_external_tools", "open_path_with_tool"]);
    expect(ipc).toHaveBeenLastCalledWith("open_path_with_tool", { tool: "vscode", path });
  });
});

describe("Terminal safety and history UI", () => {
  it.each(["git reset --hard HEAD", "git clean -fd", "git push --force"])("asks before running %s and can cancel", async command => {
    const panel = terminalPanel();
    await enter(panel, command);
    expect(panel.emitted("run")).toBeUndefined();
    await button(panel, "Cancel").trigger("click");
    expect(panel.emitted("run")).toBeUndefined();
    expect(panel.findAll("button").some(item => item.text() === "Continue")).toBe(false);
  });

  it("emits the stash-before-run request only after explicit confirmation", async () => {
    const panel = terminalPanel();
    await enter(panel, "git reset --hard HEAD");
    await button(panel, "Create safety stash first").trigger("click");
    expect(panel.emitted("run")).toEqual([[{ command: "git reset --hard HEAD", allowAll: false, safetyStashFirst: true }]]);
  });

  it("disables safety stashing over unresolved conflicts and supports history recall", async () => {
    const panel = terminalPanel(2);
    await flushPromises();
    await enter(panel, "git status");
    await enter(panel, "git log -1");
    const input = panel.get("input[placeholder]");
    await input.trigger("keydown", { key: "ArrowUp" });
    expect((input.element as HTMLInputElement).value).toBe("git log -1");
    await input.trigger("keydown", { key: "ArrowUp" });
    expect((input.element as HTMLInputElement).value).toBe("git status");
    await enter(panel, "git reset --hard HEAD");
    expect(button(panel, "Create safety stash first").attributes("disabled")).toBeDefined();
    expect(panel.emitted("run")).toHaveLength(2);
  });
});
