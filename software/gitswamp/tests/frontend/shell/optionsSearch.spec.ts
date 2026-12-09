import { describe, expect, it } from "vitest";
import { searchSettings } from "@/features/shell/optionsSearch";

describe("searchSettings", () => {
  it("returns nothing for empty or whitespace queries", () => {
    expect(searchSettings("")).toEqual([]);
    expect(searchSettings("   ")).toEqual([]);
  });

  it("finds settings by title", () => {
    const results = searchSettings("theme");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]!.title.toLowerCase()).toContain("theme");
    expect(results.every((result) => result.terms.length > 0)).toBe(true);
  });

  it("normalizes diacritics and punctuation", () => {
    expect(searchSettings("velicina slova")[0]!.id).toBe("general-font");
    expect(searchSettings("tajne!!!")[0]!.id).toBe("secrets");
  });

  it("matches aliases and platform names", () => {
    expect(searchSettings("oauth").some((result) => result.id === "github-oauth")).toBe(true);
    expect(searchSettings("atlassian").some((result) => result.id === "bitbucket-token")).toBe(true);
    expect(searchSettings("gitlab").some((result) => result.id === "gitlab-token")).toBe(true);
    expect(searchSettings("gitlab").some((result) => result.id === "gitlab-domain")).toBe(true);
  });

  it("supports fuzzy matching", () => {
    expect(searchSettings("prefernces").length).toBeGreaterThan(0);
    expect(searchSettings("repoisotry").length).toBeGreaterThan(0);
  });

  it("requires every term to match", () => {
    const results = searchSettings("theme dark");
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((result) => result.terms.some((term) => term.includes("theme")))).toBe(true);
    expect(searchSettings("theme zzzznonexistent")).toEqual([]);
  });

  it("caps results at twelve and truncates very long queries", () => {
    expect(searchSettings("a".repeat(200)).length).toBeLessThanOrEqual(12);
    const many = searchSettings("background");
    expect(many.length).toBeLessThanOrEqual(12);
  });

  it("ranks exact titles highest", () => {
    const results = searchSettings("Theme");
    expect(results[0]!.title).toBe("Theme");
  });
});
