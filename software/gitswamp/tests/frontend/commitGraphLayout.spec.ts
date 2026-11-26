import { describe, expect, it } from "vitest";
import { reactive, ref } from "vue";
import type { CommitInfo, StashInfo, TagInfo } from "@/types";
import { useCommitGraphLayout } from "@/view/commit/graph/useCommitGraphLayout";

function commit(sha: string, parent_shas: string[] = [], refs: string[] = []): CommitInfo {
  return { sha, short_sha: sha, message: sha, author_name: "Test", author_email: "test@example.invalid", timestamp: 1, time_ago: "now", parent_shas, refs };
}

function fixture(commits: CommitInfo[], options: Partial<Parameters<typeof useCommitGraphLayout>[0]> = {}) {
  const rowHeight = ref(32);
  const scrollTop = ref(0);
  const props = reactive({ commits, currentBranch: "main", hasWorkingChanges: false, hasConflicts: false, ...options });
  return { ...useCommitGraphLayout(props, rowHeight, scrollTop, ref(320), ref(24)), rowHeight, scrollTop, props };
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
});
