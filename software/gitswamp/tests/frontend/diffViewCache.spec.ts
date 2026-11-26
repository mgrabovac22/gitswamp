import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileDiff } from "@/types";
import {
  clearDiffViewerCaches, getCachedDiffText, getCachedStructuredDiff, pruneDiffViewerCaches,
  setCachedDiffText, setCachedStructuredDiff,
} from "@/shared/config/diffViewCache";

const diff = (path: string): FileDiff => ({ path, old_path: null, status: "modified", hunks: [], is_binary: false });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  clearDiffViewerCaches();
});

afterEach(() => {
  clearDiffViewerCaches();
  vi.useRealTimers();
});

describe("Diff memory cache", () => {
  it("returns a cache miss without synthesizing empty content", () => {
    expect(getCachedDiffText("missing")).toBeNull();
    expect(getCachedStructuredDiff("missing")).toBeNull();
    setCachedDiffText("empty", "");
    expect(getCachedDiffText("empty")).toBe("");
  });

  it("expires structured diffs and file contents at their own TTLs", () => {
    setCachedDiffText("a", "text");
    setCachedStructuredDiff("a", diff("a"), 4);
    vi.setSystemTime(21_999);
    expect(getCachedStructuredDiff("a")).toEqual(diff("a"));
    vi.setSystemTime(22_000);
    pruneDiffViewerCaches();
    expect(getCachedStructuredDiff("a")).toBeNull();
    expect(getCachedDiffText("a")).toBe("text");
    vi.setSystemTime(25_000);
    expect(getCachedDiffText("a")).toBeNull();
  });

  it("uses recent reads when choosing which text entry to evict", () => {
    for (let index = 0; index < 6; index++) {
      vi.setSystemTime(index);
      setCachedDiffText(`file-${index}`, `contents ${index}`);
    }
    vi.setSystemTime(7);
    expect(getCachedDiffText("file-0")).toBe("contents 0");
    vi.setSystemTime(8);
    setCachedDiffText("new", "new contents");
    expect(getCachedDiffText("file-0")).toBe("contents 0");
    expect(getCachedDiffText("file-1")).toBeNull();
  });

  it("bounds the number of structured diffs independently of the text cache", () => {
    setCachedDiffText("file-0", "text");
    for (let index = 0; index < 5; index++) {
      vi.setSystemTime(index);
      const path = `file-${index}`;
      setCachedStructuredDiff(path, diff(path), 10);
    }
    expect(getCachedStructuredDiff("file-0")).toBeNull();
    expect(getCachedStructuredDiff("file-4")).toEqual(diff("file-4"));
    expect(getCachedDiffText("file-0")).toBe("text");
  });

  it("does not replace valid entries with oversized payloads", () => {
    setCachedDiffText("a", "existing");
    setCachedStructuredDiff("a", diff("existing"), 1);
    setCachedDiffText("a", "x".repeat(260_001));
    setCachedStructuredDiff("a", diff("too big"), 170_001);
    expect(getCachedDiffText("a")).toBe("existing");
    expect(getCachedStructuredDiff("a")?.path).toBe("existing");
  });

  it("accounts for replacement sizes and evicts when the byte estimate exceeds budget", () => {
    const text = "a".repeat(260_000);
    setCachedDiffText("a", text);
    vi.setSystemTime(1);
    setCachedDiffText("b", text);
    vi.setSystemTime(2);
    setCachedDiffText("a", "small replacement");
    vi.setSystemTime(3);
    expect(getCachedDiffText("b")).toHaveLength(260_000);
    vi.setSystemTime(4);
    setCachedDiffText("c", text);
    expect(getCachedDiffText("a")).toBeNull();
    expect(getCachedDiffText("c")).toHaveLength(260_000);
  });

  it("clears both caches and their accounting when the repository view is reset", () => {
    setCachedDiffText("a", "a");
    setCachedStructuredDiff("a", diff("a"), 170_000);
    clearDiffViewerCaches();
    expect(getCachedDiffText("a")).toBeNull();
    expect(getCachedStructuredDiff("a")).toBeNull();
    setCachedStructuredDiff("b", diff("b"), 170_000);
    setCachedStructuredDiff("c", diff("c"), 170_000);
    expect(getCachedStructuredDiff("b")).not.toBeNull();
    expect(getCachedStructuredDiff("c")).not.toBeNull();
  });
});
