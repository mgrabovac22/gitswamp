import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LostFoundPanel from "@/view/repository/LostFoundPanel.vue";
import { invoke } from "@tauri-apps/api/core";
import type { CommitFileInfo, LostCommitInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const command = vi.mocked(invoke);

const commits: LostCommitInfo[] = [
  {
    sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    short_sha: "aaaaaaa",
    message: "Lost feature work",
    author_name: "Ana",
    author_email: "ana@example.com",
    timestamp: 1700000000,
    time_ago: "2 days ago",
    parent_shas: ["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
    source: "reflog",
  },
  {
    sha: "cccccccccccccccccccccccccccccccccccccccc",
    short_sha: "ccccccc",
    message: "Orphan cleanup",
    author_name: "Ivo",
    author_email: "ivo@example.com",
    timestamp: 1700100000,
    time_ago: "1 day ago",
    parent_shas: [],
    source: "fsck",
  },
];

const files: CommitFileInfo[] = [
  { path: "src/a.ts", status: "added", additions: 3, deletions: 0 },
  { path: "src/b.ts", status: "modified", additions: 1, deletions: 2 },
];

function mountPanel(overrides: Record<string, unknown> = {}) {
  return mount(LostFoundPanel, {
    props: {
      repoPath: "/repo",
      lostCommits: commits,
      loading: false,
      rescuingSha: null,
      ...overrides,
    },
  });
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  command.mockReset();
  command.mockResolvedValue(files as never);
});

describe("LostFoundPanel", () => {
  it("renders commits, loads files for selected commit, and filters", async () => {
    const wrapper = mountPanel();
    await flushPromises();

    expect(command).toHaveBeenCalledWith("get_commit_files", {
      path: "/repo",
      sha: commits[0]!.sha,
    });
    expect(wrapper.text()).toContain("Lost & Found");
    expect(wrapper.text()).toContain("Lost feature work");
    expect(wrapper.text()).toContain("Orphan cleanup");
    expect(wrapper.text()).toContain("src/a.ts");
    expect(wrapper.text()).toContain("src/b.ts");

    const input = wrapper.find("input[placeholder='Search lost commits...']");
    await input.setValue("orphan");
    expect(wrapper.find("aside").text()).toContain("Orphan cleanup");
    expect(wrapper.find("aside").text()).not.toContain("Lost feature work");

    await input.setValue("no-match");
    expect(wrapper.text()).toContain("No lost commits match this search.");
  });

  it("selects commit, emits rescue and openDiff, and refreshes", async () => {
    const wrapper = mountPanel();
    await flushPromises();

    // select second commit
    const buttons = wrapper.findAll("aside button");
    const second = buttons.find((b) => b.text().includes("Orphan cleanup"));
    expect(second).toBeTruthy();
    await second!.trigger("click");
    await flushPromises();

    expect(command).toHaveBeenCalledWith("get_commit_files", {
      path: "/repo",
      sha: commits[1]!.sha,
    });

    const rescueBtn = wrapper.findAll("button").find((b) => b.text().includes("Rescue as branch"));
    expect(rescueBtn).toBeTruthy();
    await rescueBtn!.trigger("click");
    expect(wrapper.emitted("rescue")).toEqual([[{ sha: commits[1]!.sha, branchName: "rescue/ccccccc-orphan-cleanup" }]]);

    // open diff by clicking file row
    const fileRow = wrapper.findAll("main button").find((b) => b.text().includes("src/a.ts"));
    expect(fileRow).toBeTruthy();
    await fileRow!.trigger("click");
    expect(wrapper.emitted("openDiff")).toEqual([[{ path: "src/a.ts", sha: commits[1]!.sha }]]);

    const refreshBtn = wrapper.findAll("button").find((b) => b.text().includes("Rescan"));
    await refreshBtn!.trigger("click");
    expect(wrapper.emitted("refresh")).toHaveLength(1);

    const backBtn = wrapper.find("button[title='Back to graph']");
    await backBtn.trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("shows loading/empty/error file states", async () => {
    let resolveFiles: ((v: CommitFileInfo[]) => void) | undefined;
    command.mockImplementationOnce(
      () =>
        new Promise<CommitFileInfo[]>((resolve) => {
          resolveFiles = resolve;
        }) as never,
    );

    const wrapper = mountPanel();
    // loading state while pending
    expect(wrapper.text()).toContain("Lost & Found");

    resolveFiles!([]);
    await flushPromises();
    expect(wrapper.text()).toContain("No file changes were reported for this commit.");

    command.mockRejectedValueOnce(new Error("boom"));
    await wrapper.setProps({ lostCommits: [commits[0]!, { ...commits[1]!, sha: "dddddddddddddddddddddddddddddddddddddddd", short_sha: "ddddddd" }] });
    await flushPromises();
    // select other commit to trigger reload and error
    const other = wrapper.findAll("aside button").find((b) => b.text().includes("Orphan cleanup"));
    await other!.trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Could not load commit files: Error: boom");
  });

  it("marks truncated file lists and disables rescue while rescuing", async () => {
    const manyFiles: CommitFileInfo[] = Array.from({ length: 351 }, (_, i) => ({
      path: `src/file-${i}.ts`,
      status: i % 2 === 0 ? "added" : "deleted",
      additions: i,
      deletions: 0,
    }));
    command.mockResolvedValueOnce(manyFiles as never);

    const wrapper = mountPanel({ rescuingSha: commits[0]!.sha });
    await flushPromises();

    expect(wrapper.text()).toContain("350+");
    expect(wrapper.text()).toContain("Showing the first 350 files");
    const rescueBtn = wrapper.findAll("button").find((b) => b.text().includes("Rescue as branch"));
    expect((rescueBtn!.element as HTMLButtonElement).disabled).toBe(true);
  });
});
