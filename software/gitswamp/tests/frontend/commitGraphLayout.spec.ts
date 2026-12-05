import { describe, expect, it } from "vitest";
import { reactive, ref } from "vue";
import type { CommitInfo, StashInfo, TagInfo } from "@/types";
import { GRAPH_VIEWPORT_EXPANDED_MAX_WIDTH, GRAPH_VIEWPORT_MAX_WIDTH } from "@/view/commit/graph/graph.constants";
import { useCommitGraphLayout } from "@/view/commit/graph/useCommitGraphLayout";

function commit(sha: string, parent_shas: string[] = [], refs: string[] = []): CommitInfo {
  return { sha, short_sha: sha, message: sha, author_name: "Test", author_email: "test@example.invalid", timestamp: 1, time_ago: "now", parent_shas, refs };
}

function fixture(
  commits: CommitInfo[],
  options: Partial<Parameters<typeof useCommitGraphLayout>[0]> = {},
  viewportWidth = ref(GRAPH_VIEWPORT_MAX_WIDTH),
) {
  const rowHeight = ref(32);
  const scrollTop = ref(0);
  const props = reactive({ commits, currentBranch: "main", hasWorkingChanges: false, hasConflicts: false, ...options });
  return { ...useCommitGraphLayout(props, rowHeight, scrollTop, ref(320), ref(24), viewportWidth), rowHeight, scrollTop, props, viewportWidth };
}

describe("Commit graph layout", () => {
  it("handles a fresh repository with no commits", () => {
    const graph = fixture([]);
    expect(graph.visibleNodes.value).toEqual([]);
    expect(graph.visibleEdges.value).toEqual([]);
    expect(graph.totalH.value).toBe(0);
  });

  it("displays an identically named tag and branch as distinct refs", () => {
    const tip = commit("tip", [], ["origin/main", "main", "topic", "origin/HEAD -> origin/main"]);
    const tags: TagInfo[] = [{ name: "main", sha: tip.sha, message: null, is_annotated: false }];
    const graph = fixture([tip], { tags });

    expect(graph.displayRefs(tip).map(({ key }) => key)).toEqual(["branch:main", "branch:topic", "tag:main"]);
    expect(graph.topDisplayRef(tip)).toMatchObject({ key: "branch:main", local: true, remote: true });
    expect(graph.extraDisplayRefCount(tip)).toBe(2);
  });

  it("resolves the branch that owns a lane for selected-commit hints", () => {
    const graph = fixture([
      commit("main-tip", ["feature-tip"], ["main"]),
      commit("feature-tip", ["main-old"], ["feature"]),
      commit("main-old", ["root"]),
      commit("root"),
    ]);

    expect(graph.branchRefForLane(0)).toMatchObject({ kind: "branch", name: "main", local: true });
    expect(graph.branchRefForLane(1)).toBeNull();

    const merged = fixture([
      commit("merge", ["left", "right"], ["main"]),
      commit("right", ["root"], ["topic"]),
      commit("left", ["root"]),
      commit("root"),
    ]);

    expect(merged.branchRefForLane(0)).toMatchObject({ name: "main" });
    expect(merged.branchRefForLane(1)).toMatchObject({ name: "topic" });

    const shared = fixture([commit("tip", [], ["main", "topic"])], { currentBranch: "topic" });
    expect(shared.branchRefForLane(0)).toMatchObject({ name: "topic" });
  });

  it("displays a detached HEAD without treating a remote HEAD alias as a branch", () => {
    const remote = commit("remote", [], ["origin/main", "origin/HEAD -> origin/main"]);
    const selected = commit("selected", [], ["HEAD"]);
    const graph = fixture([remote, selected], { currentBranch: "HEAD" });

    expect(graph.headCommitIndex.value).toBe(1);
    expect(graph.topDisplayRef(selected)).toMatchObject({ key: "branch:HEAD", local: true });
    expect(graph.mergedRefs(remote)).toEqual([{ name: "main", local: false, remote: true }]);
  });

  it("keeps merge parents on distinct lanes and generates finite SVG paths", () => {
    const graph = fixture([
      commit("merge", ["left", "right"], ["main"]),
      commit("right", ["root"], ["topic"]),
      commit("left", ["root"]),
      commit("root"),
    ]);

    const edges = graph.graph.value.edges;
    expect(edges.map(({ fromIndex, toIndex }) => [fromIndex, toIndex])).toEqual([[0, 2], [0, 1], [1, 3], [2, 3]]);
    expect(new Set(edges.slice(0, 2).map(edge => edge.toLane)).size).toBe(2);
    expect(edges.map(graph.ep)).toEqual(edges.map(() => expect.stringMatching(/^M [\d. -]+ [LQ] /)));
    expect(edges.map(graph.ep).join(" ")).not.toMatch(/NaN|Infinity/);
  });

  it("draws a continuation while a parent belongs to a later page", () => {
    const graph = fixture([commit("tip", ["missing"], ["main"])], { hasMore: true });
    const tail = graph.graph.value.continuations;

    expect(tail).toHaveLength(1);
    expect(tail[0]).toMatchObject({ fromIndex: 0, toIndex: 1, fromLane: 0, toLane: 0 });
    expect(graph.visibleContinuations.value).toEqual(tail);

    const path = graph.continuationPath(tail[0]);
    expect(path).toMatch(/^M [\d. -]+ [\d. -]+ L /);
    expect(path).not.toMatch(/NaN|Infinity/);
    expect(Number(path.trim().split(" ").at(-1))).toBeCloseTo(graph.totalH.value - 2);
  });

  it("does not draw a continuation once every commit is loaded", () => {
    const tip = commit("tip", ["missing"], ["main"]);
    const graph = fixture([tip]);

    expect(graph.graph.value.continuations).toEqual([]);
    expect(graph.visibleContinuations.value).toEqual([]);

    graph.props.hasMore = true;
    expect(graph.graph.value.continuations).toHaveLength(1);

    graph.props.commits = [tip, commit("missing")];
    expect(graph.graph.value.continuations).toEqual([]);
    expect(graph.graph.value.edges.map(({ fromIndex, toIndex }) => [fromIndex, toIndex])).toEqual([[0, 1]]);
  });

  it("continues a pending parent while its source is above the visible window", () => {
    const commits = Array.from({ length: 40 }, (_, i) =>
      commit(String(i), i === 35 ? ["pending"] : i < 39 ? [String(i + 1)] : []));
    const graph = fixture(commits, { hasMore: true });
    graph.scrollTop.value = 30 * graph.rowHeight.value;

    const tails = graph.graph.value.continuations;
    expect(tails).toHaveLength(1);
    expect(tails[0].fromIndex).toBe(35);
    expect(graph.visibleContinuations.value).toEqual(tails);

    const path = graph.continuationPath(tails[0]);
    const endY = Number(path.trim().split(" ").at(-1));
    expect(endY).toBeGreaterThan(graph.svgViewport.value.top);
    expect(endY).toBeLessThanOrEqual(graph.totalH.value);
    expect(path).not.toMatch(/NaN|Infinity/);
  });

  it("continues every child lane when several commits share an unloaded parent", () => {
    const commits = [commit("left", ["missing"]), commit("right", ["missing"]), commit("earlier", [])];
    const graph = fixture(commits, { hasMore: true });

    const tails = graph.graph.value.continuations;
    expect(tails.map(({ fromIndex, fromLane, toLane }) => [fromIndex, fromLane, toLane])).toEqual([
      [0, 0, 0],
      [1, 1, 0],
    ]);
    expect(graph.visibleContinuations.value).toEqual(tails);
    expect(tails.map(graph.continuationPath).every(path => !/NaN|Infinity/.test(path))).toBe(true);
  });

  it("only shows a scroll window rather than all nodes in a long history", () => {
    const count = 1_000;
    const commits = Array.from({ length: count }, (_, i) => commit(String(i), i + 1 < count ? [String(i + 1)] : []));
    const graph = fixture(commits);
    graph.scrollTop.value = 500 * graph.rowHeight.value;

    expect(graph.graph.value.nodes).toHaveLength(count);
    expect(graph.visibleNodes.value.length).toBeLessThan(100);
    expect(graph.visibleNodes.value.map(({ idx }) => idx)).toContain(500);
    expect(graph.visibleEdges.value.every(({ fromIndex }) => fromIndex > 0)).toBe(true);
  });

  it("updates row offsets as working changes and conflicts appear or clear", () => {
    const graph = fixture([commit("tip", [], ["main"])]);
    graph.props.hasWorkingChanges = true;
    expect(graph.totalH.value).toBe(64);
    expect(graph.conflictSpineEdge()).toBe("");

    graph.props.hasConflicts = true;
    expect(graph.totalH.value).toBe(96);
    expect(graph.conflictEdge()).toContain(" Q ");
    expect(graph.conflictSpineEdge()).toContain(" L ");

    graph.props.hasWorkingChanges = false;
    expect(graph.wcOffset.value).toBe(32);
    expect(graph.conflictEdge()).not.toContain(" Q ");
  });

  it("allocates independent stash lanes only for visible ancestry", () => {
    const stash = (index: number, parent_sha: string): StashInfo => ({
      index, parent_sha, stash_sha: `stash-${index}`, branch: "main", message: "Draft", timestamp: "",
    });
    const graph = fixture([commit("tip", [], ["main"])], { stashes: [stash(0, "tip"), stash(1, "tip"), stash(2, "not-loaded")] });

    expect(graph.stashesAtCommit(0).map(({ lane, offsetIdx }) => [lane, offsetIdx])).toEqual([[1, 0], [2, 1]]);
    expect(graph.stashNodes.value).toHaveLength(2);
    expect(graph.stashesAtCommit(1)).toEqual([]);
    expect(graph.graphWidth.value).toBeGreaterThan(graph.lx(2));
  });

  it("caps the graph viewport and reports horizontal overflow only for wide graphs", () => {
    const narrow = fixture([commit("tip", [], ["main"])]);
    expect(narrow.graphWidth.value).toBeLessThanOrEqual(GRAPH_VIEWPORT_MAX_WIDTH);
    expect(narrow.graphViewportWidth.value).toBe(narrow.graphWidth.value);
    expect(narrow.graphOverflowWidth.value).toBe(0);

    const stash = (index: number): StashInfo => ({
      index, parent_sha: "tip", stash_sha: `stash-${index}`, branch: "main", message: "Draft", timestamp: "",
    });
    const wide = fixture([commit("tip", [], ["main"])], {
      stashes: Array.from({ length: 20 }, (_, index) => stash(index)),
    });

    expect(wide.graphWidth.value).toBeGreaterThan(GRAPH_VIEWPORT_MAX_WIDTH);
    expect(wide.graphViewportWidth.value).toBe(GRAPH_VIEWPORT_MAX_WIDTH);
    expect(wide.graphOverflowWidth.value).toBe(wide.graphWidth.value - GRAPH_VIEWPORT_MAX_WIDTH);
  });

  it("resizes the graph viewport within its allowed bounds", () => {
    const stash = (index: number): StashInfo => ({
      index, parent_sha: "tip", stash_sha: `stash-${index}`, branch: "main", message: "Draft", timestamp: "",
    });
    const viewportWidth = ref(400);
    const wide = fixture([commit("tip", [], ["main"])], {
      stashes: Array.from({ length: 20 }, (_, index) => stash(index)),
    }, viewportWidth);

    expect(wide.graphViewportMinWidth.value).toBe(GRAPH_VIEWPORT_MAX_WIDTH);
    expect(wide.graphViewportMaxWidth.value).toBe(
      Math.min(wide.graphWidth.value, GRAPH_VIEWPORT_EXPANDED_MAX_WIDTH),
    );
    expect(wide.graphViewportWidth.value).toBe(400);

    viewportWidth.value = 9999;
    expect(wide.graphViewportWidth.value).toBe(wide.graphViewportMaxWidth.value);

    viewportWidth.value = 10;
    expect(wide.graphViewportWidth.value).toBe(wide.graphViewportMinWidth.value);

    const narrow = fixture([commit("tip", [], ["main"])], {}, ref(400));
    expect(narrow.graphWidth.value).toBeLessThan(GRAPH_VIEWPORT_MAX_WIDTH);
    expect(narrow.graphViewportWidth.value).toBe(narrow.graphWidth.value);
  });
});
