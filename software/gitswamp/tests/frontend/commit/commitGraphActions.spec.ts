import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import CommitGraph from "@/view/commit/CommitGraph.vue";
import type { CommitInfo, StashInfo } from "@/types";
import {
  BRANCH_COL,
  BRANCH_COL_MAX,
  GRAPH_VIEWPORT_EXPANDED_MAX_WIDTH,
  GRAPH_VIEWPORT_MAX_WIDTH,
} from "@/view/commit/graph/graph.constants";

const root = "a".repeat(40);
const head = "b".repeat(40);
const remote = "c".repeat(40);

function commit(sha: string, message: string, parents: string[], refs: string[] = []): CommitInfo {
  return { sha, short_sha: sha.slice(0, 7), message, parent_shas: parents, refs, author_name: "Author", author_email: "author@example.invalid", timestamp: 1_700_000_000, time_ago: "now" };
}

function stashList(count = 30): StashInfo[] {
  return Array.from({ length: count }, (_, index) => ({
    index,
    parent_sha: head,
    stash_sha: `stash-${index}`,
    branch: "main",
    message: "Draft",
    timestamp: "",
  }));
}

function parentWidth(wrapper: ReturnType<typeof graph>["wrapper"], selector: string): string {
  return (wrapper.get(selector).element.parentElement as HTMLElement).style.width;
}

function graph(overrides: Partial<InstanceType<typeof CommitGraph>["$props"]> = {}) {
  const commits = [commit(remote, "Remote commit", [root], ["origin/topic"]), commit(head, "Current commit", [root], ["main", "origin/main"]), commit(root, "Root commit", [])];
  const wrapper = mount(CommitGraph, {
    props: { repoPath: "/repo/graph", commits, selected: null, hasWorkingChanges: false, currentBranch: "main", headSha: head, ...overrides },
    global: { stubs: { teleport: true } },
  });
  return {
    wrapper, commits,
    row: (sha: string) => wrapper.get(`#commit-row-${sha}`),
    badge: (sha: string, name: string) => wrapper.get(`#commit-row-${sha} [title="${name}"]`),
    action: (label: string) => {
      const item = wrapper.findAll("button.ctx-item").find(button => button.find(".ctx-main").text() === label);
      if (!item) throw new Error(`Missing graph action ${label}`);
      return item;
    },
  };
}

enableAutoUnmount(afterEach);
afterEach(() => { localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Commit graph interactions", () => {
  it("selects a commit and preserves additive clicks for multi-selection", async () => {
    const ui = graph();
    await ui.row(head).trigger("mouseenter");
    await ui.row(head).trigger("click");
    await ui.row(root).trigger("mouseenter");
    await ui.row(root).trigger("click", { ctrlKey: true });
    expect(ui.wrapper.emitted("select")).toEqual([[{ commit: ui.commits[1], additive: false }], [{ commit: ui.commits[2], additive: true }]]);
    await ui.wrapper.setProps({ selectedShas: [head, root] });
    expect(ui.row(head).classes()).toContain("selected-commit-row--multi");
    expect(ui.row(root).classes()).toContain("selected-commit-row--multi");
  });

  it("highlights the existing branch badge and exposes the lane branch on hover", async () => {
    const a = commit("a".repeat(40), "A", ["b".repeat(40)], ["main"]);
    const b = commit("b".repeat(40), "B", ["c".repeat(40)]);
    const c = commit("c".repeat(40), "C", []);
    const ui = graph({ commits: [a, b, c], selected: a });
    const { wrapper } = ui;

    expect(wrapper.get(`#commit-row-${a.sha} [title="main"]`).classes()).toContain("selected-branch-badge");
    expect(wrapper.find(`#commit-row-${a.sha} .selected-branch-hint`).exists()).toBe(false);

    const hoverHint = ui.row(b.sha).get(".selected-branch-hint");
    expect(hoverHint.classes()).toContain("branch-hover-hint");
    expect(hoverHint.text()).toContain("main");

    await ui.row(a.sha).trigger("mouseenter");
    expect(ui.row(a.sha).find(".hover-branch-badge").exists()).toBe(false);
    expect(ui.row(a.sha).find(".selected-branch-hint").exists()).toBe(false);
    await ui.row(a.sha).trigger("mouseleave");

    await wrapper.setProps({ selected: b });
    await nextTick();

    const hint = wrapper.get(`#commit-row-${b.sha} .selected-branch-hint`);
    expect(hint.attributes("title")).toBe("Branch: main");
    expect(hint.text()).toContain("main");
    expect(hint.classes()).not.toContain("branch-hover-hint");

    const multi = commit("d".repeat(40), "D", [], ["main", "topic"]);
    const multiUi = graph({ commits: [multi], selected: multi });
    expect(multiUi.wrapper.findAll(`#commit-row-${multi.sha} .selected-branch-hint`)).toHaveLength(0);
    expect(multiUi.wrapper.findAll(`#commit-row-${multi.sha} .selected-branch-badge`)).toHaveLength(1);
  });

  it("resizes the graph viewport up to its capped maximum", async () => {
    const stashes: StashInfo[] = Array.from({ length: 30 }, (_, index) => ({
      index,
      parent_sha: head,
      stash_sha: `stash-${index}`,
      branch: "main",
      message: "Draft",
      timestamp: "",
    }));
    const ui = graph({ stashes });
    const handle = ui.wrapper.get(".graph-width-resize");
    const header = handle.element.parentElement as HTMLElement;

    expect(header.style.width).toBe("252px");

    await handle.trigger("pointerdown", { button: 0, clientX: 100 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 1200 }));
    await nextTick();

    expect(header.style.width).toBe("504px");
    window.dispatchEvent(new MouseEvent("pointerup"));

    await handle.trigger("pointerdown", { button: 0, clientX: 400 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 0 }));
    await nextTick();

    expect(header.style.width).toBe("252px");
    window.dispatchEvent(new MouseEvent("pointerup"));
  });

  it("resizes the Branch / Tag column by at most 50px", async () => {
    const ui = graph();
    const handle = ui.wrapper.get(".graph-column-resize");
    const header = handle.element.parentElement as HTMLElement;

    expect(header.style.width).toBe("140px");

    await handle.trigger("pointerdown", { button: 0, clientX: 140 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 400 }));
    await nextTick();

    expect(header.style.width).toBe("190px");
    window.dispatchEvent(new MouseEvent("pointerup"));

    await handle.trigger("pointerdown", { button: 0, clientX: 190 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 0 }));
    await nextTick();

    expect(header.style.width).toBe("140px");
    window.dispatchEvent(new MouseEvent("pointerup"));
  });

  it("only exposes the graph resize handle when the graph can grow", () => {
    const narrow = graph();
    expect(narrow.wrapper.find(".graph-width-resize").exists()).toBe(false);
    expect(narrow.wrapper.find(".graph-column-resize").exists()).toBe(true);

    const wide = graph({ stashes: stashList() });
    expect(wide.wrapper.find(".graph-width-resize").exists()).toBe(true);
  });

  it("ignores non-primary buttons and pointer movement before a drag starts", async () => {
    const ui = graph({ stashes: stashList() });
    const handle = ui.wrapper.get(".graph-width-resize");

    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 500 }));
    await nextTick();
    expect(parentWidth(ui.wrapper, ".graph-width-resize")).toBe(`${GRAPH_VIEWPORT_MAX_WIDTH}px`);

    await handle.trigger("pointerdown", { button: 2, clientX: 100 });
    expect(document.body.style.cursor).toBe("");
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 300 }));
    await nextTick();
    expect(parentWidth(ui.wrapper, ".graph-width-resize")).toBe(`${GRAPH_VIEWPORT_MAX_WIDTH}px`);
  });

  it("stops tracking a drag after pointerup and pointercancel", async () => {
    const ui = graph({ stashes: stashList() });
    const handle = ui.wrapper.get(".graph-width-resize");

    await handle.trigger("pointerdown", { button: 0, clientX: 100 });
    expect(document.body.style.cursor).toBe("ew-resize");
    expect(document.body.style.userSelect).toBe("none");

    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 200 }));
    await nextTick();
    const widened = parentWidth(ui.wrapper, ".graph-width-resize");
    expect(widened).toBe(`${GRAPH_VIEWPORT_MAX_WIDTH + 100}px`);

    window.dispatchEvent(new MouseEvent("pointerup"));
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");

    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 400 }));
    await nextTick();
    expect(parentWidth(ui.wrapper, ".graph-width-resize")).toBe(widened);

    await handle.trigger("pointerdown", { button: 0, clientX: 100 });
    window.dispatchEvent(new MouseEvent("pointercancel"));
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
  });

  it("persists resized widths and restores them on the next mount", async () => {
    const first = graph({ stashes: stashList() });

    await first.wrapper.get(".graph-width-resize").trigger("pointerdown", { button: 0, clientX: 100 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 168 }));
    await nextTick();
    window.dispatchEvent(new MouseEvent("pointerup"));
    expect(parentWidth(first.wrapper, ".graph-width-resize")).toBe(`${GRAPH_VIEWPORT_MAX_WIDTH + 68}px`);

    await first.wrapper.get(".graph-column-resize").trigger("pointerdown", { button: 0, clientX: 100 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 125 }));
    await nextTick();
    window.dispatchEvent(new MouseEvent("pointerup"));
    expect(parentWidth(first.wrapper, ".graph-column-resize")).toBe(`${BRANCH_COL + 25}px`);

    expect(localStorage.getItem("gitswamp-graph-viewport-width")).toBe(String(GRAPH_VIEWPORT_MAX_WIDTH + 68));
    expect(localStorage.getItem("gitswamp-graph-branch-width")).toBe(String(BRANCH_COL + 25));

    first.wrapper.unmount();

    localStorage.setItem("gitswamp-graph-branch-width", "not-a-number");
    localStorage.setItem("gitswamp-graph-viewport-width", "not-a-number");
    const invalid = graph({ stashes: stashList() });
    await nextTick();
    expect(parentWidth(invalid.wrapper, ".graph-column-resize")).toBe(`${BRANCH_COL}px`);
    expect(parentWidth(invalid.wrapper, ".graph-width-resize")).toBe(`${GRAPH_VIEWPORT_MAX_WIDTH}px`);

    localStorage.setItem("gitswamp-graph-branch-width", "9999");
    localStorage.setItem("gitswamp-graph-viewport-width", "9999");
    const clamped = graph({ stashes: stashList() });
    await nextTick();
    expect(parentWidth(clamped.wrapper, ".graph-column-resize")).toBe(`${BRANCH_COL_MAX}px`);
    expect(parentWidth(clamped.wrapper, ".graph-width-resize")).toBe(
      `${GRAPH_VIEWPORT_EXPANDED_MAX_WIDTH}px`,
    );
  });

  it("restores the default widths from the graph settings panel", async () => {
    const ui = graph({ stashes: stashList() });

    await ui.wrapper.get(".graph-width-resize").trigger("pointerdown", { button: 0, clientX: 100 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 200 }));
    await nextTick();
    window.dispatchEvent(new MouseEvent("pointerup"));

    await ui.wrapper.get(".graph-column-resize").trigger("pointerdown", { button: 0, clientX: 100 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 150 }));
    await nextTick();
    window.dispatchEvent(new MouseEvent("pointerup"));

    expect(parentWidth(ui.wrapper, ".graph-width-resize")).toBe(`${GRAPH_VIEWPORT_MAX_WIDTH + 100}px`);
    expect(parentWidth(ui.wrapper, ".graph-column-resize")).toBe(`${BRANCH_COL + 50}px`);

    await ui.wrapper.get('button[title="Graph columns settings"]').trigger("click");
    const reset = ui.wrapper.findAll("button").find(button => button.text() === "Reset to Default");
    if (!reset) throw new Error("Missing Reset to Default action");
    await reset.trigger("click");
    await nextTick();

    expect(parentWidth(ui.wrapper, ".graph-width-resize")).toBe(`${GRAPH_VIEWPORT_MAX_WIDTH}px`);
    expect(parentWidth(ui.wrapper, ".graph-column-resize")).toBe(`${BRANCH_COL}px`);
    expect(localStorage.getItem("gitswamp-graph-viewport-width")).toBe(String(GRAPH_VIEWPORT_MAX_WIDTH));
    expect(localStorage.getItem("gitswamp-graph-branch-width")).toBe(String(BRANCH_COL));
  });

  it("loads more commits when Ctrl+Arrow follows a branch past the loaded page", async () => {
    const a = commit("a".repeat(40), "A", ["b".repeat(40)], ["main"]);
    const b = commit("b".repeat(40), "B", ["c".repeat(40)]);
    const c = commit("c".repeat(40), "C", []);
    const { wrapper } = graph({ commits: [a, b], selected: b, hasMore: true });
    wrapper.vm.$emit = wrapper.vm.$emit; // no-op, keep TS happy in IDE-less env

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, ctrlKey: true }));
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(wrapper.emitted("loadMore")?.length ?? 0).toBeGreaterThan(0);

    await wrapper.setProps({ commits: [a, b, c], hasMore: false });
    await new Promise((resolve) => setTimeout(resolve, 220));
    await nextTick();

    expect(wrapper.emitted("select")?.at(-1)).toEqual([{ commit: c, additive: false }]);
  });

  it("follows branch edges with Ctrl+Arrow instead of the next row", async () => {
    const a = commit("a".repeat(40), "A", ["b".repeat(40), "c".repeat(40)], ["main"]);
    const b = commit("b".repeat(40), "B", ["d".repeat(40)]);
    const c = commit("c".repeat(40), "C", ["d".repeat(40)], ["feature"]);
    const d = commit("d".repeat(40), "D", []);
    const { wrapper } = graph({ commits: [a, b, c, d], selected: a });

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, ctrlKey: true }));
    await nextTick();
    expect(wrapper.emitted("select")?.at(-1)).toEqual([{ commit: b, additive: false }]);

    await wrapper.setProps({ selected: b });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, ctrlKey: true }));
    await nextTick();
    expect(wrapper.emitted("select")?.at(-1)).toEqual([{ commit: d, additive: false }]);

    await wrapper.setProps({ selected: c });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, ctrlKey: true }));
    await nextTick();
    expect(wrapper.emitted("select")?.at(-1)).toEqual([{ commit: a, additive: false }]);
  });

  it("debounces searches and forwards only the trimmed latest query", async () => {
    vi.useFakeTimers();
    const { wrapper } = graph();
    const search = wrapper.get('input[placeholder^="Search commits"]');
    await search.setValue("author");
    await vi.advanceTimersByTimeAsync(200);
    await search.setValue("  coauthor:marin  ");
    await vi.advanceTimersByTimeAsync(299);
    expect(wrapper.emitted("search")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(wrapper.emitted("search")).toEqual([["coauthor:marin"]]);
    await search.setValue(" ");
    await vi.advanceTimersByTimeAsync(300);
    expect(wrapper.emitted("clearSearch")).toHaveLength(1);
  });

  it("distinguishes a remote-only branch, a local branch and a tag on checkout", async () => {
    const ui = graph({ tags: [{ name: "v1.0", sha: root, message: null, is_annotated: false }] });
    await ui.badge(remote, "topic").trigger("dblclick");
    await ui.badge(head, "main").trigger("dblclick");
    await ui.badge(root, "v1.0").trigger("dblclick");
    expect(ui.wrapper.emitted("checkoutRemoteBranch")).toEqual([["topic"]]);
    expect(ui.wrapper.emitted("checkoutBranch")).toEqual([["main"]]);
    expect(ui.wrapper.emitted("checkout")).toEqual([[root]]);
  });

  it("passes a fully qualified branch ref to Branch Workspace for each badge type", async () => {
    const ui = graph();
    await ui.badge(head, "main").trigger("contextmenu");
    await ui.action("Open Branch Workspace").trigger("click");
    await ui.badge(remote, "topic").trigger("contextmenu");
    await ui.action("Open Branch Workspace").trigger("click");
    expect(ui.wrapper.emitted("openBranchWorkspace")).toEqual([["refs/heads/main"], ["refs/remotes/origin/topic"]]);
  });

  it("selects the intended base for an ancestor and for a remote branch", async () => {
    const ui = graph();
    await ui.row(root).trigger("contextmenu");
    await ui.action("Interactive Rebase from Here").trigger("click");
    await ui.badge(remote, "topic").trigger("contextmenu");
    await ui.action("Interactive Rebase onto origin/topic").trigger("click");
    expect(ui.wrapper.emitted("requestInteractiveRebase")).toEqual([[root], [remote]]);
  });

  it("sends a tag deletion without deleting the branch or checking out another commit", async () => {
    const ui = graph({ tags: [{ name: "v1.0", sha: root, message: null, is_annotated: false }] });
    await ui.badge(root, "v1.0").trigger("contextmenu");
    await ui.action("Delete tag").trigger("click");
    expect(ui.wrapper.emitted("deleteTag")).toEqual([["v1.0"]]);
    expect(ui.wrapper.emitted("deleteBranch")).toBeUndefined();
    expect(ui.wrapper.emitted("checkout")).toBeUndefined();
  });

  it("routes patch export to the commit and patch import to the worktree", async () => {
    const ui = graph({ hasWorkingChanges: true });
    await ui.row(head).trigger("contextmenu");
    await ui.action("Save as patch\u2026").trigger("click");
    const badge = ui.wrapper.findAll("span").find(span => /^\S+ Working/.test(span.text()))!;
    await badge.trigger("contextmenu");
    await ui.action("Import patch\u2026").trigger("click");
    expect(ui.wrapper.emitted("requestPatch")).toEqual([[{ kind: "export", sha: head }], [{ kind: "import" }]]);
  });

  it("keeps stash identity when selecting a stash anchored to a specific commit", async () => {
    const stash: StashInfo = { index: 3, stash_sha: "stash-id", parent_sha: head, message: "Unfinished change", branch: "main", timestamp: "" };
    const ui = graph({ stashes: [stash] });
    const badge = ui.row(head).findAll('[title]').find(item => /stash/i.test(item.attributes("title") ?? ""));
    expect(badge).toBeDefined();
    await badge!.trigger("contextmenu");
    const view = ui.wrapper.findAll("button").find(button => button.text() === "View changes");
    expect(view).toBeDefined();
    await view!.trigger("click");
    expect(ui.wrapper.emitted("selectStash")?.[0][0]).toMatchObject(stash);
    expect(ui.wrapper.emitted("stashPop")).toBeUndefined();
  });

  it("restores saved column visibility and can reset it to the defaults", async () => {
    localStorage.setItem("gitswamp-graph-columns", JSON.stringify({ message: false, authorEmail: true }));
    const { wrapper } = graph();
    await nextTick();
    expect(wrapper.text()).toContain("author@example.invalid");
    expect(wrapper.text()).not.toContain("Commit Message");
    await wrapper.get('[title="Graph columns settings"]').trigger("click");
    const reset = wrapper.findAll("button").find(item => item.text() === "Reset to Default")!;
    await reset.trigger("click");
    expect(JSON.parse(localStorage.getItem("gitswamp-graph-columns")!).message).toBe(true);
    expect(JSON.parse(localStorage.getItem("gitswamp-graph-columns")!).authorEmail).toBe(false);
  });

  it("paints a continuation lane for a parent that is not loaded yet", () => {
    const partial = graph({
      commits: [commit(head, "Current commit", [root], ["main"])],
      hasMore: true,
    });
    const paths = partial.wrapper.findAll("[data-commit-graph-lanes] path");

    expect(paths).toHaveLength(1);
    expect(paths[0].attributes("d")).toMatch(/^M /);
    expect(paths[0].attributes("d")).not.toMatch(/NaN|Infinity/);

    const complete = graph();
    expect(complete.wrapper.findAll("[data-commit-graph-lanes] path")).toHaveLength(2);
  });

  it("redraws only the visible SVG window after regaining focus without waiting for a scroll", async () => {
    let frame: FrameRequestCallback | undefined;
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      frame = callback;
      return 1;
    });
    vi.stubGlobal("requestAnimationFrame", requestFrame);
    const history = Array.from({ length: 1600 }, (_, index) => {
      const sha = (index + 1).toString(16).padStart(40, "0");
      const parent = (index + 2).toString(16).padStart(40, "0");
      return commit(sha, `Commit ${index}`, index < 1599 ? [parent] : [], index === 0 ? ["main"] : []);
    });
    const { wrapper } = graph({ commits: history, headSha: history[0].sha, hasMore: true });
    const scroller = wrapper.get(".commit-scroll").element as HTMLElement;
    let height = 420;
    Object.defineProperties(scroller, { clientHeight: { get: () => height }, scrollHeight: { value: 60_000 } });
    await nextTick();
    const lanes = () => wrapper.get("[data-commit-graph-lanes]").element;
    expect(Number(lanes().getAttribute("viewBox")!.split(" ")[3])).toBeLessThan(2000);
    const before = lanes();

    scroller.scrollTop = 12_000;
    height = 740;
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(requestFrame).toHaveBeenCalledTimes(1);
    frame?.(0);
    await nextTick();

    expect(lanes()).not.toBe(before);
    const [, svgTop, , svgHeight] = lanes().getAttribute("viewBox")!.split(" ").map(Number);
    expect(svgTop).toBeGreaterThan(10_000);
    expect(svgTop).toBeLessThan(scroller.scrollTop);
    expect(svgTop + svgHeight).toBeGreaterThanOrEqual(scroller.scrollTop + height);
    expect(svgHeight).toBeLessThan(2000);
    expect(scroller.scrollTop).toBe(12_000);
    expect(wrapper.emitted("loadMore")).toBeUndefined();
  });
});
