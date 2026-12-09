import { describe, expect, it } from "vitest";
import {
  parsePickaxeLog,
  parsePickaxePatchSnippets,
} from "@/features/repository/pickaxe/pickaxeSearch";

const RS = "\x1e";
const FS = "\x1f";

function record(header: string[], files: string[] = []): string {
  return [header.join(FS), ...files].join("\n");
}

describe("parsePickaxeLog", () => {
  it("returns no hits for blank output", () => {
    expect(parsePickaxeLog("")).toEqual([]);
    expect(parsePickaxeLog("   \n \x1e  ")).toEqual([]);
  });

  it("parses commits with classified file changes", () => {
    const output = [
      record(
        ["abc123def456", "abc123de", "Ada", "1700000000", "2023-11-14", "Fix login"],
        [
          "A\tsrc/new.ts",
          "D\tsrc/old.ts",
          "M\tsrc/mod.ts",
          "T\tsrc/link",
          "X\tsrc/weird.ts",
        ],
      ),
    ].join(RS);

    const hits = parsePickaxeLog(output);
    expect(hits).toHaveLength(1);
    const [hit] = hits;
    expect(hit).toMatchObject({
      sha: "abc123def456",
      shortSha: "abc123de",
      author: "Ada",
      timestamp: 1700000000,
      date: "2023-11-14",
      subject: "Fix login",
    });
    expect(hit!.files).toEqual([
      { path: "src/new.ts", status: "A", kind: "added" },
      { path: "src/old.ts", status: "D", kind: "deleted" },
      { path: "src/mod.ts", status: "M", kind: "modified" },
      { path: "src/link", status: "T", kind: "typechange" },
      { path: "src/weird.ts", status: "X", kind: "unknown" },
    ]);
  });

  it("parses renamed and copied files", () => {
    const output = [
      record(
        ["sha", "short", "Author", "1", "date", "Subject"],
        ["R100\told/name.ts\tnew/name.ts", "C75\tsource.ts\tcopy.ts"],
      ),
      record(["second", "sec", "Bob", "2", "date", "Another"]),
    ].join(RS);

    const [first] = parsePickaxeLog(output);
    expect(first!.files).toEqual([
      { path: "new/name.ts", oldPath: "old/name.ts", status: "R100", kind: "renamed" },
      { path: "copy.ts", oldPath: "source.ts", status: "C75", kind: "copied" },
    ]);
  });

  it("decodes quoted git paths including invalid JSON falls back", () => {
    const output = record(
      ["sha", "short", "Author", "0", "date", "Subject"],
      [
        `M\t"src/with space.ts"`,
        `M\t"src/broken\\path.ts"`,
      ],
    );
    const [hit] = parsePickaxeLog(output);
    expect(hit!.files[0]!.path).toBe("src/with space.ts");
    // Invalid JSON is unquoted and unescaped by the fallback path.
    expect(hit!.files[1]!.path).toContain("src/");
  });

  it("supplies fallbacks for missing header fields", () => {
    const output = record(["onlysha"]);
    const [hit] = parsePickaxeLog(output);
    expect(hit).toEqual({
      sha: "onlysha",
      shortSha: "onlysha",
      author: "Unknown",
      timestamp: 0,
      date: "",
      subject: "(no subject)",
      files: [],
    });
  });

  it("skips malformed file lines and empty records", () => {
    const output = [
      record(["sha", "short", "Author", "0", "date", "Subject"], ["nopath", "M\t"]),
      "",
    ].join(RS);
    const hits = parsePickaxeLog(output);
    expect(hits).toHaveLength(1);
    expect(hits[0]!.files).toEqual([]);
  });
});

describe("parsePickaxePatchSnippets", () => {
  const patch = [
    "diff --git a/src/app.ts b/src/app.ts",
    "index 111..222 100644",
    "--- a/src/app.ts",
    "+++ b/src/app.ts",
    "@@ -10,3 +10,4 @@",
    " const before = 1;",
    "+const needle = 42;",
    "-const oldNeedle = 1;",
    " const after = 2;",
    "+const other = 3;",
  ].join("\n");

  it("returns nothing for an empty query", () => {
    expect(parsePickaxePatchSnippets(patch, "")).toEqual([]);
  });

  it("collects added and deleted matches with line numbers", () => {
    const snippets = parsePickaxePatchSnippets(patch, "needle", false);
    expect(snippets).toEqual([
      {
        id: "src/app.ts:11:add:0",
        file: "src/app.ts",
        newLine: 11,
        kind: "added",
        text: "const needle = 42;",
      },
      {
        id: "src/app.ts:11:del:1",
        file: "src/app.ts",
        oldLine: 11,
        kind: "deleted",
        text: "const oldNeedle = 1;",
      },
    ]);
  });

  it("matches a case-sensitive added line starting after a context line", () => {
    const snippets = parsePickaxePatchSnippets(patch, "needle");
    expect(snippets).toEqual([{
      id: "src/app.ts:11:add:0",
      file: "src/app.ts",
      newLine: 11,
      kind: "added",
      text: "const needle = 42;",
    }]);
  });

  it("finds context lines and honours case sensitivity", () => {
    const caseSensitive = parsePickaxePatchSnippets(patch, "NEEDLE", true);
    expect(caseSensitive).toEqual([]);
    const insensitive = parsePickaxePatchSnippets(patch, "NEEDLE", false);
    expect(insensitive).toHaveLength(2);
  });

  it("tracks context line numbers and returns context matches", () => {
    const contextPatch = [
      "diff --git a/file.txt b/file.txt",
      "@@ -1,2 +1,2 @@",
      " hello world",
      " unchanged line",
    ].join("\n");
    const snippets = parsePickaxePatchSnippets(contextPatch, "hello");
    expect(snippets).toEqual([{
      id: "file.txt:1:1:ctx:0",
      file: "file.txt",
      oldLine: 1,
      newLine: 1,
      kind: "context",
      text: "hello world",
    }]);
  });

  it("stops at the max line limit", () => {
    const snippets = parsePickaxePatchSnippets(patch, "const", true, 1);
    expect(snippets).toHaveLength(1);
  });

  it("ignores content before a hunk and without a known file", () => {
    const stray = [
      "+needle before hunk",
      "diff --git malformed",
      "@@ -1 +1 @@",
      "+needle with file",
    ].join("\n");
    expect(parsePickaxePatchSnippets(stray, "needle")).toEqual([]);
  });

  it("does not treat +++ or --- patch markers as content", () => {
    const markers = [
      "diff --git a/a.ts b/a.ts",
      "@@ -1 +1 @@",
      "+++ b/a.ts",
      "--- a/a.ts",
      "+needle",
    ].join("\n");
    const snippets = parsePickaxePatchSnippets(markers, "needle");
    expect(snippets).toHaveLength(1);
    expect(snippets[0]).toMatchObject({ kind: "added", text: "needle" });
  });
});
