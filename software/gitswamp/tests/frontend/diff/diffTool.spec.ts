import { describe, expect, it } from "vitest";
import { computeLineDiff, diffStats } from "@/features/toolbox/diffTool";

describe("Text comparison", () => {
  it("does not represent an empty input as a blank line", () => {
    expect(computeLineDiff("", "")).toEqual([]);
    expect(diffStats([])).toEqual({ added: 0, removed: 0, unchanged: 0 });
  });

  it.each([
    { left: "", right: "new", expected: { kind: "add", text: "new", leftNo: null, rightNo: 1 } },
    { left: "old", right: "", expected: { kind: "remove", text: "old", leftNo: 1, rightNo: null } },
  ])("uses one-sided line numbers when the other file is empty", ({ left, right, expected }) => {
    expect(computeLineDiff(left, right)).toEqual([expected]);
  });

  it("keeps line numbers aligned when both files contain insertions and removals", () => {
    const lines = computeLineDiff("header\nold\ncommon\nlast", "header\nnew\ncommon\nextra\nlast");

    expect(lines).toEqual([
      { kind: "equal", text: "header", leftNo: 1, rightNo: 1 },
      { kind: "remove", text: "old", leftNo: 2, rightNo: null },
      { kind: "add", text: "new", leftNo: null, rightNo: 2 },
      { kind: "equal", text: "common", leftNo: 3, rightNo: 3 },
      { kind: "add", text: "extra", leftNo: null, rightNo: 4 },
      { kind: "equal", text: "last", leftNo: 4, rightNo: 5 },
    ]);
    expect(diffStats(lines)).toEqual({ added: 2, removed: 1, unchanged: 3 });
  });

  it("normalizes CRLF without concealing whether a final newline was removed", () => {
    const lines = computeLineDiff("first\r\nsecond\r\n", "first\nsecond");
    expect(diffStats(lines)).toEqual({ added: 0, removed: 1, unchanged: 2 });
    expect(lines.at(-1)).toEqual({ kind: "remove", text: "", leftNo: 3, rightNo: null });
  });

  it("keeps case and whitespace differences unless their options are enabled", () => {
    const left = "  Important\tvalue  ";
    const right = "important value";

    for (const options of [{}, { ignoreCase: true }, { ignoreWhitespace: true }]) {
      expect(diffStats(computeLineDiff(left, right, options))).toEqual({ added: 1, removed: 1, unchanged: 0 });
    }
    expect(computeLineDiff(left, right, { ignoreCase: true, ignoreWhitespace: true })).toEqual([
      { kind: "equal", text: left, leftNo: 1, rightNo: 1 },
    ]);
  });

  it("retains both input sequences when a large comparison exceeds the table budget", () => {
    const left = Array.from({ length: 2_001 }, (_, i) => `before ${i}`);
    const right = Array.from({ length: 2_001 }, (_, i) => `after ${i}`);
    const lines = computeLineDiff(left.join("\n"), right.join("\n"));

    expect(diffStats(lines)).toEqual({ added: right.length, removed: left.length, unchanged: 0 });
    expect(lines.filter(line => line.kind === "remove").map(line => line.text)).toEqual(left);
    expect(lines.filter(line => line.kind === "add").map(line => line.text)).toEqual(right);
  });
});
