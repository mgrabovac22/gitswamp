import { beforeEach, describe, expect, it } from "vitest";
import { nextTick } from "vue";
import { useRecentRepositories } from "@/features/repository/recent/useRecentRepositories";
import type { RepoInfo } from "@/types";

const KEY = "gitswamp-recent";

function repo(path: string, name = path, branch = "main"): RepoInfo {
  return { name, path, current_branch: branch } as RepoInfo;
}

beforeEach(() => {
  localStorage.clear();
});

describe("useRecentRepositories", () => {
  it("starts empty when nothing is stored", () => {
    expect(useRecentRepositories().recentRepos.value).toEqual([]);
  });

  it("reads stored repositories", () => {
    localStorage.setItem(KEY, JSON.stringify([
      { name: "a", path: "/a", branch: "main" },
      { name: "b", path: "/b", branch: "dev" },
    ]));
    expect(useRecentRepositories().recentRepos.value).toHaveLength(2);
  });

  it("ignores invalid stored data", () => {
    localStorage.setItem(KEY, "{not json");
    expect(useRecentRepositories().recentRepos.value).toEqual([]);
    localStorage.setItem(KEY, JSON.stringify({ path: "/a" }));
    expect(useRecentRepositories().recentRepos.value).toEqual([]);
  });

  it("adds repositories to the front and de-duplicates by path", () => {
    const recent = useRecentRepositories();
    recent.addToRecent(repo("/a", "A", "main"));
    recent.addToRecent(repo("/b", "B", "dev"));
    expect(recent.recentRepos.value.map((item) => item.path)).toEqual(["/b", "/a"]);

    recent.addToRecent(repo("/a", "A renamed", "feature"));
    expect(recent.recentRepos.value[0]).toMatchObject({
      name: "A renamed",
      path: "/a",
      branch: "feature",
    });
    expect(recent.recentRepos.value).toHaveLength(2);
  });

  it("caps the list at 20 repositories", () => {
    const recent = useRecentRepositories();
    for (let index = 0; index < 25; index += 1) {
      recent.addToRecent(repo(`/repo-${index}`));
    }
    expect(recent.recentRepos.value).toHaveLength(20);
    expect(recent.recentRepos.value[0]!.path).toBe("/repo-24");
    expect(recent.recentRepos.value.at(-1)!.path).toBe("/repo-5");
  });

  it("removes and clears repositories", () => {
    const recent = useRecentRepositories();
    recent.addToRecent(repo("/a"));
    recent.addToRecent(repo("/b"));
    recent.removeRecent("/a");
    expect(recent.recentRepos.value.map((item) => item.path)).toEqual(["/b"]);
    recent.removeRecent("/missing");
    expect(recent.recentRepos.value).toHaveLength(1);
    recent.clearRecent();
    expect(recent.recentRepos.value).toEqual([]);
  });

  it("persists changes to storage", async () => {
    const recent = useRecentRepositories();
    recent.addToRecent(repo("/a", "A", "main"));
    await nextTick();
    expect(JSON.parse(localStorage.getItem(KEY) ?? "[]")).toEqual([
      { name: "A", path: "/a", branch: "main" },
    ]);

    recent.clearRecent();
    await nextTick();
    expect(JSON.parse(localStorage.getItem(KEY) ?? "[]")).toEqual([]);
  });
});
