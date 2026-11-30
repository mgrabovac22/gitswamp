import { describe, expect, it, vi } from "vitest";
import { useRepositoryTabs } from "@/features/repository/tabs/useRepositoryTabs";
import type { RepoInfo } from "@/types";

function repo(path: string): RepoInfo {
  return { path, name: path.slice(path.lastIndexOf("/") + 1), current_branch: "main", head_sha: "tip", is_clean: true, remotes: [], operation: null };
}

function fixture() {
  const open = vi.fn();
  const tabs = useRepositoryTabs({ openRepository: open });
  const add = (path: string) => {
    tabs.newTab();
    tabs.setActiveTabRepository(repo(path));
    return tabs.activeTabId.value;
  };
  return { ...tabs, open, add };
}

describe("Repository tabs", () => {
  it("starts with a single landing tab that cannot be closed", () => {
    const f = fixture();
    f.closeActiveTab();
    f.closeTab("missing");
    f.reopenClosedTab();
    f.selectAdjacentTab(1);
    expect(f.isLanding.value).toBe(true);
    expect(f.canCloseActiveTab.value).toBe(false);
    expect(f.canReopenClosedTab.value).toBe(false);
    expect(f.open).not.toHaveBeenCalled();
  });

  it("selects a repository in the background and does not reopen an active tab", () => {
    const f = fixture();
    const a = f.add("/repos/a");
    f.add("/repos/b");
    f.selectTab(a);
    f.selectTab(a);
    expect(f.open).toHaveBeenCalledExactlyOnceWith("/repos/a", { optimisticRepoInfo: repo("/repos/a"), background: true });
    expect(f.openReposList.value.map(value => value.name)).toEqual(["a", "b"]);
  });

  it("wraps keyboard navigation in both directions", () => {
    const f = fixture();
    const last = f.add("/repos/a");
    f.selectAdjacentTab(1);
    expect(f.activeTabId.value).toBe("landing");
    f.selectAdjacentTab(-1);
    expect(f.activeTabId.value).toBe(last);
  });

  it("closing the active repository selects its neighbor and allows reopening it", () => {
    const f = fixture();
    const a = f.add("/repos/a");
    const b = f.add("/repos/b");
    f.closeActiveTab();
    expect(f.activeTabId.value).toBe(a);
    expect(f.canReopenClosedTab.value).toBe(true);
    f.reopenClosedTab();
    expect(f.activeTabId.value).toBe(b);
    expect(f.open.mock.calls.map(([path]) => path)).toEqual(["/repos/a", "/repos/b"]);
    expect(f.canReopenClosedTab.value).toBe(false);
  });

  it("does not resurrect a closed tab after its worktree has been removed", () => {
    const f = fixture();
    f.add("/repos/topic");
    f.closeActiveTab();
    const replacement = f.add("/repos/topic");
    f.closeTab(replacement, false);
    expect(f.canReopenClosedTab.value).toBe(false);
  });

  it("uses a landing tab after closing the last repository", () => {
    const f = fixture();
    const last = f.add("/repos/a");
    f.closeTab("landing");
    f.closeTab(last);
    expect(f.tabs.value.map(tab => tab.id)).toEqual(["landing"]);
  });

  it("reorders tabs in both directions while keeping the active tab and repository state", () => {
    const f = fixture();
    const a = f.add("/repos/a");
    const b = f.add("/repos/b");
    const c = f.add("/repos/c");
    f.selectTab(a);

    f.reorderTab(c, 1);
    expect(f.tabs.value.map(tab => tab.id)).toEqual(["landing", c, a, b]);
    expect(f.activeTabId.value).toBe(a);

    f.reorderTab(a, 3);
    expect(f.tabs.value.map(tab => tab.id)).toEqual(["landing", c, b, a]);
    expect(f.activeTabId.value).toBe(a);
    expect(f.openReposList.value.map(value => value.name)).toEqual(["c", "b", "a"]);
    expect(f.open).toHaveBeenCalledTimes(1);
  });

  it("ignores reorder requests with an unknown tab, invalid index or unchanged position", () => {
    const f = fixture();
    const a = f.add("/repos/a");
    const before = f.tabs.value.map(tab => tab.id);

    f.reorderTab("missing", 1);
    f.reorderTab(a, -1);
    f.reorderTab(a, 2);
    f.reorderTab(a, 1);
    expect(f.tabs.value.map(tab => tab.id)).toEqual(before);
    expect(f.open).not.toHaveBeenCalled();
  });

  it("keeps the worktree label only while the tab points to that worktree", () => {
    const f = fixture();
    f.restoreTabs([], "missing");
    expect(f.activeTabId.value).toBe("landing");
    f.restoreTabs([{
      id: "worktree", path: "C:/repos/topic", label: "topic", repo: repo("C:/repos/topic"),
      worktree: { sourcePath: "C:/repos/main", branch: "topic" },
    }]);
    f.setActiveTabRepository(repo("c:/repos/Topic/"));
    expect(f.activeTab.value?.label).toBe("topic");
    f.setActiveTabRepository(repo("/repos/other"));
    expect(f.activeTab.value?.label).toBe("other");
    expect(f.activeTab.value?.worktree).toBeUndefined();
  });
});
