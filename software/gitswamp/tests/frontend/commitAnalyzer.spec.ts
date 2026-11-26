import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDiffSummaryFromPaths, createCommitLintEngine, DEFAULT_COMMIT_ANALYZER_SETTINGS, inferScopeFromPaths,
  normalizeDiffSummary, parseDiff, type CommitAnalyzerInput,
} from "@/domain/analyzer/commitAnalyzer";
import { detectLanguage } from "@/domain/analyzer/commitAnalyzerLanguage";
import { calculateCommitScore } from "@/domain/analyzer/commitAnalyzerScorer";
import {
  closingIssueTag, formatCommitSubject, normalizeCommitTag, splitClosingIssue, splitCommitSubject, withClosingIssue, withCommitTag,
} from "@/domain/analyzer/commitSubject";
import {
  COMMIT_ANALYZER_SETTINGS_EVENT, COMMIT_ANALYZER_SETTINGS_STORAGE_KEY, getStoredCommitAnalyzerSettings, updateCommitAnalyzerSettings,
} from "@/shared/config/commitAnalyzerPreferences";

const engine = createCommitLintEngine();
const settings = DEFAULT_COMMIT_ANALYZER_SETTINGS;
function analyze(message: string, options: Partial<CommitAnalyzerInput> = {}) {
  return engine.analyze({ message, description: "", stagedFiles: [], settings: { ...settings, severityThreshold: "info" }, ...options });
}

describe("Commit analyzer grading", () => {
  it("does not analyze a draft when the feature is disabled", () => {
    expect(analyze("", { settings: { ...settings, enabled: false } })).toBeNull();
  });

  it.each([
    ["  ", "msg-empty"], ["Fix", "msg-length-min"], [`Fix ${"a".repeat(69)}`, "msg-length-max"],
    ["Update the network client.", "msg-no-period"], ["WIP: Next change", "msg-no-wip"],
    ["qwrtsdfg", "msg-no-gibberish"], ["changed the remote", "msg-imperative"], ["\u{1f680}", "msg-no-emoji-only"],
  ])("reports the relevant finding for %j", (message, rule) => {
    expect(analyze(message)?.findings.map(finding => finding.id)).toContain(rule);
  });

  it("enforces an optional format strictly and sorts findings by severity and weight", () => {
    const result = analyze("bad.", { settings: { ...settings, conventionalCommitsEnforced: true, severityThreshold: "error" } })!;
    expect(result.findings.map(({ id }) => id)).toEqual(["msg-length-min", "msg-no-period", "msg-conventional-format"]);
    expect(result.findings.every(({ severity }) => severity === "error")).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it("deduplicates and trims ignored rule names without disabling unrelated checks", () => {
    const result = analyze("bad.", { settings: { ...settings, disabledRules: [" msg-length-min ", "", "msg-length-min"] } })!;
    expect(result.findings.map(({ id }) => id)).not.toContain("msg-length-min");
    expect(result.findings.map(({ id }) => id)).toContain("msg-no-period");
  });

  it("checks custom vague words and only asks for a description above the configured diff threshold", () => {
    const options = { settings: { ...settings, customVagueWords: [" Package adjustments ", ""], maxDiffLinesForDescWarning: 20 } };
    const find = (lines: number) => analyze("Package adjustments", { ...options, diffSummary: { totalLinesAdded: 12, totalLinesRemoved: lines - 12 } })!.findings.map(item => item.id);
    expect(find(20)).toContain("msg-vague");
    expect(find(20)).not.toContain("desc-missing-for-big-diff");
    expect(find(21)).toContain("desc-missing-for-big-diff");
    expect(analyze("Package adjustments", { ...options, diffSummary: { totalLinesAdded: 21 }, description: "Explain why the dependency changes." })!.findings.map(item => item.id)).not.toContain("desc-missing-for-big-diff");
  });

  it("recognizes scope aliases and asks for an issue reference only when it is missing", () => {
    const options = { diffSummary: { inferredScope: "api" } };
    const find = (message: string) => analyze(message, options)!.findings.map(item => item.id);
    expect(find("Fix(auth): Handle an expired session")).toContain("file-mismatch");
    expect(find("Fix(routes): Handle an expired session")).not.toContain("file-mismatch");
    expect(find("Fix(api): Handle an expired session")).toContain("suggest-issue-ref");
    expect(find("Fix(api): Handle an expired session #12")).not.toContain("suggest-issue-ref");
  });

  it("uses bounded scoring even when many high-severity findings accumulate", () => {
    expect(calculateCommitScore([])).toBe(100);
    const finding = { id: "fixture", message: "Fixture", severity: "warning" as const, weight: 3 };
    expect(calculateCommitScore([finding])).toBe(96);
    expect(calculateCommitScore(Array.from({ length: 50 }, () => ({ ...finding, severity: "error" })))).toBe(0);
  });
});

describe("Diff input to the commit analyzer", () => {
  it("does not count file headers and hunk context as changed lines", () => {
    const diff = "diff --git a/src/auth/session.ts b/src/auth/session.ts\n--- a/src/auth/session.ts\n+++ b/src/auth/session.ts\n@@ -1,2 +1,2 @@\n unchanged\n-old\n+new\n";
    expect(parseDiff(diff)).toEqual({ totalLinesAdded: 1, totalLinesRemoved: 1, filesChanged: 1, fileTypes: [".ts"], hasTestChanges: false, hasMigrationChanges: false, inferredScope: "auth" });
    expect(parseDiff("  \n").filesChanged).toBe(0);
  });

  it("counts sign-prefixed content within a hunk and resets at the next file", () => {
    const diff = [
      "diff --git a/table.txt b/table.txt", "--- a/table.txt", "+++ b/table.txt", "@@ -1 +1 @@", "----", "++++",
      "diff --git a/asset.png b/asset.png", "Binary files a/asset.png and b/asset.png differ",
      "diff --git a/note.txt b/note.txt", "--- a/note.txt", "+++ b/note.txt", "@@ -0,0 +1 @@", "+new", "",
    ].join("\n");
    expect(parseDiff(diff)).toMatchObject({ filesChanged: 3, totalLinesAdded: 2, totalLinesRemoved: 1 });
  });

  it("deduplicates Windows paths and recognizes tests and database migrations", () => {
    const paths = ["src\\tests\\session.spec.TS", "src/tests/session.spec.TS", "src/db/migrations/001.sql", " "];
    expect(buildDiffSummaryFromPaths(paths)).toMatchObject({ filesChanged: 2, hasTestChanges: true, hasMigrationChanges: true, fileTypes: [".sql", ".ts"] });
    expect(buildDiffSummaryFromPaths(paths, { totalLinesAdded: 3 }).totalLinesAdded).toBe(3);
  });

  it("infers the common area and safely fills missing summary values", () => {
    expect(inferScopeFromPaths(["src/components/Panel.vue", "src/view/Workspace.vue", "src/styles/theme.scss"])).toBe("ui");
    expect(inferScopeFromPaths([])).toBe("general");
    expect(normalizeDiffSummary({ fileTypes: [".ts", ".css", ".ts"], inferredScope: "  " })).toMatchObject({ fileTypes: [".css", ".ts"], inferredScope: "general", totalLinesRemoved: 0 });
  });
});

describe("Commit subject and description", () => {
  it("preserves type, scope, breaking marker and summary when changing the tag", () => {
    const original = formatCommitSubject("Feat", "desktop/ui", true, "Review branch labels", "#12");
    expect(splitCommitSubject(original)).toMatchObject({ type: "Feat", scope: "desktop/ui", breaking: true, tag: "#12", summary: "Review branch labels" });
    expect(withCommitTag(original, "#24")).toBe("Feat(desktop/ui)!: #24 Review branch labels");
    expect(withCommitTag("Maintain existing history", "#24")).toBe("#24 Maintain existing history");
  });

  it("does not interpret nonnumeric or leading-zero tags as closing an issue", () => {
    expect(normalizeCommitTag(" rollout/v1.2 ")).toBe("#rollout/v1.2");
    expect(normalizeCommitTag("invalid value")).toBeNull();
    expect(closingIssueTag("#001")).toBe("");
    expect(closingIssueTag("#release")).toBe("");
    expect(closingIssueTag("12")).toBe("#12");
  });

  it("preserves other issue lines and deduplicates equivalent closing directives", () => {
    const source = "Explain why the behavior changes.\n\nFixes #12\nResolves #13\n  Close: #12\n";
    const description = withClosingIssue(source, "#12");
    expect(description).toBe("Explain why the behavior changes.\n\nResolves #13\n\nCloses #12");
    expect(splitClosingIssue(description, "#12")).toEqual({ body: "Explain why the behavior changes.\n\nResolves #13", issue: "#12" });
    expect(splitClosingIssue("Closes #12", "#13")).toEqual({ body: "Closes #12", issue: "" });
  });
});

describe("Language hints and settings", () => {
  it.each([
    ["", "en"], ["Update login", "en"], ["A\u017euriraj prikaz", "hr"], ["Gr\u00f6\u00dfe", "de"],
    ["R\u00e9parer le cache", "fr"], ["Revisi\u00f3n de carga", "es"],
    ["Vers\u00e3o nova", "pt"], ["W\u0142\u0105cz test", "pl"], ["\u041f\u0440\u0430\u0432\u043a\u0430", "ru"],
    ["\u062a\u062d\u062f\u064a\u062b", "ar"], ["\ud55c\uae00", "ko"], ["\u5909\u66f4\u3059\u308b", "ja"], ["\u4fee\u6539", "zh"],
  ])("uses a character-based hint for %j", (text, language) => {
    expect(detectLanguage(text)).toBe(language);
  });

  afterEach(() => localStorage.removeItem(COMMIT_ANALYZER_SETTINGS_STORAGE_KEY));

  it("falls back to defaults for invalid persisted values and sanitizes updates", () => {
    localStorage.setItem(COMMIT_ANALYZER_SETTINGS_STORAGE_KEY, "invalid json");
    expect(getStoredCommitAnalyzerSettings()).toEqual(settings);
    const listener = vi.fn();
    globalThis.addEventListener(COMMIT_ANALYZER_SETTINGS_EVENT, listener);
    try {
      const updated = updateCommitAnalyzerSettings({ disabledRules: ["msg-empty", " msg-empty ", " "], maxDiffLinesForDescWarning: -10, customVagueWords: Array.from({ length: 70 }, (_, index) => `word${index}`) });
      expect(updated.disabledRules).toEqual(["msg-empty"]);
      expect(updated.customVagueWords).toHaveLength(60);
      expect(updated.maxDiffLinesForDescWarning).toBe(1);
      expect(getStoredCommitAnalyzerSettings()).toEqual(updated);
      expect(listener).toHaveBeenCalledOnce();
    } finally {
      globalThis.removeEventListener(COMMIT_ANALYZER_SETTINGS_EVENT, listener);
    }
  });
});
