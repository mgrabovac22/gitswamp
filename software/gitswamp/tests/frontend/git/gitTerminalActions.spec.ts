import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTerminalActions } from "@/domain/git/composables/gitTerminalActions";
import { createGitState } from "@/domain/git/composables/gitState";
import { callTauri } from "@/domain/git/composables/gitCall";
import type { FileStatusInfo, StashInfo } from "@/types";

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: vi.fn() }));
const ipc = vi.mocked(callTauri);

const EXTERNAL_TOOLS_KEY = "gitswamp-open-tools-cache-v2";

function status(path: string, overrides: Partial<FileStatusInfo> = {}): FileStatusInfo {
  return { path, status: "modified", staged: false, ...overrides } as FileStatusInfo;
}

function fixture() {
  const state = createGitState();
  state.repoPath.value = "/repo";
  state.repoInfo.value = {
    path: "/repo", name: "repo", current_branch: "main", is_clean: false, head_sha: "head",
    remotes: [{ name: "origin", url: "https://github.com/acme/repo.git", provider: "github" }], operation: null,
  };
  const refresh = { refreshStatus: vi.fn(async () => {}), refreshStashes: vi.fn(async () => {}) };
  const actions = createTerminalActions(state, refresh);
  return { state, refresh, actions };
}

function output(state: ReturnType<typeof createGitState>): string {
  return state.terminalOutput.value.join("\n");
}

beforeEach(() => {
  localStorage.clear();
  ipc.mockReset();
  ipc.mockImplementation(async (name) => {
    if (name === "get_status") return [status("b.ts"), status("a.ts", { staged: true, status: "new" })] as never;
    if (name === "stash_list") return [
      { index: 1, message: "later", branch: "main", timestamp: "", parent_sha: "", stash_sha: "s1" },
      { index: 0, message: "", branch: "main", timestamp: "", parent_sha: "", stash_sha: "s0" },
    ] as never;
    if (name === "get_git_path") return "C:\\Program Files\\Git\\cmd\\git.exe (PATH has 2 entries)" as never;
    if (name === "get_available_external_tools") return ["code", "explorer", "unknown"] as never;
    return "done" as never;
  });
});

describe("terminal built-ins", () => {
  it("ignores blank commands", async () => {
    const { actions } = fixture();
    await actions.runTerminalCommand("   ");
    expect(ipc).not.toHaveBeenCalled();
  });

  it("clears output for clear and cls", async () => {
    const { state, actions } = fixture();
    state.terminalOutput.value = ["old"];
    await actions.runTerminalCommand("clear");
    expect(state.terminalOutput.value).toEqual([]);
    state.terminalOutput.value = ["old"];
    await actions.runTerminalCommand(" CLS ");
    expect(state.terminalOutput.value).toEqual([]);
  });

  it("prints help text for both modes", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("help");
    expect(output(state)).toContain("git commands only");
    state.terminalOutput.value = [];
    await actions.runTerminalCommand("githelp", true);
    expect(output(state)).toContain("all shell commands are allowed");
  });

  it("lists detected tools and an empty result", async () => {
    const first = fixture();
    await first.actions.runTerminalCommand("tools");
    expect(output(first.state)).toContain("Detected tools: vscode, explorer");

    localStorage.clear();
    const second = fixture();
    ipc.mockResolvedValueOnce([] as never);
    await second.actions.runTerminalCommand("tools");
    expect(output(second.state)).toContain("No supported external tools detected.");
  });

  it("repeats the previous command with !! and reports when there is none", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("!!");
    expect(output(state)).toContain("No previous command to repeat.");

    state.terminalOutput.value = [];
    await actions.runTerminalCommand("status");
    state.terminalOutput.value = [];
    await actions.runTerminalCommand("!!");
    expect(output(state)).toContain("Repeating: status");
    await vi.waitFor(() => expect(ipc.mock.calls.some(([name]) => name === "get_status")).toBe(true));
  });

  it("strips sudo and reports invalid sudo usage", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("sudo");
    expect(output(state)).toContain("sudo needs a command");

    state.terminalOutput.value = [];
    await actions.runTerminalCommand("sudo -u root ls");
    expect(output(state)).toContain("sudo flags are not supported");

    state.terminalOutput.value = [];
    await actions.runTerminalCommand("sudo status");
    expect(output(state)).toContain("sudo removed");
    expect(ipc).toHaveBeenCalledWith("get_status", { path: "/repo" });
  });
});

describe("external tool commands", () => {
  it("requires an open repository", async () => {
    const { state, actions } = fixture();
    state.repoPath.value = "";
    await actions.runTerminalCommand("open");
    expect(output(state)).toContain("Open a repository before using open tool commands");
  });

  it("opens the first detected tool by default", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("open");
    expect(ipc).toHaveBeenCalledWith("open_path_with_tool", { path: "/repo", tool: "vscode" });
    expect(output(state)).toContain("Opened repository in vscode.");
  });

  it("normalises aliases and rejects unavailable tools", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("open folder");
    expect(ipc).toHaveBeenCalledWith("open_path_with_tool", { path: "/repo", tool: "explorer" });

    state.terminalOutput.value = [];
    await actions.runTerminalCommand("open idea");
    expect(output(state)).toContain("Tool not available. Detected tools: vscode, explorer.");
  });

  it("reports when no tools are detected", async () => {
    const { state, actions } = fixture();
    localStorage.setItem(EXTERNAL_TOOLS_KEY, JSON.stringify(["unknown"]));
    ipc.mockResolvedValueOnce([] as never);
    await actions.runTerminalCommand("open");
    expect(output(state)).toContain("No supported external tools were detected.");
  });

  it("uses a cached tool list when valid and rescans when invalid", async () => {
    const { state, actions } = fixture();
    localStorage.setItem(EXTERNAL_TOOLS_KEY, JSON.stringify(["studio", "folder"]));
    await actions.runTerminalCommand("open intellij");
    expect(output(state)).toContain("Tool not available. Detected tools: androidstudio, explorer.");
    expect(ipc).not.toHaveBeenCalledWith("get_available_external_tools");

    localStorage.setItem(EXTERNAL_TOOLS_KEY, "not json");
    const second = fixture();
    await second.actions.runTerminalCommand("open");
    expect(second.state.terminalOutput.value.join("\n")).toContain("Opened repository in vscode.");
    expect(ipc).toHaveBeenCalledWith("get_available_external_tools");
  });

  it("reports failures when opening a tool fails", async () => {
    const { state, actions } = fixture();
    ipc.mockResolvedValueOnce(["code"] as never);
    ipc.mockRejectedValueOnce("cannot open");
    await actions.runTerminalCommand("open");
    expect(ipc).toHaveBeenCalledWith("open_path_with_tool", { path: "/repo", tool: "vscode" });
    expect(output(state)).toContain("Error: cannot open");
  });
});

describe("toolbar-compatible git commands", () => {
  it("formats native status output including conflicts, staged and untracked files", async () => {
    const { state, actions } = fixture();
    ipc.mockResolvedValueOnce([
      status("conflict.ts", { conflicted: true }),
      status("added.ts", { status: "added", staged: true }),
      status("new.ts", { status: "new", staged: false }),
      status("staged.ts", { status: "modified", staged: true }),
      status("deleted.ts", { status: "deleted", staged: false }),
      status("renamed.ts", { status: "renamed", staged: true }),
      status("copied.ts", { status: "copied", staged: false }),
      status("mystery.ts", { status: "other", staged: false }),
    ] as never);

    await actions.runTerminalCommand("status");

    const text = output(state);
    expect(text).toContain("UU conflict.ts");
    expect(text).toContain("A  added.ts");
    expect(text).toContain("?? new.ts");
    expect(text).toContain("M  staged.ts");
    expect(text).toContain(" D deleted.ts");
    expect(text).toContain("R  renamed.ts");
    expect(text).toContain(" M copied.ts");
    expect(text).toContain("?? mystery.ts");
    expect(text).toContain("(native status)");
  });

  it("prints a clean status message when no files are changed", async () => {
    const { state, actions } = fixture();
    ipc.mockResolvedValueOnce([] as never);
    await actions.runTerminalCommand("status");
    expect(output(state)).toContain("nothing to commit, working tree clean");
  });

  it("reports status errors", async () => {
    const { state, actions } = fixture();
    ipc.mockRejectedValueOnce("status exploded");
    await actions.runTerminalCommand("status");
    expect(output(state)).toContain("Error: status exploded");
  });

  it("runs fetch --all, pull and push through toolbar-friendly commands", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("fetch --all");
    expect(output(state)).toContain("(toolbar-compatible fetch)");
    await actions.runTerminalCommand("pull");
    expect(output(state)).toContain("(toolbar-compatible pull)");
    await actions.runTerminalCommand("push");
    expect(output(state)).toContain("(toolbar-compatible push)");
  });

  it("reports fetch, pull and push errors", async () => {
    const { state, actions } = fixture();
    ipc.mockRejectedValueOnce("fetch failed");
    await actions.runTerminalCommand("fetch --all");
    expect(output(state)).toContain("Error: fetch failed");
    ipc.mockRejectedValueOnce("pull failed");
    await actions.runTerminalCommand("pull");
    expect(output(state)).toContain("Error: pull failed");
    ipc.mockRejectedValueOnce("push failed");
    await actions.runTerminalCommand("push");
    expect(output(state)).toContain("Error: push failed");
  });

  it("removes cached files with the rm -r --cached . shortcut", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("rmc");
    expect(ipc).toHaveBeenCalledWith("remove_cached_all", { path: "/repo" });
    expect(output(state)).toContain("(index-only remove)");
  });

  it("reports remove-cached failures", async () => {
    const { state, actions } = fixture();
    ipc.mockRejectedValueOnce("remove failed");
    await actions.runTerminalCommand("rm -r cached .");
    expect(output(state)).toContain("Error: remove failed");
    expect(output(state)).toContain("(normalized to: git rm -r --cached .)");
  });

  it("lists stashes sorted by index and handles errors", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("stash list");
    expect(output(state)).toContain("stash@{0}: On main");
    expect(output(state)).toContain("stash@{1}: On main: later");

    state.terminalOutput.value = [];
    ipc.mockResolvedValueOnce([] as never);
    await actions.runTerminalCommand("stash");
    expect(output(state)).toContain("(no stashes)");

    state.terminalOutput.value = [];
    ipc.mockRejectedValueOnce("stash failed");
    await actions.runTerminalCommand("stash list");
    expect(output(state)).toContain("Error: stash failed");
  });

  it("expands aliases and appends normalisation notes", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("st");
    expect(output(state)).toContain("(alias expanded from: git st)");
    expect(output(state)).toContain("(native status)");

    state.terminalOutput.value = [];
    ipc.mockImplementation(async (name) => {
      if (name === "run_git_command") throw "primary";
      if (name === "get_git_path") return "C:\\Git\\git.exe" as never;
      if (name === "run_shell_command") return "shell output" as never;
      return "done" as never;
    });
    await actions.runTerminalCommand("lg");
    expect(output(state)).toContain("(alias expanded from: git lg)");
    expect(output(state)).toContain("git log --oneline --graph --decorate -20");
    expect(output(state)).toContain("shell output");
    expect(output(state)).toContain("(shell fallback)");
  });

  it("reports missing git arguments", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("git");
    expect(output(state)).toContain("Missing git arguments.");
  });
});

describe("git command fallback", () => {
  it("runs regular git commands and handles empty output", async () => {
    const { state, actions } = fixture();
    ipc.mockResolvedValueOnce("" as never);
    await actions.runTerminalCommand("log");
    expect(ipc).toHaveBeenCalledWith("run_git_command", { path: "/repo", args: ["log"] });
    expect(output(state)).toContain("(done)");
  });

  it("falls back to the shell and quotes arguments with spaces", async () => {
    const { state, actions } = fixture();
    ipc.mockImplementation(async (name) => {
      if (name === "run_git_command") throw "direct failed";
      if (name === "get_git_path") return "C:\\Program Files\\Git\\cmd\\git.exe" as never;
      if (name === "run_shell_command") return "fallback ok" as never;
      return "done" as never;
    });
    await actions.runTerminalCommand('commit -m "hello world"');
    expect(output(state)).toContain("fallback ok");
    expect(output(state)).toContain("(shell fallback)");
    const shellCall = ipc.mock.calls.find(([name]) => name === "run_shell_command");
    expect(shellCall?.[1]).toMatchObject({
      path: "/repo",
      command: '"C:\\Program Files\\Git\\cmd\\git.exe" commit -m "hello world"',
    });
  });

  it("refreshes the git path after a missing-git error", async () => {
    const { state, actions } = fixture();
    let directCalls = 0;
    let pathCalls = 0;
    ipc.mockImplementation(async (name) => {
      if (name === "run_git_command") { directCalls += 1; throw "'git' is not recognized"; }
      if (name === "get_git_path") { pathCalls += 1; return "C:\\Git\\git.exe" as never; }
      if (name === "run_shell_command") {
        if (pathCalls === 1) throw "still missing";
        return "refreshed" as never;
      }
      return "done" as never;
    });
    await actions.runTerminalCommand("log");
    expect(directCalls).toBe(1);
    expect(pathCalls).toBe(2);
    expect(output(state)).toContain("refreshed");
    expect(output(state)).toContain("(refreshed git path)");
  });

  it("prints both errors and a missing-git hint when every attempt fails", async () => {
    const { state, actions } = fixture();
    ipc.mockImplementation(async (name) => {
      if (name === "run_git_command") throw "git not found";
      if (name === "get_git_path") throw "no path";
      if (name === "run_shell_command") throw "still missing";
      return "done" as never;
    });
    await actions.runTerminalCommand("log");
    expect(output(state)).toContain("Error: git not found");
    expect(output(state)).toContain("Fallback Error: still missing");
    expect(output(state)).toContain("Hint: Git executable was not found");
  });

  it("rejects invalid command syntax with unclosed quotes", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand('commit -m "unclosed');
    expect(output(state)).toContain("Invalid command syntax");
  });

  it("requires a repository for git commands", async () => {
    const { state, actions } = fixture();
    state.repoPath.value = "";
    await actions.runTerminalCommand("status");
    expect(output(state)).toContain("Open a repository before using terminal commands");
    expect(ipc).not.toHaveBeenCalled();
  });
});

describe("allow-all mode", () => {
  it("runs explicit git commands and shortcut commands as git", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("git status", true);
    expect(ipc).toHaveBeenCalledWith("get_status", { path: "/repo" });
    state.terminalOutput.value = [];
    await actions.runTerminalCommand("lg", true);
    expect(output(state)).toContain("git log --oneline");
  });

  it("runs arbitrary shell commands and reports errors", async () => {
    const { state, actions } = fixture();
    await actions.runTerminalCommand("echo hi", true);
    expect(ipc).toHaveBeenCalledWith("run_shell_command", { path: "/repo", command: "echo hi" });
    expect(output(state)).toContain("done");

    state.terminalOutput.value = [];
    ipc.mockRejectedValueOnce("shell failed");
    await actions.runTerminalCommand("false", true);
    expect(output(state)).toContain("Error: shell failed");
  });
});

describe("safety stashes", () => {
  it("requires a repository and a conflict-free tree", async () => {
    const { state, actions } = fixture();
    state.repoPath.value = "";
    await actions.runTerminalCommand("reset --hard", false, { safetyStashFirst: true });
    expect(output(state)).toContain("Open a repository before using terminal commands.");

    state.repoPath.value = "/repo";
    state.terminalOutput.value = [];
    state.fileStatuses.value = [status("x.ts", { conflicted: true })];
    await actions.runTerminalCommand("reset --hard", false, { safetyStashFirst: true });
    expect(output(state)).toContain("Resolve conflicts before creating a safety stash.");
    expect(ipc).not.toHaveBeenCalledWith("stash_push", expect.anything());
  });

  it("creates a safety stash, refreshes and continues", async () => {
    const { state, refresh, actions } = fixture();
    await actions.runTerminalCommand("reset --hard", false, { safetyStashFirst: true });
    expect(ipc).toHaveBeenCalledWith("stash_push", {
      path: "/repo",
      message: "GitSwamp safety stash before reset --hard",
      includeUntracked: true,
    });
    expect(refresh.refreshStatus).toHaveBeenCalledOnce();
    expect(refresh.refreshStashes).toHaveBeenCalledOnce();
    expect(output(state)).toContain("$ git reset --hard");
  });

  it("truncates long safety stash messages", async () => {
    const { actions } = fixture();
    const command = `commit -m "${"x".repeat(100)}"`;
    await actions.runTerminalCommand(command, false, { safetyStashFirst: true });
    const call = ipc.mock.calls.find(([name]) => name === "stash_push");
    expect((call?.[1] as { message: string }).message).toHaveLength("GitSwamp safety stash before ".length + 80);
    expect((call?.[1] as { message: string }).message.endsWith("...")).toBe(true);
  });

  it("stops the command when the safety stash fails", async () => {
    const { state, actions, refresh } = fixture();
    ipc.mockRejectedValueOnce("stash broke");
    await actions.runTerminalCommand("reset --hard", false, { safetyStashFirst: true });
    expect(output(state)).toContain("Safety stash failed. Command was not run.");
    expect(output(state)).toContain("Error: stash broke");
    expect(refresh.refreshStatus).not.toHaveBeenCalled();
    expect(ipc).not.toHaveBeenCalledWith("run_git_command", expect.anything());
  });
});

describe("fast scripts", () => {
  it("requires a repository and a non-empty body", async () => {
    const { state, actions } = fixture();
    state.repoPath.value = "";
    await actions.runFastScript("shell", "echo hi");
    expect(output(state)).toContain("Open a repository before running a script.");

    state.repoPath.value = "/repo";
    await actions.runFastScript("shell", "   ");
    expect(ipc).not.toHaveBeenCalled();
  });

  it("runs a script with a label and reports output", async () => {
    const { state, actions } = fixture();
    await actions.runFastScript("shell", "  echo hi  ", "  Build  ");
    expect(ipc).toHaveBeenCalledWith("run_fast_script", { path: "/repo", scriptType: "shell", body: "echo hi" });
    expect(output(state)).toContain("$ Build\ndone");
  });

  it("uses the script type when no label is given and reports errors", async () => {
    const { state, actions } = fixture();
    ipc.mockResolvedValueOnce("" as never);
    await actions.runFastScript("node", "console.log(1)", "   ");
    expect(output(state)).toContain("$ node\n(done)");

    state.terminalOutput.value = [];
    ipc.mockRejectedValueOnce("script failed");
    await actions.runFastScript("python", "print(1)");
    expect(output(state)).toContain("Error: script failed");
  });
});

describe("output buffer", () => {
  it("keeps only the most recent 500 terminal entries", async () => {
    const { state, actions } = fixture();
    for (let index = 0; index < 520; index += 1) {
      await actions.runFastScript("shell", `echo ${index}`, `run-${index}`);
    }
    expect(state.terminalOutput.value).toHaveLength(500);
    expect(state.terminalOutput.value[0]).toContain("run-20");
    expect(state.terminalOutput.value.at(-1)).toContain("run-519");
  });
});

describe("stash fixtures", () => {
  it("formats stash entries without messages", async () => {
    const { state, actions } = fixture();
    const stashes: StashInfo[] = [{ index: 3, message: "", branch: "dev", timestamp: "", parent_sha: "", stash_sha: "s" }];
    ipc.mockResolvedValueOnce(stashes as never);
    await actions.runTerminalCommand("stash");
    expect(output(state)).toContain("stash@{3}: On dev");
  });
});
