import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addRegexHistory,
  addSnippetHistory,
  clearRegexHistory,
  clearSnippetHistory,
  deleteRegexHistory,
  deleteSnippetHistory,
  formatHistoryTime,
  generateToolboxId,
  getRegexDraft,
  getRegexHistory,
  getSnippetHistory,
  setRegexDraft,
  type RegexHistoryEntry,
} from "@/features/toolbox/toolboxStorage";

const REGEX_KEY = "gitswamp-toolbox-regex-history";
const JSON_KEY = "gitswamp-toolbox-json-history";
const DRAFT_KEY = "gitswamp-toolbox-regex-draft";

function regexEntry(index: number, overrides: Partial<RegexHistoryEntry> = {}): RegexHistoryEntry {
  return {
    id: `regex-${index}`,
    name: `Rule ${index}`,
    pattern: `p${index}`,
    flags: "g",
    at: index,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("generateToolboxId", () => {
  it("uses a generated UUID when crypto supports it", () => {
    const id = generateToolboxId("regex");
    expect(id.startsWith("regex-")).toBe(true);
    expect(id.length).toBeGreaterThan("regex-".length);
  });

  it("falls back to a timestamp based id when randomUUID throws", () => {
    vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
      throw new Error("unavailable");
    });
    const id = generateToolboxId("snip");
    expect(id.startsWith("snip-")).toBe(true);
    expect(id).toMatch(/^snip-[a-z0-9]+-[a-z0-9]+$/);
  });
});

describe("regex history", () => {
  it("returns an empty list for missing or malformed storage", () => {
    expect(getRegexHistory()).toEqual([]);
    localStorage.setItem(REGEX_KEY, "not json");
    expect(getRegexHistory()).toEqual([]);
    localStorage.setItem(REGEX_KEY, JSON.stringify({ nope: true }));
    expect(getRegexHistory()).toEqual([]);
  });

  it("sanitizes incomplete entries", () => {
    localStorage.setItem(REGEX_KEY, JSON.stringify([
      null,
      "text",
      { pattern: "ok" },
      { pattern: "bad-name", name: "", flags: 7, at: "later" },
      { pattern: "named", name: "Named", flags: "gi", at: 5 },
    ]));
    const entries = getRegexHistory();
    expect(entries.map(entry => entry.pattern).sort()).toEqual(["bad-name", "named", "ok"]);
    const unnamed = entries.find(entry => entry.pattern === "bad-name")!;
    expect(unnamed.name).toBe("bad-name");
    expect(unnamed.flags).toBe("");
    expect(typeof unnamed.at).toBe("number");
    expect(entries.find(entry => entry.pattern === "ok")!.name).toBe("ok");
  });

  it("sorts newest first, dedupes and caps at 30 entries", () => {
    addRegexHistory(regexEntry(1));
    addRegexHistory(regexEntry(2));
    addRegexHistory(regexEntry(1, { name: "Updated" }));
    expect(getRegexHistory()).toHaveLength(2);
    expect(getRegexHistory().find(entry => entry.pattern === "p1")).toMatchObject({ name: "Updated" });

    for (let index = 0; index < 40; index += 1) addRegexHistory(regexEntry(100 + index));
    const capped = getRegexHistory();
    expect(capped).toHaveLength(30);
    expect(capped[0].pattern).toBe("p139");
    expect(capped.at(-1)!.pattern).toBe("p110");
  });

  it("deletes and clears entries", () => {
    addRegexHistory(regexEntry(1));
    addRegexHistory(regexEntry(2));
    const remaining = deleteRegexHistory("regex-1");
    expect(remaining.map(entry => entry.id)).toEqual(["regex-2"]);
    expect(getRegexHistory().map(entry => entry.id)).toEqual(["regex-2"]);
    expect(deleteRegexHistory("missing")).toHaveLength(1);
    expect(clearRegexHistory()).toEqual([]);
    expect(JSON.parse(localStorage.getItem(REGEX_KEY)!)).toEqual([]);
  });
});

describe("snippet history", () => {
  it("returns an empty list for unreadable storage", () => {
    expect(getSnippetHistory("json")).toEqual([]);
    localStorage.setItem(JSON_KEY, "{");
    expect(getSnippetHistory("json")).toEqual([]);
  });

  it("sanitizes, dedupes by text and caps entries", () => {
    localStorage.setItem(JSON_KEY, JSON.stringify([
      null,
      42,
      { text: "hello" },
      { text: "", label: "empty text but valid" },
      { text: "named", label: "Named", id: "", at: 9 },
    ]));
    const entries = getSnippetHistory("json");
    expect(entries.map(entry => entry.text).sort()).toEqual(["", "hello", "named"]);
    expect(entries.find(entry => entry.text === "hello")!.label).toBe("hello");
    expect(entries.find(entry => entry.text === "named")!.id).toMatch(/^snip-/);

    addSnippetHistory("json", { id: "a", label: "A", text: "same", at: 1 });
    addSnippetHistory("json", { id: "b", label: "B", text: "same", at: 2 });
    const same = getSnippetHistory("json").filter(entry => entry.text === "same");
    expect(same).toHaveLength(1);
    expect(same[0].label).toBe("B");

    for (let index = 0; index < 35; index += 1) {
      addSnippetHistory("json", { id: `id-${index}`, label: `L${index}`, text: `text-${index}`, at: index });
    }
    expect(getSnippetHistory("json")).toHaveLength(30);
  });

  it("deletes and clears a tool history without touching other tools", () => {
    addSnippetHistory("json", { id: "j1", label: "J", text: "json", at: 1 });
    addSnippetHistory("json", { id: "j2", label: "J2", text: "json2", at: 2 });
    addSnippetHistory("url", { id: "u1", label: "U", text: "url", at: 3 });
    expect(deleteSnippetHistory("json", "j1").map(entry => entry.id)).toEqual(["j2"]);
    expect(deleteSnippetHistory("json", "missing")).toHaveLength(1);
    expect(clearSnippetHistory("json")).toEqual([]);
    expect(getSnippetHistory("url").map(entry => entry.id)).toEqual(["u1"]);
  });
});

describe("formatHistoryTime", () => {
  it("formats the timestamp for display", () => {
    expect(typeof formatHistoryTime(1_700_000_000_000)).toBe("string");
    expect(formatHistoryTime(1_700_000_000_000).length).toBeGreaterThan(0);
  });
});

describe("regex draft", () => {
  it("round-trips a draft value", () => {
    expect(getRegexDraft()).toBeNull();
    setRegexDraft({ pattern: "x", flags: "g" });
    expect(getRegexDraft<{ pattern: string }>()).toEqual({ pattern: "x", flags: "g" });
  });

  it("returns null for malformed draft JSON", () => {
    localStorage.setItem(DRAFT_KEY, "broken");
    expect(getRegexDraft()).toBeNull();
  });

  it("swallows storage write failures", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => setRegexDraft({ ok: true })).not.toThrow();
    expect(() => addRegexHistory(regexEntry(1))).not.toThrow();
    expect(() => addSnippetHistory("json", { id: "x", label: "x", text: "x", at: 1 })).not.toThrow();
    setItem.mockRestore();
  });

  it("swallows storage read failures", () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(getRegexHistory()).toEqual([]);
    expect(getSnippetHistory("json")).toEqual([]);
    expect(getRegexDraft()).toBeNull();
    getItem.mockRestore();
  });
});
