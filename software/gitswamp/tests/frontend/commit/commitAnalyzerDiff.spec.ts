import { describe, expect, it } from "vitest";
import {
  buildDiffSummaryFromPaths,
  inferScopeFromPaths,
  normalizeDiffSummary,
  parseDiff,
} from "@/domain/analyzer/commitAnalyzerDiff";

describe("commitAnalyzerDiff", () => {
  it("returns an empty summary for blank diffs", () => {
    const empty = parseDiff("");
    expect(empty).toEqual({
      totalLinesAdded: 0,
      totalLinesRemoved: 0,
      filesChanged: 0,
      fileTypes: [],
      hasTestChanges: false,
      hasMigrationChanges: false,
      inferredScope: "general",
    });
    expect(parseDiff("   \n  ")).toEqual(empty);
    expect(parseDiff("")).not.toBe(parseDiff(""));
  });

  it("parses file paths and hunk line counts", () => {
    const diff = [
      "diff --git a/src/ui/Button.vue b/src/ui/Button.vue",
      "--- a/src/ui/Button.vue",
      "+++ b/src/ui/Button.vue",
      "@@ -1,2 +1,3 @@",
      " context",
      "+added one",
      "+added two",
      "-removed one",
      "diff --git a/db/migrate.sql b/db/migrate.sql",
      "@@ -0,0 +1,1 @@",
      "+create table",
      "",
    ].join("\n");
    const summary = parseDiff(diff);
    expect(summary.totalLinesAdded).toBe(3);
    expect(summary.totalLinesRemoved).toBe(1);
    expect(summary.filesChanged).toBe(2);
    expect(summary.fileTypes).toEqual([".sql", ".vue"]);
    expect(summary.hasMigrationChanges).toBe(true);
    expect(summary.hasTestChanges).toBe(false);
  });

  it("ignores lines outside hunks and non diff headers", () => {
    const diff = [
      "random preamble",
      "+++ should be ignored",
      "diff --git malformed header",
      "@@ -1 +1 @@",
      "+counted",
      "after hunk",
      "+not counted",
    ].join("\n");
    const summary = parseDiff(diff);
    expect(summary.totalLinesAdded).toBe(2);
    expect(summary.filesChanged).toBe(0);
  });

  it("builds summaries from mixed path separators, duplicates and casing", () => {
    const summary = buildDiffSummaryFromPaths([
      "src\\Auth\\Login.ts",
      "src/Auth/Login.ts",
      "src/components/Thing.vue",
      "tests/login.spec.ts",
      "src/migrations/0001_init.sql",
      "README.md",
      "   ",
    ]);
    expect(summary.filesChanged).toBe(5);
    expect(summary.fileTypes).toEqual([".md", ".sql", ".ts", ".vue"]);
    expect(summary.hasTestChanges).toBe(true);
    expect(summary.hasMigrationChanges).toBe(true);
    expect(summary.inferredScope).toBe("auth");
  });

  it("respects seed values when building from paths", () => {
    const summary = buildDiffSummaryFromPaths(["src/ui/a.ts"], {
      totalLinesAdded: 7,
      totalLinesRemoved: 3,
      filesChanged: 42,
    });
    expect(summary).toMatchObject({
      totalLinesAdded: 7,
      totalLinesRemoved: 3,
      filesChanged: 42,
    });
  });

  it("treats test and migration folder variants as special", () => {
    expect(buildDiffSummaryFromPaths(["pkg/test/a.ts"]).hasTestChanges).toBe(true);
    expect(buildDiffSummaryFromPaths(["pkg/tests/a.ts"]).hasTestChanges).toBe(true);
    expect(buildDiffSummaryFromPaths(["pkg/a.test.ts"]).hasTestChanges).toBe(true);
    expect(buildDiffSummaryFromPaths(["pkg/a.spec.ts"]).hasTestChanges).toBe(true);
    expect(buildDiffSummaryFromPaths(["pkg/migration/a.ts"]).hasMigrationChanges).toBe(true);
    expect(buildDiffSummaryFromPaths(["pkg/migrations/a.ts"]).hasMigrationChanges).toBe(true);
    expect(buildDiffSummaryFromPaths(["pkg/migrate.ts"]).hasMigrationChanges).toBe(true);
  });

  it("normalizes optional summaries", () => {
    expect(normalizeDiffSummary()).toEqual({
      totalLinesAdded: 0,
      totalLinesRemoved: 0,
      filesChanged: 0,
      fileTypes: [],
      hasTestChanges: false,
      hasMigrationChanges: false,
      inferredScope: "general",
    });
    const normalized = normalizeDiffSummary({
      totalLinesAdded: 2,
      fileTypes: [".ts", ".ts", ".css"],
      inferredScope: "  auth  ",
    });
    expect(normalized).toMatchObject({
      totalLinesAdded: 2,
      totalLinesRemoved: 0,
      filesChanged: 0,
      fileTypes: [".css", ".ts"],
      hasTestChanges: false,
      hasMigrationChanges: false,
      inferredScope: "auth",
    });
    expect(normalizeDiffSummary({ inferredScope: "   " }).inferredScope).toBe("general");
  });

  it("infers scopes from path conventions", () => {
    expect(inferScopeFromPaths([])).toBe("general");
    expect(inferScopeFromPaths(["unknown/file.xyz"])).toBe("general");
    expect(inferScopeFromPaths(["src/auth/login.ts"])).toBe("auth");
    expect(inferScopeFromPaths(["src/api/handler.ts"])).toBe("api");
    expect(inferScopeFromPaths(["src/routes/handler.ts"])).toBe("api");
    expect(inferScopeFromPaths(["src/controllers/handler.ts"])).toBe("api");
    expect(inferScopeFromPaths(["src/ui/button.ts"])).toBe("ui");
    expect(inferScopeFromPaths(["src/view/button.ts"])).toBe("ui");
    expect(inferScopeFromPaths(["src/components/button.ts"])).toBe("ui");
    expect(inferScopeFromPaths(["src/styles/app.css"])).toBe("style");
    expect(inferScopeFromPaths(["src/app.scss"])).toBe("style");
    expect(inferScopeFromPaths(["docs/readme.md"])).toBe("docs");
    expect(inferScopeFromPaths(["README.md"])).toBe("docs");
    expect(inferScopeFromPaths(["src/db/schema.sql"])).toBe("data");
    expect(inferScopeFromPaths(["migrations/0001_init.sql"])).toBe("data");
    expect(inferScopeFromPaths(["tests/a.spec.ts"])).toBe("tests");
  });

  it("picks the most frequent scope", () => {
    expect(inferScopeFromPaths([
      "src/ui/a.ts",
      "src/ui/b.ts",
      "src/auth/c.ts",
    ])).toBe("ui");
    expect(inferScopeFromPaths([
      "src/auth/a.ts",
      "src/api/a.ts",
      "src/api/b.ts",
      "src/ui/a.ts",
    ])).toBe("api");
  });
});
