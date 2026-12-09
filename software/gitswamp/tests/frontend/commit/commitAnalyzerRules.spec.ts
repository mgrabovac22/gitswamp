import { describe, expect, it } from "vitest";
import {
  getCommitRules,
  severityRank,
} from "@/domain/analyzer/commitAnalyzerRules";
import {
  DEFAULT_COMMIT_ANALYZER_SETTINGS,
  type CommitContext,
  type DiffSummary,
} from "@/domain/analyzer/commitAnalyzerTypes";

function diffSummary(overrides: Partial<DiffSummary> = {}): DiffSummary {
  return {
    totalLinesAdded: 1,
    totalLinesRemoved: 0,
    filesChanged: 1,
    fileTypes: [".ts"],
    hasTestChanges: false,
    hasMigrationChanges: false,
    inferredScope: "auth",
    ...overrides,
  };
}

function context(overrides: Partial<CommitContext> = {}): CommitContext {
  return {
    message: "Fix login token refresh",
    description: "",
    stagedFiles: [],
    diffSummary: diffSummary(),
    detectedLanguage: "en",
    settings: { ...DEFAULT_COMMIT_ANALYZER_SETTINGS },
    ...overrides,
  };
}

function check(id: string, overrides: Partial<CommitContext> = {}) {
  const rule = getCommitRules().find((item) => item.id === id);
  if (!rule) throw new Error(`Missing rule ${id}`);
  return rule.check(context(overrides));
}

describe("commitAnalyzerRules", () => {
  it("exposes a stable list of rules with severity metadata", () => {
    const rules = getCommitRules();
    expect(rules).toBe(getCommitRules());
    expect(rules).toHaveLength(16);
    expect(new Set(rules.map((rule) => rule.id)).size).toBe(rules.length);
    for (const rule of rules) {
      expect(rule.name.length).toBeGreaterThan(0);
      expect(["error", "warning", "info"]).toContain(rule.severity);
      expect(rule.weight).toBeGreaterThan(0);
      expect(rule.languages).toContain("all");
      expect(typeof rule.check).toBe("function");
    }
  });

  it("ranks severities from errors to info", () => {
    expect(severityRank("error")).toBe(0);
    expect(severityRank("warning")).toBe(1);
    expect(severityRank("info")).toBe(2);
    expect(severityRank("unknown" as never)).toBe(2);
  });

  it("msg-empty requires a non-blank message", () => {
    expect(check("msg-empty").passed).toBe(true);
    expect(check("msg-empty", { message: "   " })).toMatchObject({ passed: false, feedback: "Commit message is required." });
  });

  it("msg-length-min enforces the minimum length", () => {
    expect(check("msg-length-min", { message: "123456789" }).passed).toBe(false);
    expect(check("msg-length-min", { message: "1234567890" }).passed).toBe(true);
  });

  it("msg-length-max enforces the maximum length", () => {
    expect(check("msg-length-max", { message: "a".repeat(72) }).passed).toBe(true);
    expect(check("msg-length-max", { message: "a".repeat(73) }).passed).toBe(false);
  });

  it("msg-no-period rejects trailing periods", () => {
    expect(check("msg-no-period", { message: "Fix login." }).passed).toBe(false);
    expect(check("msg-no-period", { message: "Fix login" }).passed).toBe(true);
  });

  it("msg-no-wip demands a description for WIP commits", () => {
    expect(check("msg-no-wip", { message: "WIP" }).passed).toBe(false);
    expect(check("msg-no-wip", { message: "WIP", description: "details" }).passed).toBe(true);
    expect(check("msg-no-wip", { message: "WIP: auth", description: "" }).passed).toBe(false);
    expect(check("msg-no-wip", { message: "wip - auth", description: "details" }).passed).toBe(true);
    expect(check("msg-no-wip", { message: "Fix login" }).passed).toBe(true);
  });

  it("msg-no-gibberish flags vowel-less random strings", () => {
    expect(check("msg-no-gibberish", { message: "qwrtzplk" }).passed).toBe(false);
    expect(check("msg-no-gibberish", { message: "bcdfgh" }).passed).toBe(false);
    expect(check("msg-no-gibberish", { message: "abcdef" }).passed).toBe(true);
    expect(check("msg-no-gibberish", { message: "abc" }).passed).toBe(true);
  });

  it("msg-imperative understands English and Croatian past tense", () => {
    expect(check("msg-imperative", { message: "Fixed login", detectedLanguage: "en" }).passed).toBe(false);
    expect(check("msg-imperative", { message: "Fixing login", detectedLanguage: "en" }).passed).toBe(false);
    expect(check("msg-imperative", { message: "Fix login", detectedLanguage: "en" }).passed).toBe(true);
    expect(check("msg-imperative", { message: "dodao login", detectedLanguage: "hr" }).passed).toBe(false);
    expect(check("msg-imperative", { message: "popravljam login", detectedLanguage: "hr" }).passed).toBe(true);
    expect(check("msg-imperative", { message: "Fixed login", detectedLanguage: "de" }).passed).toBe(true);
    expect(check("msg-imperative", { message: "   " }).passed).toBe(true);
  });

  it("msg-no-emoji-only rejects emoji-only subjects", () => {
    expect(check("msg-no-emoji-only", { message: "\u{1F525}" }).passed).toBe(false);
    expect(check("msg-no-emoji-only", { message: "\u{1F525} fix" }).passed).toBe(true);
    expect(check("msg-no-emoji-only", { message: "   " }).passed).toBe(true);
    expect(check("msg-no-emoji-only", { message: "..." }).passed).toBe(true);
  });

  it("desc-missing-for-big-diff checks the changed line threshold", () => {
    const big = diffSummary({ totalLinesAdded: 200, totalLinesRemoved: 101 });
    expect(check("desc-missing-for-big-diff", { diffSummary: big }).passed).toBe(false);
    expect(check("desc-missing-for-big-diff", { diffSummary: big, description: "why" }).passed).toBe(true);
    const atLimit = diffSummary({ totalLinesAdded: 100, totalLinesRemoved: 100 });
    expect(check("desc-missing-for-big-diff", { diffSummary: atLimit }).passed).toBe(true);
    const custom = { ...DEFAULT_COMMIT_ANALYZER_SETTINGS, maxDiffLinesForDescWarning: 0 };
    expect(check("desc-missing-for-big-diff", {
      settings: custom,
      diffSummary: diffSummary({ totalLinesAdded: 2 }),
    }).passed).toBe(false);
  });

  it("msg-capitalize requires a capital first letter", () => {
    expect(check("msg-capitalize", { message: "fix login" }).passed).toBe(false);
    expect(check("msg-capitalize", { message: "Fix login" }).passed).toBe(true);
    expect(check("msg-capitalize", { message: "42 fixes" }).passed).toBe(true);
    expect(check("msg-capitalize", { message: "   " }).passed).toBe(true);
  });

  it("msg-vague matches language defaults, custom words and diacritics", () => {
    expect(check("msg-vague", { message: "update" }).passed).toBe(false);
    expect(check("msg-vague", { message: "Update" }).passed).toBe(false);
    expect(check("msg-vague", { message: "izmjene", detectedLanguage: "hr" }).passed).toBe(false);
    expect(check("msg-vague", { message: "misc", detectedLanguage: "zz" }).passed).toBe(false);
    expect(check("msg-vague", {
      message: "\u0160uma",
      settings: { ...DEFAULT_COMMIT_ANALYZER_SETTINGS, customVagueWords: ["suma"] },
    }).passed).toBe(false);
    expect(check("msg-vague", {
      message: "Simplify",
      settings: { ...DEFAULT_COMMIT_ANALYZER_SETTINGS, customVagueWords: ["  ", "banana"] },
    }).passed).toBe(true);
  });

  it("msg-conventional-format accepts conventional commit shapes", () => {
    expect(check("msg-conventional-format", { message: "feat(api): add route" }).passed).toBe(true);
    expect(check("msg-conventional-format", { message: "fix!: drop old flag" }).passed).toBe(true);
    expect(check("msg-conventional-format", { message: "Added route" }).passed).toBe(false);
    expect(check("msg-conventional-format", { message: "feat(api):" }).passed).toBe(false);
  });

  it("file-mismatch compares conventional scopes with inferred scopes and aliases", () => {
    expect(check("file-mismatch", {
      message: "feat(api): add route",
      diffSummary: diffSummary({ inferredScope: "ui" }),
    }).passed).toBe(false);
    expect(check("file-mismatch", {
      message: "feat(auth): add route",
      diffSummary: diffSummary({ inferredScope: "auth" }),
    }).passed).toBe(true);
    expect(check("file-mismatch", {
      message: "feat(frontend): add route",
      diffSummary: diffSummary({ inferredScope: "ui" }),
    }).passed).toBe(true);
    expect(check("file-mismatch", {
      message: "feat(api): add route",
      diffSummary: diffSummary({ inferredScope: "general" }),
    }).passed).toBe(true);
    expect(check("file-mismatch", {
      message: "fix: add route",
      diffSummary: diffSummary({ inferredScope: "ui" }),
    }).passed).toBe(true);
  });

  it("suggest-issue-ref asks for a reference only when issue context exists", () => {
    expect(check("suggest-issue-ref", { message: "Fix bug in login" }).passed).toBe(false);
    expect(check("suggest-issue-ref", { message: "Fix bug #123 in login" }).passed).toBe(true);
    expect(check("suggest-issue-ref", { message: "Fix bug", description: "Resolves ABC-42" }).passed).toBe(true);
    expect(check("suggest-issue-ref", { message: "Add login form" }).passed).toBe(true);
  });

  it("suggest-conventional mirrors the conventional format", () => {
    expect(check("suggest-conventional", { message: "feat(ui): add form" }).passed).toBe(true);
    expect(check("suggest-conventional", { message: "add form" }).passed).toBe(false);
  });

  it("desc-quality nudges for how/why context only when a description exists", () => {
    expect(check("desc-quality", { description: "" }).passed).toBe(true);
    expect(check("desc-quality", { description: "because the old flow broke" }).passed).toBe(true);
    expect(check("desc-quality", { description: "old flow broke" }).passed).toBe(false);
  });
});
