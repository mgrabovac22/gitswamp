import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import CommitGraph from "@/view/commit/CommitGraph.vue";
import type { CommitInfo } from "@/types";

const nativeWindow = vi.hoisted(() => ({
  tauri: true,
  focus: null as null | ((event: { payload: boolean }) => void),
  resize: null as null | (() => void),
  unlisten: [] as Array<ReturnType<typeof vi.fn>>,
}));

vi.mock("@tauri-apps/api/core", async importOriginal => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => nativeWindow.tauri,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onFocusChanged: async (handler: (event: { payload: boolean }) => void) => {
      nativeWindow.focus = handler;
      const unlisten = vi.fn();
      nativeWindow.unlisten.push(unlisten);
      return unlisten;
    },
    onResized: async (handler: () => void) => {
      nativeWindow.resize = handler;
      const unlisten = vi.fn();
      nativeWindow.unlisten.push(unlisten);
      return unlisten;
    },
  }),
}));

function commit(seed: string, message: string, parents: string[], refs: string[] = []): CommitInfo {
  const sha = seed.repeat(40).slice(0, 40);
  return {
    sha,
    short_sha: sha.slice(0, 7),
    message,
    author_name: "Ana Dev",
    author_email: "ana@example.com",
    timestamp: 1_700_000_000,
    time_ago: "1h ago",
    parent_shas: parents,
    refs,
  };
}

const root = commit("1", "root", []);
const head = commit("2", "head", [root.sha], ["main"]);

function mountGraph() {
  return mount(CommitGraph, {
    props: {
      repoPath: "/repo/graph",
      commits: [head, root],
      selected: head,
      hasWorkingChanges: false,
      currentBranch: "main",
      headSha: head.sha,
      aheadCount: 0,
      behindCount: 0,
      stashes: [],
      tags: [],
      searchResults: null,
      searchInProgress: false,
      isRebaseInProgress: false,
      commitWaveLoading: false,
      hasMore: false,
      selectedShas: [],
    },
    global: { stubs: { teleport: true } },
  });
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  localStorage.clear();
  nativeWindow.tauri = true;
  nativeWindow.focus = null;
  nativeWindow.resize = null;
  nativeWindow.unlisten = [];
  document.documentElement.style.removeProperty("--commit-message-font-size");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("CommitGraph repaint after minimise / refocus (issue #25)", () => {
  it("repaints when the native window regains focus or is resized, and again once it settles", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
      frames.push(callback);
      return frames.length;
    });
    const wrapper = mountGraph();
    await flushPromises();
    expect(nativeWindow.focus).toBeTypeOf("function");
    expect(nativeWindow.resize).toBeTypeOf("function");

    const runFrames = () => frames.splice(0).forEach(frame => frame(0));
    runFrames();
    const before = frames.length;

    nativeWindow.focus!({ payload: false });
    expect(frames.length).toBe(before);

    nativeWindow.focus!({ payload: true });
    expect(frames).toHaveLength(1);
    runFrames();
    await vi.advanceTimersByTimeAsync(180);
    expect(frames).toHaveLength(1);
    runFrames();

    nativeWindow.resize!();
    expect(frames).toHaveLength(1);
    // Several events while one frame is pending only schedule that frame.
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pageshow"));
    expect(frames).toHaveLength(1);
    runFrames();
    await nextTick();

    wrapper.unmount();
    expect(nativeWindow.unlisten).toHaveLength(2);
    nativeWindow.unlisten.forEach(unlisten => expect(unlisten).toHaveBeenCalledTimes(1));
  });

  it("does not follow a native window outside the desktop app", async () => {
    nativeWindow.tauri = false;
    mountGraph();
    await flushPromises();
    expect(nativeWindow.focus).toBeNull();
  });

  it("releases native listeners that arrive after the graph was closed", async () => {
    const wrapper = mountGraph();
    wrapper.unmount();
    await flushPromises();
    expect(nativeWindow.unlisten).toHaveLength(2);
    nativeWindow.unlisten.forEach(unlisten => expect(unlisten).toHaveBeenCalledTimes(1));
  });
});

describe("CommitGraph context menu font (issue #29)", () => {
  async function openCommitMenu() {
    const wrapper = mountGraph();
    await flushPromises();
    await wrapper.get(`#commit-row-${root.sha}`).trigger("contextmenu");
    await nextTick();
    return { wrapper, menu: wrapper.findAll(".ctx-menu").at(-1)! };
  }

  it("uses the commit list font size and widens the menu to match", async () => {
    document.documentElement.style.setProperty("--commit-message-font-size", "16px");
    const { menu } = await openCommitMenu();
    expect(menu.classes()).toContain("ctx-menu");
    expect(menu.attributes("style")).toContain(`width: ${Math.round((360 * 16) / 11)}px`);
    expect(menu.text()).toContain("Cherry-pick commit");
  });

  it("keeps the default width without a font scale and never exceeds the viewport", async () => {
    const { menu } = await openCommitMenu();
    expect(menu.attributes("style")).toContain("width: 360px");

    document.documentElement.style.setProperty("--commit-message-font-size", "40px");
    const wide = await openCommitMenu();
    const expected = Math.min(Math.max(160, window.innerWidth - 16), 720);
    expect(wide.menu.attributes("style")).toContain(`width: ${expected}px`);
  });
});
