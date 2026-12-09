import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FAST_SCRIPT_RUNS_STORAGE_KEY,
  FAST_SCRIPT_SEQUENCES_STORAGE_KEY,
  FAST_SCRIPTS_EVENT,
  FAST_SCRIPTS_STORAGE_KEY,
  addFastScript,
  addFastScriptSequence,
  deleteFastScript,
  deleteFastScriptSequence,
  deriveFastScriptName,
  generateFastScriptId,
  getFastScriptRunStats,
  getStoredFastScripts,
  getStoredSequences,
  recordFastScriptRun,
  sanitizeFastScripts,
  scriptsForRepo,
  sequencesForRepo,
  storeFastScripts,
  updateFastScript,
  updateFastScriptSequence,
} from "@/shared/config/fastScriptsPreferences";
import type { FastScript } from "@/shared/config/fastScriptsPreferences";

function read<T>(key: string): T {
  return JSON.parse(localStorage.getItem(key) ?? "null") as T;
}

const rawScript = {
  id: "fs_1",
  name: "Build",
  type: "shell",
  scope: "repo",
  repoPath: "/repo",
  body: "npm run build",
  createdAt: 1,
  updatedAt: 2,
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fast script naming", () => {
  it("uses explicit names, first meaningful body line and type fallback", () => {
    expect(deriveFastScriptName({ name: "  Build  ", type: "shell", scope: "repo", body: "ignored" })).toBe("Build");
    expect(deriveFastScriptName({
      name: "",
      type: "shell",
      scope: "repo",
      body: "# a comment\n// another\n\n  npm test  \nnext",
    })).toBe("npm test");
    expect(deriveFastScriptName({
      name: "",
      type: "python",
      scope: "repo",
      body: "",
    })).toBe("Untitled Python");
    const long = "x".repeat(60);
    expect(deriveFastScriptName({ name: "", type: "custom", scope: "repo", body: long })).toBe(`${"x".repeat(39)}...`);
    expect(deriveFastScriptName({ name: "", type: "unknown" as never, scope: "repo", body: "" })).toBe("Untitled Script");
  });

  it("generates unique prefixed ids", () => {
    const ids = new Set(Array.from({ length: 5 }, () => generateFastScriptId()));
    expect(ids.size).toBe(5);
    for (const id of ids) {
      expect(id).toMatch(/^fs_[a-z0-9]+_[a-z0-9]+$/);
    }
  });
});

describe("fast script storage", () => {
  it("returns an empty list for missing, invalid or non-array data", () => {
    expect(getStoredFastScripts()).toEqual([]);
    localStorage.setItem(FAST_SCRIPTS_STORAGE_KEY, "not json");
    expect(getStoredFastScripts()).toEqual([]);
    localStorage.setItem(FAST_SCRIPTS_STORAGE_KEY, "{}");
    expect(getStoredFastScripts()).toEqual([]);
    localStorage.setItem(FAST_SCRIPTS_STORAGE_KEY, "null");
    expect(getStoredFastScripts()).toEqual([]);
  });

  it("sanitizes unknown fields, empty bodies and missing ids", () => {
    localStorage.setItem(FAST_SCRIPTS_STORAGE_KEY, JSON.stringify([
      null,
      "text",
      { body: "   " },
      {
        body: "echo hi",
        type: "bogus",
        scope: "bogus",
        name: "   ",
        id: "  ",
        createdAt: "nope",
        updatedAt: Infinity,
      },
      { ...rawScript, name: "  Trimmed  " },
    ]));
    const scripts = getStoredFastScripts();
    expect(scripts).toHaveLength(2);
    expect(scripts[0]).toMatchObject({
      name: "echo hi",
      type: "shell",
      scope: "repo",
      repoPath: "",
      body: "echo hi",
    });
    expect(scripts[0].id).toMatch(/^fs_/);
    expect(scripts[0].updatedAt).toBe(scripts[0].createdAt);
    expect(scripts[1]).toMatchObject({ id: "fs_1", name: "Trimmed", updatedAt: 2 });
    expect(sanitizeFastScripts(undefined)).toEqual([]);
    expect(sanitizeFastScripts({})).toEqual([]);
  });

  it("adds, updates and deletes repo and global scripts with change events", () => {
    const listener = vi.fn();
    globalThis.addEventListener(FAST_SCRIPTS_EVENT, listener);

    const repoScript = addFastScript({ name: "", type: "shell", scope: "repo", body: "echo repo" }, "/repo");
    expect(repoScript).toMatchObject({ name: "echo repo", scope: "repo", repoPath: "/repo" });
    const globalScript = addFastScript({ name: "Global", type: "node", scope: "global", body: "console.log(1)" }, "/repo");
    expect(globalScript.repoPath).toBe("");
    expect(getStoredFastScripts()).toHaveLength(2);

    updateFastScript(repoScript.id, { name: "", type: "python", scope: "repo", body: "print(1)" }, "");
    let updated = getStoredFastScripts().find(script => script.id === repoScript.id)!;
    expect(updated).toMatchObject({ name: "print(1)", type: "python", repoPath: "/repo", body: "print(1)" });

    updateFastScript(repoScript.id, { name: "Renamed", type: "python", scope: "global", body: "print(1)" }, "/repo");
    updated = getStoredFastScripts().find(script => script.id === repoScript.id)!;
    expect(updated).toMatchObject({ name: "Renamed", scope: "global", repoPath: "" });

    deleteFastScript(globalScript.id);
    expect(getStoredFastScripts().map(script => script.id)).toEqual([repoScript.id]);
    expect(listener).toHaveBeenCalledTimes(5);
    globalThis.removeEventListener(FAST_SCRIPTS_EVENT, listener);
  });

  it("stores through the sanitizer and filters scripts by repository", () => {
    const scripts: FastScript[] = [
      rawScript as FastScript,
      { ...rawScript, id: "fs_2", scope: "global", repoPath: "" } as FastScript,
      { ...rawScript, id: "fs_3", repoPath: "/other" } as FastScript,
    ];
    storeFastScripts(scripts);
    expect(read<FastScript[]>(FAST_SCRIPTS_STORAGE_KEY)).toHaveLength(3);
    const stored = getStoredFastScripts();
    expect(scriptsForRepo(stored, "/repo").map(script => script.id)).toEqual(["fs_1", "fs_2"]);
    expect(scriptsForRepo(stored, "/other").map(script => script.id)).toEqual(["fs_2", "fs_3"]);
    expect(scriptsForRepo(stored, "").map(script => script.id)).toEqual(["fs_2"]);
  });
});

describe("fast script sequences", () => {
  it("returns empty lists for missing or malformed storage", () => {
    expect(getStoredSequences()).toEqual([]);
    localStorage.setItem(FAST_SCRIPT_SEQUENCES_STORAGE_KEY, "bad");
    expect(getStoredSequences()).toEqual([]);
    localStorage.setItem(FAST_SCRIPT_SEQUENCES_STORAGE_KEY, "{}");
    expect(getStoredSequences()).toEqual([]);
  });

  it("sanitizes sequence entries and drops empty script lists", () => {
    localStorage.setItem(FAST_SCRIPT_SEQUENCES_STORAGE_KEY, JSON.stringify([
      null,
      { name: "Empty", scriptIds: [] },
      { name: "  ", scriptIds: ["a", "", 4, null], scope: "bogus", repoPath: 5 },
    ]));
    const sequences = getStoredSequences();
    expect(sequences).toHaveLength(1);
    expect(sequences[0]).toMatchObject({
      name: "Untitled sequence",
      scope: "repo",
      repoPath: "",
      scriptIds: ["a"],
    });
    expect(sequences[0].id).toMatch(/^fs_/);
  });

  it("adds, updates, deletes and filters sequences", () => {
    const repoSequence = addFastScriptSequence({ name: "", scope: "repo", scriptIds: ["a"] }, "/repo");
    expect(repoSequence).toMatchObject({ name: "Untitled sequence", repoPath: "/repo", scriptIds: ["a"] });
    const globalSequence = addFastScriptSequence({ name: "Global", scope: "global", scriptIds: ["b"] }, "/repo");
    expect(globalSequence.repoPath).toBe("");
    expect(getStoredSequences()).toHaveLength(2);

    updateFastScriptSequence(repoSequence.id, { name: "  ", scope: "repo", scriptIds: ["a", "c"] }, "");
    let stored = getStoredSequences().find(sequence => sequence.id === repoSequence.id)!;
    expect(stored).toMatchObject({ name: "Untitled sequence", repoPath: "/repo", scriptIds: ["a", "c"] });

    updateFastScriptSequence(repoSequence.id, { name: "Global run", scope: "global", scriptIds: ["c"] }, "/repo");
    stored = getStoredSequences().find(sequence => sequence.id === repoSequence.id)!;
    expect(stored).toMatchObject({ name: "Global run", scope: "global", repoPath: "", scriptIds: ["c"] });

    deleteFastScriptSequence(globalSequence.id);
    expect(getStoredSequences().map(sequence => sequence.id)).toEqual([repoSequence.id]);

    const sequences = getStoredSequences();
    expect(sequencesForRepo(sequences, "/repo").map(sequence => sequence.id)).toEqual([repoSequence.id]);
    expect(sequencesForRepo(sequences, "/elsewhere").map(sequence => sequence.id)).toEqual([repoSequence.id]);
  });
});

describe("fast script run stats", () => {
  it("handles missing, broken and malformed stats", () => {
    expect(getFastScriptRunStats()).toEqual({});
    localStorage.setItem(FAST_SCRIPT_RUNS_STORAGE_KEY, "bad");
    expect(getFastScriptRunStats()).toEqual({});
    localStorage.setItem(FAST_SCRIPT_RUNS_STORAGE_KEY, "null");
    expect(getFastScriptRunStats()).toEqual({});
    localStorage.setItem(FAST_SCRIPT_RUNS_STORAGE_KEY, JSON.stringify({
      ok: { count: 2, lastRunAt: 10 },
      zeros: {},
      bad: null,
      text: "nope",
    }));
    expect(getFastScriptRunStats()).toEqual({
      ok: { count: 2, lastRunAt: 10 },
      zeros: { count: 0, lastRunAt: 0 },
    });
  });

  it("records runs incrementally and stamps the latest execution", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00Z"));
    recordFastScriptRun("a");
    recordFastScriptRun("a");
    recordFastScriptRun("b");
    expect(getFastScriptRunStats()).toEqual({
      a: { count: 2, lastRunAt: Date.now() },
      b: { count: 1, lastRunAt: Date.now() },
    });
    vi.useRealTimers();
  });
});
