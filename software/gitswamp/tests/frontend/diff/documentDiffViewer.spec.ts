import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import DocumentDiffViewer from "@/shared/ui/DocumentDiffViewer.vue";
import type { BinaryDiffInfo, DocumentDiff, DocumentDiffRow, DocumentSideInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);

const side = (overrides: Partial<DocumentSideInfo> = {}): DocumentSideInfo => ({
  exists: true,
  size: 2048,
  pages: null,
  lines: 3,
  truncated: false,
  error: null,
  ...overrides,
});

const same = (line: number, text: string, newLine = line): DocumentDiffRow => ({
  kind: "same",
  old_line: line,
  new_line: newLine,
  text,
});

function documentDiff(overrides: Partial<DocumentDiff> = {}): DocumentDiff {
  return {
    format: "Word",
    old: side(),
    new: side({ size: 3 * 1024 * 1024, pages: 2 }),
    rows: [
      same(1, "Title"),
      {
        kind: "modified",
        old_line: 2,
        new_line: 2,
        old_segments: [{ text: "The ", changed: false }, { text: "quick", changed: true }],
        new_segments: [{ text: "The ", changed: false }, { text: "slow", changed: true }],
      },
      { kind: "removed", old_line: 3, new_line: null, text: "Gone paragraph" },
      { kind: "added", old_line: null, new_line: 3, text: "Fresh paragraph" },
    ],
    added: 1,
    removed: 1,
    modified: 1,
    rows_truncated: false,
    ...overrides,
  };
}

const info = (id = "a"): BinaryDiffInfo => ({
  old: { exists: true, size: 10, id: `old-${id}` },
  new: { exists: true, size: 12, id: `new-${id}` },
});

function respond(compared: DocumentDiff | (() => DocumentDiff | Promise<DocumentDiff>), version: () => BinaryDiffInfo = () => info()) {
  ipc.mockImplementation(async (command) => {
    if (command === "get_binary_diff_info") return version();
    if (command === "get_document_diff") return typeof compared === "function" ? compared() : compared;
    return null;
  });
}

async function mountViewer(props: Record<string, unknown> = {}) {
  const wrapper = mount(DocumentDiffViewer, {
    props: { repoPath: "/repo", filePath: "docs/Plan.docx", oldPath: null, commitSha: null, staged: false, ...props },
  });
  await flushPromises();
  return wrapper;
}

function documentCalls() {
  return ipc.mock.calls.filter(([command]) => command === "get_document_diff");
}

beforeEach(() => {
  ipc.mockReset();
});

enableAutoUnmount(afterEach);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DocumentDiffViewer", () => {
  it("shows the readable text side by side with word changes marked", async () => {
    respond(documentDiff());
    const wrapper = await mountViewer({ oldPath: "docs/Old plan.docx", commitSha: "abc", staged: true });

    expect(ipc).toHaveBeenCalledWith("get_document_diff", {
      path: "/repo",
      filePath: "docs/Plan.docx",
      oldPath: "docs/Old plan.docx",
      sha: "abc",
      staged: true,
    });
    expect(wrapper.find(".document-diff-name").text()).toBe("Plan.docx");
    expect(wrapper.find(".document-diff-kind").text()).toBe("Word");
    expect(wrapper.text()).toContain("Previous: 2.0 KB");
    expect(wrapper.text()).toContain("Current: 3.0 MB · 2 pages");
    expect(wrapper.find(".document-diff-stat--added").text()).toBe("+1");
    expect(wrapper.find(".document-diff-stat--removed").text()).toBe("−1");
    expect(wrapper.find(".document-diff-stat--modified").text()).toBe("~1");

    const rows = wrapper.findAll(".document-diff-row");
    expect(rows).toHaveLength(4);
    expect(rows[0].classes()).toContain("document-diff-row--same");
    expect(rows[0].findAll(".document-diff-cell").map(cell => cell.text())).toEqual(["Title", "Title"]);
    expect(rows[1].find(".document-diff-word--removed").text()).toBe("quick");
    expect(rows[1].find(".document-diff-word--added").text()).toBe("slow");
    expect(rows[2].find(".document-diff-cell--new").classes()).toContain("document-diff-cell--empty");
    expect(rows[2].find(".document-diff-cell--old").text()).toBe("Gone paragraph");
    expect(rows[3].find(".document-diff-cell--old").classes()).toContain("document-diff-cell--empty");
    expect(rows[3].find(".document-diff-cell--new").text()).toBe("Fresh paragraph");
    expect(wrapper.find(".document-diff-columns").text()).toContain("Previous");
  });

  it("switches to the inline layout with signs and two lines per changed paragraph", async () => {
    respond(documentDiff());
    const wrapper = await mountViewer();
    const inline = wrapper.findAll(".document-diff-mode").find(button => button.text() === "Inline")!;
    await inline.trigger("click");

    expect(inline.attributes("aria-pressed")).toBe("true");
    expect(wrapper.find(".document-diff-columns").exists()).toBe(false);
    const lines = wrapper.findAll(".document-diff-line-row");
    expect(lines.map(line => line.find(".document-diff-sign").text())).toEqual(["", "−", "+", "−", "+"]);
    expect(lines[1].find(".document-diff-word--removed").text()).toBe("quick");
    expect(lines[2].find(".document-diff-word--added").text()).toBe("slow");
    expect(lines[3].text()).toContain("Gone paragraph");
    expect(lines[4].text()).toContain("Fresh paragraph");
  });

  it("folds long unchanged stretches and expands them on request", async () => {
    const rows: DocumentDiffRow[] = [];
    for (let line = 1; line <= 12; line += 1) rows.push(same(line, `Paragraph ${line}`));
    rows.push({ kind: "added", old_line: null, new_line: 13, text: "New ending" });
    respond(documentDiff({ rows, added: 1, removed: 0, modified: 0 }));
    const wrapper = await mountViewer();

    const fold = wrapper.find(".document-diff-fold");
    expect(fold.text()).toBe("Show 9 unchanged paragraphs");
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(4);

    await fold.trigger("click");
    expect(wrapper.find(".document-diff-fold").exists()).toBe(false);
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(13);
  });

  it("toggles between changes only and the whole document", async () => {
    const rows: DocumentDiffRow[] = [{ kind: "removed", old_line: 1, new_line: null, text: "Old intro" }];
    for (let line = 2; line <= 10; line += 1) rows.push(same(line, `Body ${line}`, line - 1));
    respond(documentDiff({ rows, added: 0, removed: 1, modified: 0 }));
    const wrapper = await mountViewer();

    const toggle = wrapper.find(".document-diff-toggle");
    expect(toggle.text()).toBe("Whole document");
    expect(toggle.attributes("aria-pressed")).toBe("false");
    expect(wrapper.find(".document-diff-fold").text()).toBe("Show 6 unchanged paragraphs");

    await toggle.trigger("click");
    expect(toggle.text()).toBe("Changes only");
    expect(toggle.attributes("aria-pressed")).toBe("true");
    expect(wrapper.find(".document-diff-fold").exists()).toBe(false);
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(10);
  });

  it("keeps a single unchanged paragraph between changes instead of folding it", async () => {
    const rows: DocumentDiffRow[] = [{ kind: "added", old_line: null, new_line: 1, text: "A" }];
    for (let line = 1; line <= 7; line += 1) rows.push(same(line, `Middle ${line}`, line + 1));
    rows.push({ kind: "added", old_line: null, new_line: 9, text: "B" });
    respond(documentDiff({ rows, added: 2, removed: 0, modified: 0 }));
    const wrapper = await mountViewer();
    expect(wrapper.find(".document-diff-fold").exists()).toBe(false);
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(9);
  });

  it("explains identical text, missing text, errors and truncation", async () => {
    respond(documentDiff({ rows: [same(1, "Same")], added: 0, removed: 0, modified: 0 }));
    let wrapper = await mountViewer();
    expect(wrapper.text()).toContain("The text is the same in both versions");
    expect(wrapper.find(".document-diff-toggle").attributes("disabled")).toBeDefined();
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(1);
    wrapper.unmount();

    respond(documentDiff({
      format: "PDF",
      old: side({ lines: 0, pages: 1 }),
      new: side({ lines: 0, pages: 1 }),
      rows: [],
      added: 0,
      removed: 0,
      modified: 0,
    }));
    wrapper = await mountViewer({ filePath: "scan.pdf" });
    expect(wrapper.text()).toContain("No selectable text was found");
    expect(wrapper.text()).toContain("There is no text to compare.");
    expect(wrapper.text()).toContain("1 page");
    wrapper.unmount();

    respond(documentDiff({
      old: side({ exists: false, size: 0, lines: 0 }),
      new: side({ error: "This document is password protected.", lines: 0 }),
      rows: [],
      added: 0,
      removed: 0,
      modified: 0,
    }));
    wrapper = await mountViewer();
    expect(wrapper.find(".document-diff-notice--warning").text()).toBe("Current version: This document is password protected.");
    expect(wrapper.text()).toContain("Previous: —");
    expect(wrapper.text()).not.toContain("No selectable text");
    wrapper.unmount();

    respond(documentDiff({ old: side({ truncated: true }), rows_truncated: true }));
    wrapper = await mountViewer();
    expect(wrapper.text()).toContain("Previous version: only the first 1 MB of text is shown.");
    expect(wrapper.text()).toContain("Long comparison: the first 4 paragraphs are shown.");
  });

  it("labels missing sides in the split header", async () => {
    respond(documentDiff({ old: side({ exists: false, size: 0 }), rows: [{ kind: "added", old_line: null, new_line: 1, text: "Only new" }] }));
    const wrapper = await mountViewer();
    expect(wrapper.find(".document-diff-columns").text()).toContain("Previous (missing)");
    expect(wrapper.text()).toContain("Previous: —");
  });

  it("renders long documents in steps", async () => {
    const rows: DocumentDiffRow[] = [];
    for (let line = 1; line <= 650; line += 1) rows.push({ kind: "added", old_line: null, new_line: line, text: `Line ${line}` });
    respond(documentDiff({ rows, added: 650, removed: 0, modified: 0 }));
    const wrapper = await mountViewer();
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(300);
    const more = wrapper.find(".document-diff-more button");
    expect(more.text()).toBe("Show more (350 left)");
    await more.trigger("click");
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(600);
    await wrapper.find(".document-diff-more button").trigger("click");
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(650);
    expect(wrapper.find(".document-diff-more").exists()).toBe(false);
  });

  it("loads more rows when the end of the list scrolls into view", async () => {
    const observed: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
    const disconnect = vi.fn();
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: (entries: Array<{ isIntersecting: boolean }>) => void) {
        observed.push(callback);
      }
      observe() {}
      disconnect = disconnect;
    });
    const rows: DocumentDiffRow[] = [];
    for (let line = 1; line <= 400; line += 1) rows.push({ kind: "added", old_line: null, new_line: line, text: `Line ${line}` });
    respond(documentDiff({ rows, added: 400, removed: 0, modified: 0 }));
    const wrapper = await mountViewer();

    expect(observed).toHaveLength(1);
    observed[0]([{ isIntersecting: false }]);
    await flushPromises();
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(300);
    observed[0]([{ isIntersecting: true }]);
    await flushPromises();
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(400);
    expect(disconnect).toHaveBeenCalled();
  });

  it("shows a loading state, then an error with a working reload", async () => {
    let fail = true;
    respond(() => {
      if (fail) throw new Error("This PDF could not be read: broken");
      return documentDiff();
    });
    const wrapper = mount(DocumentDiffViewer, { props: { repoPath: "/repo", filePath: "a.pdf" } });
    expect(wrapper.text()).toContain("Reading document text…");
    await flushPromises();
    expect(wrapper.find(".document-diff-state--error").text()).toBe("This PDF could not be read: broken");

    fail = false;
    await wrapper.find(".document-diff-reload").trigger("click");
    await flushPromises();
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(4);

    ipc.mockImplementation(async (command) => {
      if (command === "get_document_diff") throw "plain failure";
      return info();
    });
    await wrapper.find(".document-diff-reload").trigger("click");
    await flushPromises();
    expect(wrapper.find(".document-diff-state--error").text()).toBe("plain failure");
  });

  it("re-reads the document on refresh only when a version changed", async () => {
    let version = "a";
    respond(documentDiff(), () => info(version));
    const wrapper = await mountViewer();
    const viewer = wrapper.vm as unknown as { refresh: () => Promise<void> };
    expect(documentCalls()).toHaveLength(1);

    await viewer.refresh();
    await flushPromises();
    expect(documentCalls()).toHaveLength(1);

    version = "b";
    await viewer.refresh();
    await flushPromises();
    expect(documentCalls()).toHaveLength(2);

    ipc.mockImplementation(async () => {
      throw new Error("offline");
    });
    await viewer.refresh();
    await flushPromises();
    expect(wrapper.findAll(".document-diff-row")).toHaveLength(4);
  });

  it("skips refresh checks without a version key and reloads when props change", async () => {
    ipc.mockImplementation(async (command) => {
      if (command === "get_binary_diff_info") throw new Error("no info");
      if (command === "get_document_diff") return documentDiff();
      return null;
    });
    const wrapper = await mountViewer();
    const viewer = wrapper.vm as unknown as { refresh: () => Promise<void> };
    const before = ipc.mock.calls.length;
    await viewer.refresh();
    expect(ipc.mock.calls.length).toBe(before);

    await wrapper.setProps({ filePath: "docs/Other.docx" });
    await flushPromises();
    expect(documentCalls().at(-1)?.[1]).toMatchObject({ filePath: "docs/Other.docx" });
  });

  it("ignores a response that arrives after unmount or after a newer request", async () => {
    let release!: (value: DocumentDiff) => void;
    respond(() => new Promise<DocumentDiff>(resolve => { release = resolve; }));
    const wrapper = mount(DocumentDiffViewer, { props: { repoPath: "/repo", filePath: "a.docx" } });
    await flushPromises();
    const first = release;
    await wrapper.setProps({ filePath: "b.docx" });
    await flushPromises();
    first(documentDiff({ format: "Stale" }));
    release(documentDiff({ format: "Fresh" }));
    await flushPromises();
    expect(wrapper.find(".document-diff-kind").text()).toBe("Fresh");

    respond(() => new Promise<DocumentDiff>(resolve => { release = resolve; }));
    await wrapper.find(".document-diff-reload").trigger("click");
    wrapper.unmount();
    release(documentDiff());
    await flushPromises();
  });
});
