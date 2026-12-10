import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import FileDiffViewer from "@/shared/ui/FileDiffViewer.vue";
import { isDocumentFilePath } from "@/shared/config/documentPreview";
import type { DocumentDiff, FileDiff } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/shared/config/code-view/useDiffSyntax", () => ({ useDiffSyntax: () => ({ get: () => undefined }) }));
vi.mock("@/shared/config/diffViewCache", () => ({
  getCachedDiffText: vi.fn(() => null),
  getCachedStructuredDiff: vi.fn(() => null),
  pruneDiffViewerCaches: vi.fn(),
  setCachedDiffText: vi.fn(),
  setCachedStructuredDiff: vi.fn(),
}));
vi.mock("@/shared/notifications/useToast", () => ({
  useToast: () => ({ info: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() }),
}));
vi.mock("@/domain/git/UseGit", async () => {
  const { ref } = await import("vue");
  return { useGit: () => ({ providerTokens: ref({}), githubToken: ref("tok") }) };
});

const ipc = vi.mocked(invoke);

const textDiff = (path: string): FileDiff => ({
  path,
  old_path: null,
  status: "modified",
  is_binary: false,
  hunks: [{
    old_start: 1,
    new_start: 1,
    old_lines: 1,
    new_lines: 1,
    header: "@@ -1 +1 @@",
    lines: [
      { line_type: "deletion", old_line_no: 1, new_line_no: null, content: "{\\rtf1 old}\n" },
      { line_type: "addition", old_line_no: null, new_line_no: 1, content: "{\\rtf1 new}\n" },
    ],
  }],
});

const binaryDiff = (path: string): FileDiff => ({ path, old_path: "docs/Renamed.docx", status: "modified", is_binary: true, hunks: [] });

const documentDiff: DocumentDiff = {
  format: "Word",
  old: { exists: true, size: 100, pages: null, lines: 1, truncated: false, error: null },
  new: { exists: true, size: 120, pages: null, lines: 1, truncated: false, error: null },
  rows: [{
    kind: "modified",
    old_line: 1,
    new_line: 1,
    old_segments: [{ text: "Budget ", changed: false }, { text: "draft", changed: true }],
    new_segments: [{ text: "Budget ", changed: false }, { text: "final", changed: true }],
  }],
  added: 0,
  removed: 0,
  modified: 1,
  rows_truncated: false,
};

let version = "v1";

function mountViewer(filePath: string, props: Record<string, unknown> = {}) {
  return mount(FileDiffViewer, {
    props: { repoPath: "/repo", filePath, staged: false, commitSha: null, ...props },
    global: {
      stubs: {
        teleport: true,
        CodeTextEditor: true,
        DiffLineAction: { template: "<span />", methods: { clear: vi.fn() } },
        BinaryDiffViewer: {
          props: ["filePath"],
          template: `<div class="binary-stub">binary {{ filePath }}</div>`,
          methods: { refresh: vi.fn() },
        },
      },
    },
  });
}

function calls(command: string) {
  return ipc.mock.calls.filter(([name]) => name === command);
}

const button = (wrapper: ReturnType<typeof mountViewer>, title: string) => wrapper.find(`[title="${title}"]`);
const isActive = (wrapper: ReturnType<typeof mountViewer>, title: string) =>
  button(wrapper, title).classes().includes("bg-[var(--primary)]");

beforeEach(() => {
  localStorage.clear();
  version = "v1";
  ipc.mockReset();
  ipc.mockImplementation(async (command, args) => {
    const filePath = String((args as Record<string, unknown> | undefined)?.filePath ?? "");
    if (command === "get_working_diff" || command === "get_commit_diff") {
      return /\.(docx|pdf)$/.test(filePath) ? binaryDiff(filePath) : textDiff(filePath);
    }
    if (command === "get_document_diff") return documentDiff;
    if (command === "get_file_content") return "plain file\n";
    if (command === "get_binary_diff_info") {
      return { old: { exists: true, size: 100, id: "old" }, new: { exists: true, size: 120, id: version } };
    }
    return null;
  });
});

enableAutoUnmount(afterEach);

afterEach(() => {
  vi.useRealTimers();
});

describe("FileDiffViewer documents", () => {
  it("recognises the document extensions it can read", () => {
    for (const path of ["a.pdf", "b.DOCX", "c.docm", "d.dotx", "e.dotm", "f.odt", "g.ott", "dir/h.rtf"]) {
      expect(isDocumentFilePath(path)).toBe(true);
    }
    for (const path of ["a.doc", "b.png", "c.txt", "README", "pdf"]) {
      expect(isDocumentFilePath(path)).toBe(false);
    }
  });

  it("opens Word files as readable text and can switch to the raw diff and back", async () => {
    const wrapper = mountViewer("docs/Budget.docx");
    await vi.waitFor(() => expect(wrapper.find(".document-diff-row").exists()).toBe(true));

    expect(isActive(wrapper, "Readable document comparison")).toBe(true);
    expect(wrapper.find(".document-diff-word--removed").text()).toBe("draft");
    expect(wrapper.find(".document-diff-word--added").text()).toBe("final");
    expect(calls("get_working_diff")).toHaveLength(1);
    expect(calls("get_document_diff").at(-1)?.[1]).toMatchObject({ filePath: "docs/Budget.docx", oldPath: "docs/Renamed.docx" });
    expect(button(wrapper, "Visual image comparison").exists()).toBe(false);

    await button(wrapper, "Diff view").trigger("click");
    await flushPromises();
    expect(wrapper.find(".binary-stub").exists()).toBe(true);
    expect(wrapper.find(".document-diff-viewer").exists()).toBe(false);
    // The raw diff view reloads the diff, as it does when leaving the image view.
    expect(calls("get_working_diff")).toHaveLength(2);

    await button(wrapper, "Readable document comparison").trigger("click");
    await vi.waitFor(() => expect(wrapper.find(".document-diff-row").exists()).toBe(true));
    expect(calls("get_working_diff")).toHaveLength(2);
  });

  it("shows RTF as document text even though Git sees it as text", async () => {
    const wrapper = mountViewer("notes.rtf", { commitSha: "abc" });
    await vi.waitFor(() => expect(wrapper.find(".document-diff-row").exists()).toBe(true));
    expect(wrapper.text()).not.toContain("{\\rtf1");
    expect(calls("get_document_diff").at(-1)?.[1]).toMatchObject({ filePath: "notes.rtf", sha: "abc", oldPath: null });
  });

  it("returns to the previous text view when a plain file is opened again", async () => {
    const wrapper = mountViewer("src/main.ts");
    await flushPromises();
    await button(wrapper, "Split view").trigger("click");
    await flushPromises();
    expect(isActive(wrapper, "Split view")).toBe(true);
    expect(button(wrapper, "Readable document comparison").exists()).toBe(false);

    const before = calls("get_working_diff").length;
    await wrapper.setProps({ filePath: "docs/Report.pdf" });
    await vi.waitFor(() => expect(wrapper.find(".document-diff-row").exists()).toBe(true));
    expect(isActive(wrapper, "Readable document comparison")).toBe(true);
    expect(calls("get_working_diff").length - before).toBe(1);

    await wrapper.setProps({ filePath: "src/other.ts" });
    await flushPromises();
    expect(isActive(wrapper, "Split view")).toBe(true);
    expect(wrapper.find(".document-diff-viewer").exists()).toBe(false);
    expect(calls("get_working_diff").length - before).toBe(2);
  });

  it("keeps an explicitly chosen non-text view when a document is opened", async () => {
    const wrapper = mountViewer("src/main.ts");
    await flushPromises();
    await button(wrapper, "File view").trigger("click");
    await flushPromises();
    await wrapper.setProps({ filePath: "docs/Budget.docx" });
    await flushPromises();
    expect(isActive(wrapper, "File view")).toBe(true);
    expect(isActive(wrapper, "Readable document comparison")).toBe(false);
  });

  it("refreshes the document view from the working tree watcher only when the file changed", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const wrapper = mountViewer("docs/Budget.docx");
    await vi.waitFor(() => expect(wrapper.find(".document-diff-row").exists()).toBe(true));
    expect(calls("get_document_diff")).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1800);
    await flushPromises();
    expect(calls("get_document_diff")).toHaveLength(1);

    version = "v2";
    await vi.advanceTimersByTimeAsync(1800);
    await flushPromises();
    expect(calls("get_document_diff")).toHaveLength(2);
  });
});
