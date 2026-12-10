import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import FileDiffViewer from "@/shared/ui/FileDiffViewer.vue";
import type { CommitFileInfo, CommitInfo, FileBlameLine, FileDiff } from "@/types";

const toast = { info: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() };

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/shared/config/code-view/useDiffSyntax", () => ({ useDiffSyntax: () => ({ get: () => undefined }) }));
vi.mock("@/shared/config/diffViewCache", () => ({
  getCachedDiffText: vi.fn(() => null),
  getCachedStructuredDiff: vi.fn(() => null),
  pruneDiffViewerCaches: vi.fn(),
  setCachedDiffText: vi.fn(),
  setCachedStructuredDiff: vi.fn(),
}));
vi.mock("@/shared/notifications/useToast", () => ({ useToast: () => toast }));
vi.mock("@/domain/git/UseGit", async () => {
  const { ref } = await import("vue");
  return { useGit: () => ({ providerTokens: ref({}), githubToken: ref("tok") }) };
});

const ipc = vi.mocked(invoke);

const diff: FileDiff = {
  path: "src/main.ts",
  old_path: "src/old.ts",
  status: "modified",
  is_binary: false,
  hunks: [
    {
      old_start: 1,
      new_start: 1,
      old_lines: 3,
      new_lines: 3,
      header: "@@ -1,3 +1,3 @@",
      lines: [
        { line_type: "context", old_line_no: 1, new_line_no: 1, content: "const a = 1;\n" },
        { line_type: "deletion", old_line_no: 2, new_line_no: null, content: "const b = 2;\n" },
        { line_type: "addition", old_line_no: null, new_line_no: 2, content: "const b = 3;\n" },
        { line_type: "context", old_line_no: 3, new_line_no: 3, content: "export { a, b };\n" },
      ],
    },
    {
      old_start: 10,
      new_start: 10,
      old_lines: 1,
      new_lines: 2,
      header: "@@ -10,1 +10,2 @@",
      lines: [
        { line_type: "context", old_line_no: 10, new_line_no: 10, content: "// tail\n" },
        { line_type: "addition", old_line_no: null, new_line_no: 11, content: "console.log(a);\n" },
      ],
    },
  ],
};

const blame: FileBlameLine[] = [
  { line_no: 1, commit_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", short_sha: "aaaaaaa", author: "Ana", author_email: "a@x.test", summary: "init", author_time: 1700000000, is_uncommitted: false, code: "const a = 1;" },
  { line_no: 2, commit_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", short_sha: "bbbbbbb", author: "Bob", author_email: "b@x.test", summary: "upd", author_time: 1700000100, is_uncommitted: false, code: "const b = 3;" },
  { line_no: 3, commit_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", short_sha: "bbbbbbb", author: "Bob", author_email: "b@x.test", summary: "upd", author_time: 1700000100, is_uncommitted: false, code: "export { a, b };" },
  { line_no: 4, commit_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", short_sha: "bbbbbbb", author: "Bob", author_email: "b@x.test", summary: "upd", author_time: 1700000100, is_uncommitted: false, code: "console.log(a);" },
];

const commits: CommitInfo[] = [
  { sha: "cccccccccccccccccccccccccccccccccccccccc", short_sha: "ccccccc", message: "newer", author_name: "Cara", author_email: "c@x.test", timestamp: 1700000300, time_ago: "now", parent_shas: ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"], refs: [] },
  { sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", short_sha: "bbbbbbb", message: "older", author_name: "Bob", author_email: "b@x.test", timestamp: 1700000100, time_ago: "1d", parent_shas: [], refs: [] },
];

function mountViewer(overrides: Partial<InstanceType<typeof FileDiffViewer>["$props"]> = {}) {
  return mount(FileDiffViewer, {
    props: {
      repoPath: "/repo",
      filePath: "src/main.ts",
      staged: false,
      commitSha: null,
      ...overrides,
    },
    global: {
      stubs: {
        teleport: true,
        CodeTextEditor: {
          props: ["modelValue", "filePath"],
          emits: ["update:modelValue"],
          template: `<textarea class="code-editor-stub" :value="modelValue" @input="$emit('update:modelValue', ($event.target).value)" />`,
        },
        DiffLineAction: {
          props: ["scrollport", "staged", "busy"],
          emits: ["apply"],
          template: `<button class="line-action-stub" @click="$emit('apply', 0, 1)" />`,
          methods: { clear: vi.fn() },
        },
        BinaryDiffViewer: {
          props: ["repoPath", "filePath", "oldPath", "commitSha", "staged"],
          template: `<div class="binary-stub">binary {{ filePath }}</div>`,
          methods: { refresh: vi.fn() },
        },
      },
    },
  });
}

beforeEach(() => {
  localStorage.clear();
  ipc.mockReset();
  toast.info.mockReset();
  toast.error.mockReset();
  toast.warning.mockReset();
  toast.success.mockReset();
  ipc.mockImplementation(async (command, args) => {
    const a = (args ?? {}) as Record<string, unknown>;
    if (command === "get_working_diff" || command === "get_commit_diff") return diff;
    if (command === "get_file_content") {
      if (a.sha === commits[1].sha) return "const a = 1;\nconst b = 2;\n";
      return "const a = 1;\nconst b = 3;\nexport { a, b };\nconsole.log(a);\n";
    }
    if (command === "get_file_blame") return blame;
    if (command === "get_commits") return commits;
    if (command === "get_commit_files") {
      const sha = String(a.sha ?? "");
      const files: CommitFileInfo[] = sha === commits[0].sha
        ? [{ path: "src/main.ts", status: "modified", additions: 1, deletions: 1, is_binary: false } as CommitFileInfo]
        : [{ path: "src/main.ts", status: "modified", additions: 1, deletions: 1, is_binary: false } as CommitFileInfo];
      return files;
    }
    if (command === "save_file_content") return null;
    if (command === "run_git_command") return "content";
    if (command === "stage_hunk" || command === "unstage_hunk" || command === "revert_hunk" || command === "apply_diff_line") return null;
    return null;
  });
});

enableAutoUnmount(afterEach);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("FileDiffViewer coverage", () => {
  it("renders unified diff with hunks, markers, old path and navigation", async () => {
    const wrapper = mountViewer();
    await flushPromises();

    expect(wrapper.text()).toContain("main.ts");
    expect(wrapper.text()).toContain("src");
    expect(wrapper.text()).toContain("(from src/old.ts)");
    expect(wrapper.text()).toContain("const a = 1;");
    expect(wrapper.text()).toContain("const b = 2;");
    expect(wrapper.text()).toContain("const b = 3;");
    expect(wrapper.text()).toContain("@@ -1,3 +1,3 @@");
    expect(wrapper.text()).toContain("1/2");

    await wrapper.findAll("button").find((b) => b.attributes("title") === undefined && b.text() === "")?.trigger("click");
    // navigate next hunk via chevron down
    const down = wrapper.findAll("button").find((b) => b.html().includes("lucide-chevron-down"));
    await down?.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("2/2");
    const up = wrapper.findAll("button").find((b) => b.html().includes("lucide-chevron-up"));
    await up?.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("1/2");
  });

  it("switches to split view and renders previous/new columns", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    await wrapper.get('[title="Split view"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Previous Version");
    expect(wrapper.text()).toContain("New Version");
    expect(wrapper.text()).toContain("const b = 2;");
    expect(wrapper.text()).toContain("const b = 3;");
  });

  it("switches to file view and shows full content lines", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    await wrapper.get('[title="File view"]').trigger("click");
    await vi.waitFor(() => expect(ipc).toHaveBeenCalledWith("get_file_content", expect.objectContaining({ filePath: "src/main.ts", sha: null })));
    await vi.waitFor(() => expect(wrapper.text()).toContain("console.log(a);"));
    expect(wrapper.text()).toContain("const a = 1;");
  });

  it("toggles blame panel and shows blame rows; refresh on retry path", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    const blameBtn = wrapper.get('[title="Toggle blame panel"]');
    await blameBtn.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("get_file_blame", expect.objectContaining({ filePath: "src/main.ts" }));
    expect(wrapper.text()).toContain("Ana");
    expect(wrapper.text()).toContain("Bob");

    // toggle off/on should not refetch (cached)
    const callsBefore = ipc.mock.calls.filter(([c]) => c === "get_file_blame").length;
    await blameBtn.trigger("click");
    await blameBtn.trigger("click");
    await flushPromises();
    expect(ipc.mock.calls.filter(([c]) => c === "get_file_blame").length).toBe(callsBefore);
  });

  it("shows blame error and retries", async () => {
    let blameCalls = 0;
    ipc.mockImplementation(async (command) => {
      if (command === "get_working_diff") return diff;
      if (command === "get_file_blame") {
        blameCalls += 1;
        if (blameCalls === 1) return Promise.reject("blame boom");
        return blame;
      }
      return null;
    });
    const wrapper = mountViewer();
    await flushPromises();
    await wrapper.get('[title="Toggle blame panel"]').trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Blame error: blame boom");
    await wrapper.get('[title="Toggle blame panel"]').trigger("click");
    await wrapper.get('[title="Toggle blame panel"]').trigger("click");
    await flushPromises();
    expect(blameCalls).toBe(2);
    expect(wrapper.text()).not.toContain("Blame error");
    expect(wrapper.text()).toContain("Ana");
  });

  it("enters edit mode, edits, saves and discards", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    await wrapper.get('[title="Edit file"]').trigger("click");
    await flushPromises();

    const editor = wrapper.get(".code-editor-stub");
    await editor.setValue("changed");
    await flushPromises();
    expect(wrapper.text()).toContain("Unsaved");

    await wrapper.findAll("button").find((b) => b.text().includes("Save"))?.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("save_file_content", expect.objectContaining({ content: "changed", filePath: "src/main.ts" }));

    // make dirty then discard
    await editor.setValue("changed again");
    await flushPromises();
    await wrapper.findAll("button").find((b) => b.text().includes("Discard"))?.trigger("click");
    await flushPromises();
    expect(wrapper.text()).not.toContain("Unsaved");
  });

  it("emits close on close button and on ArrowLeft key", async () => {
    const wrapper = mountViewer({ commitSha: "deadbeef" });
    await flushPromises();
    await wrapper.get('button[title="Close diff view"]').trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
    // Only the open viewer handles ArrowLeft (it stops the event for other listeners).
    wrapper.unmount();

    const wrapper2 = mountViewer();
    await flushPromises();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    await flushPromises();
    expect(wrapper2.emitted("close")).toHaveLength(1);
  });

  it("stage/discard hunk buttons emit refresh after invoke", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    const stageBtn = wrapper.findAll("button").find((b) => b.text().includes("Stage Hunk"));
    await stageBtn?.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("stage_hunk", expect.objectContaining({ hunkIndex: 0, filePath: "src/main.ts" }));
    expect(wrapper.emitted("refresh")).toBeTruthy();

    const discardBtn = wrapper.findAll("button").find((b) => b.text().includes("Discard Hunk"));
    await discardBtn?.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("revert_hunk", expect.objectContaining({ hunkIndex: 0 }));
  });

  it("staged mode only offers unstage hunk; commit mode has no edit or hunk actions", async () => {
    const wrapper = mountViewer({ staged: true });
    await flushPromises();
    const buttonTexts = wrapper.findAll("button").map((b) => b.text());
    expect(buttonTexts.some((text) => text.includes("Stage Hunk") && !text.includes("Unstage"))).toBe(false);
    expect(buttonTexts.some((text) => text.includes("Discard Hunk"))).toBe(false);
    const unstage = wrapper.findAll("button").find((b) => b.text().includes("Unstage Hunk"));
    expect(unstage).toBeTruthy();
    await unstage!.trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("unstage_hunk", expect.objectContaining({ hunkIndex: 0 }));

    const commitView = mountViewer({ commitSha: commits[0].sha });
    await flushPromises();
    expect(commitView.find('[title="Edit file"]').exists()).toBe(false);
    expect(commitView.findAll("button").some((b) => b.text().includes("Hunk"))).toBe(false);
  });

  it("loads time-lapse frames and navigates/plays", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const wrapper = mountViewer();
    await flushPromises();
    await wrapper.get('[title="Play visual history of this file"]').trigger("click");
    await flushPromises();
    // should have loaded frames
    expect(ipc).toHaveBeenCalledWith("get_commits", expect.objectContaining({ maxCount: 100 }));
    expect(wrapper.text()).toContain("Frame 1 / 2");
    expect(wrapper.text()).toContain("older");

    const next = wrapper.get('[title="Next frame"]');
    await next.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("newer");

    const play = wrapper.get('[title="Play"]');
    await play.trigger("click");
    vi.advanceTimersByTime(2100);
    await flushPromises();
    // Playback stops on the last frame.
    expect(wrapper.text()).toContain("Frame 2 / 2");
    expect(wrapper.find('[title="Play"]').exists()).toBe(true);
  });

  it("runs expert advisor and share snippet actions", async () => {
    // mock clipboard and fetch for gist fallback path
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ html_url: "https://gist.github.com/x/1" }) });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(window, "prompt").mockReturnValue(null);
    vi.spyOn(window, "getSelection").mockReturnValue({ toString: () => "selected code" } as unknown as Selection);

    const wrapper = mountViewer();
    await flushPromises();

    await wrapper.findAll("button").find((b) => b.text().includes("Expert"))?.trigger("click");
    await flushPromises();
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("Expert advisor:"));

    await wrapper.findAll("button").find((b) => b.text().includes("Share Snippet"))?.trigger("click");
    await flushPromises();
    expect(fetchMock).toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledWith("https://gist.github.com/x/1");
    expect(toast.success).toHaveBeenCalledWith("Snippet shared as gist. Link copied to clipboard.");
  });

  it("shows no-selection warning for share snippet and handles no commits for expert", async () => {
    vi.spyOn(window, "getSelection").mockReturnValue({ toString: () => "   " } as unknown as Selection);
    ipc.mockImplementation(async (command) => {
      if (command === "get_working_diff") return diff;
      if (command === "get_commits") return [];
      return null;
    });
    const wrapper = mountViewer();
    await flushPromises();
    await wrapper.findAll("button").find((b) => b.text().includes("Share Snippet"))?.trigger("click");
    expect(toast.warning).toHaveBeenCalledWith("Select a code snippet first, then click Share Snippet.");

    await wrapper.findAll("button").find((b) => b.text().includes("Expert"))?.trigger("click");
    await flushPromises();
    expect(toast.info).toHaveBeenCalledWith("Expert advisor: no recent ownership data found for this file.");
  });

  it("renders binary/image diff mode using BinaryDiffViewer stub", async () => {
    const wrapper = mountViewer({ filePath: "assets/logo.png" });
    await flushPromises();
    // image file shows image-diff button
    const imgBtn = wrapper.find('[title="Visual image comparison"]');
    expect(imgBtn.exists()).toBe(true);
    await imgBtn.trigger("click");
    await flushPromises();
    expect(wrapper.find(".binary-stub").exists()).toBe(true);
    expect(wrapper.text()).toContain("binary assets/logo.png");
  });

  it("shows diff load error and retries", async () => {
    let calls = 0;
    ipc.mockImplementation(async (command) => {
      if (command === "get_working_diff") {
        calls += 1;
        if (calls === 1) throw new Error("diff failed");
        return diff;
      }
      return null;
    });
    const wrapper = mountViewer();
    await flushPromises();
    expect(wrapper.text()).toContain("diff failed");
    await wrapper.findAll("button").find((b) => b.text() === "Retry")?.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("const b = 3;");
  });

  it("renders line action stub and emits apply_diff_line", async () => {
    const wrapper = mountViewer();
    await flushPromises();
    await wrapper.get(".line-action-stub").trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("apply_diff_line", expect.objectContaining({ hunkIndex: 0, lineIndex: 1 }));
  });
});
