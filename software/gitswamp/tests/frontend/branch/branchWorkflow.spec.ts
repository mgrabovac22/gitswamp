import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  handoffReport, rememberWorkflowPath, saveWorkflow, workflowDefaults, workflowForPath,
  workflowName, workflowPreference, workflowSources, type Handoff,
} from "@/features/repository/workflow/branchWorkflow";
import { safeStorageGet, safeStorageSet } from "@/app/storage/safeStorage";

vi.mock("@/app/storage/safeStorage", () => ({ safeStorageGet: vi.fn(), safeStorageSet: vi.fn() }));

const read = vi.mocked(safeStorageGet);
const write = vi.mocked(safeStorageSet);

function handoff(overrides: Partial<Handoff> = {}): Handoff {
  return {
    source: "change/topic", target: "main", published: false, remote: null, targetFetched: false,
    sourceSync: "no-remote", checkpoint: null, ...overrides,
  };
}

describe("Branch workflow settings", () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    read.mockReset().mockImplementation(key => storage.get(key) ?? null);
    write.mockReset().mockImplementation((key, value) => { storage.set(key, value); });
  });

  it("gives each supported branching style its own default prefixes", () => {
    expect(workflowDefaults("swamp", "trunk")).toMatchObject({ primary: "trunk", feature: "change/", fix: "repair/" });
    expect(workflowDefaults("trunk")).toMatchObject({ feature: "feature/", fix: "bugfix/", shortBranches: true });
    expect(workflowDefaults("github")).toMatchObject({ primary: "main", fix: "fix/" });
    expect(workflowName("swamp")).toBe("GitSwamp Handoff");
  });

  it("shares preferences across paths for one repository without changing another repository", () => {
    const config = { ...workflowDefaults("gitflow", "master", "dev"), releaseBranches: true };

    expect(saveWorkflow("/repos/main", "repo-1", config)).toBe(true);
    rememberWorkflowPath("/repos/worktree", "repo-1");
    expect(workflowForPath("/repos/worktree")).toEqual(config);
    expect(workflowForPath("/repos/unrelated")).toBeNull();
    expect(workflowPreference("repo-2")).toBeNull();
  });

  it("keeps settings available for this session when storage writes are unavailable", () => {
    const config = workflowDefaults("swamp");
    write.mockImplementation(() => {});

    expect(saveWorkflow("/repos/session-only", "session-id", config)).toBe(false);
    expect(workflowForPath("/repos/session-only")).toEqual(config);
  });

  it("restores missing settings from defaults without rewriting an existing custom prefix", () => {
    read.mockReturnValue(JSON.stringify({ strategy: "swamp", feature: "topic/" }));

    expect(workflowPreference("partial")).toEqual({ ...workflowDefaults("swamp"), feature: "topic/" });
  });

  it.each([
    "{malformed",
    "null",
    JSON.stringify({ strategy: "unknown" }),
    JSON.stringify({ strategy: "trunk", shortBranches: "off" }),
    JSON.stringify({ strategy: "gitflow", primary: 123 }),
  ])("ignores invalid saved preferences: %s", stored => {
    read.mockReturnValue(stored);
    expect(workflowPreference("invalid")).toBeNull();
  });

  it("only suggests feature, release and hotfix sources for Gitflow", () => {
    const config = workflowDefaults("gitflow", "master", "dev");
    const branches = ["master", "dev", "feature/", "feature/topic", "release/2.1", "hotfix/123", "fix/other"];
    expect(workflowSources(config, branches)).toEqual(["feature/topic", "release/2.1", "hotfix/123"]);
  });

  it("does not present source branches in single-trunk mode", () => {
    const config = workflowDefaults("trunk");
    const branches = ["main", "feature/topic", "bugfix/123", "fix/other"];
    expect(workflowSources(config, branches)).toEqual(["feature/topic", "bugfix/123"]);
    expect(workflowSources({ ...config, shortBranches: false }, branches)).toEqual([]);
  });
});

describe("Integration handoff report", () => {
  it.each([
    { value: true, label: "conflicts detected." },
    { value: false, label: "no conflicts detected." },
    { value: null, label: "not available." },
  ])("reports $label for the corresponding merge preview result", ({ value, label }) => {
    const report = handoffReport(handoff(), { target: "main", ahead: 2, behind: 1, conflicts: value });
    expect(report).toContain("`main` (local target)");
    expect(report).toContain("2 ahead, 1 behind.");
    expect(report).toContain(`Merge preview: ${label}`);
    expect(report).not.toContain("changed paths");
  });

  it("identifies the fetched remote and includes available review evidence", () => {
    const report = handoffReport(handoff({
      remote: "upstream", targetFetched: true, source: "change/`topic`",
      checkpoint: { changedPaths: 4, testPaths: 1, reviewAreas: ["Rust", "Vue"], commits: [] },
    }), { target: "main", ahead: 4, behind: 0, conflicts: false });

    expect(report).toContain("`change/'topic'`");
    expect(report).toContain("`upstream/main` (last fetched)");
    expect(report).toContain("4 changed paths; 1 test paths touched.");
    expect(report).toContain("Review: Rust; Vue.");
    expect(report).toContain("[ ] Record tests or CI results.");
  });
});
