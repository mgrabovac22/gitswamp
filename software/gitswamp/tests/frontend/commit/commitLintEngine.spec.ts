import { describe, expect, it } from "vitest";
import { CommitLintEngine, createCommitLintEngine } from "@/domain/analyzer/commitLintEngine";
import {
  DEFAULT_COMMIT_ANALYZER_SETTINGS,
  type CommitAnalyzerInput,
  type CommitAnalyzerSettings,
} from "@/domain/analyzer/commitAnalyzerTypes";

function input(overrides: Partial<CommitAnalyzerInput> = {}, settings: Partial<CommitAnalyzerSettings> = {}): CommitAnalyzerInput {
  return {
    message: "Fix login token refresh",
    description: "Because the old token expired early.",
    stagedFiles: [{ path: "src/auth/login.ts", status: "M", staged: true }],
    diffSummary: {
      totalLinesAdded: 5,
      totalLinesRemoved: 2,
      filesChanged: 1,
      inferredScope: "auth",
    },
    settings: { ...DEFAULT_COMMIT_ANALYZER_SETTINGS, ...settings },
    ...overrides,
  };
}

describe("CommitLintEngine", () => {
  it("is created through the factory", () => {
    expect(createCommitLintEngine()).toBeInstanceOf(CommitLintEngine);
  });

  it("returns null when the analyzer is disabled", () => {
    const engine = new CommitLintEngine();
    expect(engine.analyze(input({}, { enabled: false }))).toBeNull();
  });

  it("returns a full result shape for a clean commit", () => {
    const result = new CommitLintEngine().analyze(input())!;
    expect(result).toMatchObject({
      enabled: true,
      detectedLanguage: "en",
    });
    expect(typeof result.score).toBe("number");
    expect(Array.isArray(result.findings)).toBe(true);
    expect(Array.isArray(result.errors)).toBe(true);
    expect(Array.isArray(result.warnings)).toBe(true);
    expect(Array.isArray(result.info)).toBe(true);
    expect(result.findings).toEqual([
      ...result.errors,
      ...result.warnings,
      ...result.info,
    ]);
  });

  it("flags a blank message and filters by severity threshold", () => {
    const engine = new CommitLintEngine();
    const all = engine.analyze(input({ message: "", description: "" }))!;
    expect(all.findings.length).toBeGreaterThan(0);
    expect(all.findings.map((finding) => finding.id)).toContain("msg-empty");

    const errorsOnly = engine.analyze(input({ message: "", description: "" }, { severityThreshold: "error" }))!;
    expect(errorsOnly.findings.every((finding) => finding.severity === "error")).toBe(true);
    expect(errorsOnly.warnings).toEqual([]);
    expect(errorsOnly.info).toEqual([]);
  });

  it("sorts findings by severity, weight and id", () => {
    const result = new CommitLintEngine().analyze(input({ message: "", description: "" }))!;
    const ranks = { error: 0, warning: 1, info: 2 } as const;
    for (let index = 1; index < result.findings.length; index += 1) {
      const previous = result.findings[index - 1]!;
      const current = result.findings[index]!;
      const delta = ranks[previous.severity] - ranks[current.severity];
      if (delta !== 0) {
        expect(delta).toBeLessThan(0);
      } else if (previous.weight !== current.weight) {
        expect(previous.weight).toBeGreaterThanOrEqual(current.weight);
      } else {
        expect(previous.id.localeCompare(current.id)).toBeLessThanOrEqual(0);
      }
    }
  });

  it("skips disabled rules after trimming and de-duplicating ids", () => {
    const engine = new CommitLintEngine();
    const result = engine.analyze(input({ message: "" }, {
      disabledRules: ["  msg-empty  ", "msg-empty", "", "msg-length-min"],
    }))!;
    const ids = result.findings.map((finding) => finding.id);
    expect(ids).not.toContain("msg-empty");
    expect(ids).not.toContain("msg-length-min");
  });

  it("escalates conventional format findings when enforced", () => {
    const engine = new CommitLintEngine();
    const relaxed = engine.analyze(input({ message: "Add login" }))!;
    const enforced = engine.analyze(input({ message: "Add login" }, { conventionalCommitsEnforced: true }))!;

    const relaxedFinding = relaxed.findings.find((finding) => finding.id === "msg-conventional-format");
    const enforcedFinding = enforced.findings.find((finding) => finding.id === "msg-conventional-format");
    expect(relaxedFinding?.severity).toBe("warning");
    expect(enforcedFinding?.severity).toBe("error");
    expect(enforced.errors.map((finding) => finding.id)).toContain("msg-conventional-format");
  });

  it("uses custom vague words and clamps the diff warning threshold", () => {
    const engine = new CommitLintEngine();
    const custom = engine.analyze(input(
      { message: "banana", description: "", diffSummary: { totalLinesAdded: 3, totalLinesRemoved: 0 } },
      { customVagueWords: ["  banana ", "banana"], maxDiffLinesForDescWarning: -5 },
    ))!;
    const ids = custom.findings.map((finding) => finding.id);
    expect(ids).toContain("msg-vague");
    expect(ids).toContain("desc-missing-for-big-diff");
  });
});
