import { describe, expect, it } from "vitest";
import { buildRegex, createRule, testRegex, type RegexRule, type RegexRuleKind } from "@/features/toolbox/regexBuilder";
import { buildGitRpgProfile, gitRpgProfileDetailLines, summarizeCommitFilesForRpg } from "@/features/repository/rpg/gitRpgProfiler";
import type { CommitInfo } from "@/types";

const options = { wholeMatch: true, caseInsensitive: false, multiline: false, global: false };
const rule = (kind: RegexRuleKind, value = "", override?: Partial<RegexRule>) => ({
  ...createRule(kind, kind), value, ...override,
});

describe("Regex Builder", () => {
  it.each([
    ["contains", "1.2?", "1.2?", "1x2x"], ["equals", "a*b", "a*b", "aaaab"],
    ["oneOf", "open, in review\nclosed", "in review", "review"],
    ["either", "cat\n dog", "dog", "dogs"],
    ["digit", "", "7", "seven"], ["letter", "", "A", "7"],
    ["wordChar", "", "_", "."], ["anyChar", "", "!", "\n"],
    ["whitespace", "", "\t", "_"],
    ["group", "[done]", "[done]", "done"],
    ["custom", "[a-z]+", "word", "4"],
  ] as const)("builds a %s rule and distinguishes a nonmatch", (kind, value, matches, fails) => {
    const result = buildRegex([rule(kind, value)], options);
    expect(result.error).toBeNull();
    expect(result.explanation).toHaveLength(2);
    expect(testRegex(result.pattern, result.flags, matches).matches[0].text).toBe(matches);
    expect(testRegex(result.pattern, result.flags, fails).matches).toEqual([]);
  });

  it.each([
    ["optional", "", "44"], ["oneOrMore", "444", ""], ["zeroOrMore", "", "x"],
    ["between", "44", "4"], ["atLeast", "4444", "4"],
  ] as const)("handles the %s quantifier on exactly the preceding rule", (kind, matches, fails) => {
    const result = buildRegex([rule("digit"), rule(kind, "", { min: 2, max: 3 })], options);
    expect(testRegex(result.pattern, result.flags, matches).matches).toHaveLength(1);
    expect(testRegex(result.pattern, result.flags, fails).matches).toEqual([]);
  });

  it("compiles anchors, case and multiline flags, preserving result offsets and capture groups", () => {
    const result = buildRegex([rule("startsWith", "id="), rule("group", "test"), rule("endsWith", "!")],
      { ...options, caseInsensitive: true, multiline: true, global: true });
    expect(result.flags).toBe("gim");
    expect(testRegex(result.pattern, result.flags, "not this\nID=TEST!\nid=test!\n").matches).toEqual([
      { index: 9, text: "ID=TEST!", groups: ["TEST"] },
      { index: 18, text: "id=test!", groups: ["test"] },
    ]);
  });

  it("ignores disabled rules, explains missing repetition targets and rejects invalid custom regexes", () => {
    expect(buildRegex([rule("contains", "ignored", { enabled: false })], options).pattern).toBe("");
    expect(buildRegex([rule("between")], options).explanation.join(" ")).toContain("no previous step");
    expect(buildRegex([rule("custom", "[")], options).error).not.toBeNull();
    expect(testRegex("[", "", "text").error).not.toBeNull();
    expect(testRegex("(?=a)", "", "aa").matches.map(item => item.index)).toEqual([0, 1]);
  });
});

describe("Repository activity rollup", () => {
  it("counts per-file change metrics and rolls them up without treating missing stats as zero-sized edits", () => {
    const makeFile = (path: string, additions: number, deletions: number) => ({ path, additions, deletions, status: "modified" });
    const stats = summarizeCommitFilesForRpg([
      makeFile("docs/guide.md", 10, 1), makeFile("tests/api.spec.ts", 4, 3), makeFile("package-lock.json", 80, 82),
      makeFile("src\\view\\App.vue", 2, 5), makeFile(".github/workflows/test.yml", 8, 1),
    ]);
    expect(stats).toMatchObject({ additions: 104, deletions: 92, filesChanged: 5, docsFiles: 1, testFiles: 1, lockFiles: 1 });
    const c = (sha: string, author_name: string, message: string, parent_shas: string[] = []): CommitInfo => ({
      sha, short_sha: sha, author_name, author_email: "", message, parent_shas,
      timestamp: new Date(2025, 1, 1, 23).getTime() / 1000, refs: [], time_ago: "",
    });
    const profile = buildGitRpgProfile({
      repoPath: "/work/activity",
      commits: [c("b", "Ana", "Merge topic", ["a", "x"]), c("a", "Ana", "fix(ui): Update chart"), c("x", "Ivo", "docs: Add guide")],
      statsBySha: new Map([["a", stats]]),
    });
    expect(profile).toMatchObject({ repoPath: "/work/activity", scannedCommits: 3, scannedStatCommits: 1 });
    expect(profile.authorProfiles[0]).toMatchObject({ author: "Ana", commits: 2, statCommits: 1, additions: 104, deletions: 92 });
    expect(gitRpgProfileDetailLines(profile).join("\n")).toContain("Ana:");
    expect(gitRpgProfileDetailLines(null).join("\n")).toContain("warming up");
  });
});
