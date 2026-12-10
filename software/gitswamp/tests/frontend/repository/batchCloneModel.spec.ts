import { describe, expect, it, vi } from "vitest";
import {
  cloneParentFolder,
  compareCandidates,
  dedupeCandidates,
  describeCloneError,
  filterCandidates,
  groupCandidates,
  isSshCloneUrl,
  relevanceRank,
  resolveCandidateCloneUrl,
  roleFilterMatches,
  runCloneQueue,
  searchTerms,
  sortCandidates,
  viewerRoleFromGithub,
  viewerRoleLabel,
  type CloneQueueItem,
  type OrganisationRepoCandidate,
} from "@/features/repository/batch-clone/batchClone";

function repo(fullName: string, extra: Partial<OrganisationRepoCandidate> = {}): OrganisationRepoCandidate {
  const [ownerName, repoName] = fullName.split("/") as [string, string];
  return {
    id: `github:${fullName}`.toLowerCase(),
    provider: "github",
    fullName,
    ownerName,
    repoName,
    ownerType: "organization",
    accessSource: "connected",
    cloneUrlHttps: `https://github.com/${fullName}.git`,
    cloneUrlSsh: `git@github.com:${fullName}.git`,
    webUrl: `https://github.com/${fullName}`,
    description: "",
    isPrivate: false,
    stars: 0,
    viewerRole: "read",
    ...extra,
  };
}

function queueItem(id: string): CloneQueueItem {
  return { id, label: id, url: `https://example.com/${id}.git`, parent: "/repos", token: null, status: "queued", percent: 0, message: "" };
}

describe("roles", () => {
  it("maps GitHub permissions and ownership", () => {
    expect(viewerRoleFromGithub({ owner_login: "Ana", viewer_login: "ana" })).toBe("owner");
    expect(viewerRoleFromGithub({ viewer_permission: "admin" })).toBe("admin");
    expect(viewerRoleFromGithub({ viewer_permission: "maintain" })).toBe("maintain");
    expect(viewerRoleFromGithub({ viewer_permission: "push" })).toBe("write");
    expect(viewerRoleFromGithub({ viewer_permission: "triage" })).toBe("read");
    expect(viewerRoleFromGithub({ is_public_search_result: true })).toBe("public");
    expect(viewerRoleFromGithub({})).toBe("read");
  });

  it("labels roles and filters admin / contributor access", () => {
    expect(["owner", "admin", "maintain", "write", "read", "public"].map(role => viewerRoleLabel(role as never)))
      .toEqual(["owner", "admin", "maintainer", "contributor", "member", "public"]);
    expect(roleFilterMatches("maintain", "admin")).toBe(true);
    expect(roleFilterMatches("write", "admin")).toBe(false);
    expect(roleFilterMatches("write", "contributor")).toBe(true);
    expect(roleFilterMatches("read", "contributor")).toBe(false);
    expect(roleFilterMatches("public", "any")).toBe(true);
  });
});

describe("ranking", () => {
  it("splits search terms", () => {
    expect(searchTerms(" Acme, API/web ;x ")).toEqual(["acme", "api", "web", "x"]);
  });

  it("ranks exact organisation matches before name matches and loose matches", () => {
    const terms = searchTerms("acme");
    expect(relevanceRank(repo("acme/tool"), terms)).toBe(0);
    expect(relevanceRank(repo("acmecorp/tool"), terms)).toBe(1);
    expect(relevanceRank(repo("other/acme-cli"), terms)).toBe(2);
    expect(relevanceRank(repo("other/tool", { description: "for acme" }), terms)).toBe(3);
    expect(relevanceRank(repo("other/tool"), terms)).toBe(6);
    expect(relevanceRank(repo("other/tool"), [])).toBe(2);
    expect(relevanceRank(repo("other/tool", { accessSource: "public" }), [])).toBe(5);
  });

  it("prefers repositories you can push to, organisations and stars within the same relevance", () => {
    const items = [
      repo("acme/public", { accessSource: "public", viewerRole: "public", stars: 900 }),
      repo("acme/read", { viewerRole: "read", stars: 50 }),
      repo("acme/admin", { viewerRole: "admin" }),
      repo("acme/write", { viewerRole: "write" }),
      repo("acme/personal", { viewerRole: "write", ownerType: "user" }),
      repo("acme/write-popular", { viewerRole: "write", stars: 10 }),
    ];
    expect(sortCandidates(items, "acme").map(item => item.repoName)).toEqual([
      "admin",
      "write-popular",
      "write",
      "personal",
      "read",
      "public",
    ]);
    expect(sortCandidates(items, "", "name-asc")[0]!.repoName).toBe("admin");
    expect(sortCandidates(items, "", "stars-desc")[0]!.repoName).toBe("public");
    expect(compareCandidates(repo("acme/a"), repo("acme/b"), [])).toBeLessThan(0);
  });

  it("merges duplicates keeping the stronger access", () => {
    const merged = dedupeCandidates([
      repo("acme/api", { accessSource: "public", viewerRole: "public", stars: 40 }),
      repo("acme/api", { viewerRole: "write", stars: 3 }),
      repo("acme/api", { viewerRole: "read" }),
      repo("acme/web"),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ accessSource: "connected", viewerRole: "write", stars: 40 });
  });
});

describe("filters and groups", () => {
  const items = [
    repo("acme/api", { isPrivate: true, viewerRole: "admin" }),
    repo("acme/web", { viewerRole: "write" }),
    repo("other/docs", { accessSource: "public", viewerRole: "public", description: "Docs site" }),
  ];

  it("filters by visibility, role, access and text", () => {
    expect(filterCandidates(items, { visibility: "private", role: "any", localFilter: "" }).map(r => r.repoName)).toEqual(["api"]);
    expect(filterCandidates(items, { visibility: "public", role: "any", localFilter: "" })).toHaveLength(2);
    expect(filterCandidates(items, { visibility: "all", role: "admin", localFilter: "" }).map(r => r.repoName)).toEqual(["api"]);
    expect(filterCandidates(items, { visibility: "all", role: "any", localFilter: "", connectedOnly: true })).toHaveLength(2);
    expect(filterCandidates(items, { visibility: "all", role: "any", localFilter: "docs site" }).map(r => r.repoName)).toEqual(["docs"]);
  });

  it("groups by provider and owner with access counts", () => {
    const groups = groupCandidates(items);
    expect(groups.map(group => group.ownerName)).toEqual(["acme", "other"]);
    expect(groups[0]).toMatchObject({ connectedCount: 2, publicCount: 0, adminCount: 1 });
    expect(groups[1]).toMatchObject({ connectedCount: 0, publicCount: 1, adminCount: 0 });
  });
});

describe("clone targets", () => {
  it("resolves the clone URL for the chosen protocol", () => {
    expect(resolveCandidateCloneUrl(repo("acme/api"), "ssh")).toBe("git@github.com:acme/api.git");
    expect(resolveCandidateCloneUrl(repo("acme/api"), "https")).toBe("https://github.com/acme/api.git");
    expect(resolveCandidateCloneUrl({ cloneUrlHttps: "", cloneUrlSsh: "git@h:x.git" }, "https")).toBe("git@h:x.git");
    expect(isSshCloneUrl("git@github.com:a/b.git")).toBe(true);
    expect(isSshCloneUrl("ssh://git@host/a.git")).toBe(true);
    expect(isSshCloneUrl("https://github.com/a/b.git")).toBe(false);
  });

  it("puts each organisation in its own folder when asked, with the destination's separator", () => {
    expect(cloneParentFolder(" /home/ana/Repos ", "acme", false)).toBe("/home/ana/Repos");
    expect(cloneParentFolder("/home/ana/Repos", "acme", true)).toBe("/home/ana/Repos/acme");
    expect(cloneParentFolder("/home/ana/Repos/", "group/sub", true)).toBe("/home/ana/Repos/group/sub");
    expect(cloneParentFolder("C:\\Users\\ana\\Repos", "acme", true)).toBe("C:\\Users\\ana\\Repos\\acme");
    expect(cloneParentFolder("C:\\Users\\ana\\Repos", "  ", true)).toBe("C:\\Users\\ana\\Repos");
  });
});

describe("clone queue", () => {
  it("describes common git errors", () => {
    expect(describeCloneError("Error: destination path already exists")).toEqual({ status: "skipped", message: "Already cloned here — skipped." });
    expect(describeCloneError("remote: HTTP 403").message).toMatch(/Authentication failed/);
    expect(describeCloneError("Repository not found").message).toMatch(/not found/);
    expect(describeCloneError("could not resolve host").message).toMatch(/Network error/);
    expect(describeCloneError("weird")).toEqual({ status: "failed", message: "weird" });
    expect(describeCloneError(undefined)).toEqual({ status: "failed", message: "Clone failed." });
  });

  it("runs queued items with limited parallelism and records each outcome", async () => {
    const items = [queueItem("a"), queueItem("b"), queueItem("c"), queueItem("d"), { ...queueItem("old"), status: "done" as const }];
    let running = 0;
    let peak = 0;
    const onChange = vi.fn();
    const result = await runCloneQueue(items, 2, async item => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, 5));
      running -= 1;
      if (item.id === "b") throw new Error("destination already exists");
      if (item.id === "c") throw new Error("authentication required");
      return item.id === "d" ? "" : `/repos/${item.id}`;
    }, onChange);

    expect(peak).toBe(2);
    expect(result).toEqual({ done: 3, skipped: 1, failed: 1 });
    expect(items.map(item => item.status)).toEqual(["done", "skipped", "failed", "done", "done"]);
    expect(items[0]).toMatchObject({ percent: 100, message: "Cloned to /repos/a", path: "/repos/a" });
    expect(items[3]!.message).toBe("Cloned.");
    expect(onChange).toHaveBeenCalledTimes(8);
  });

  it("clamps the worker count", async () => {
    const items = Array.from({ length: 10 }, (_, index) => queueItem(String(index)));
    let running = 0;
    let peak = 0;
    await runCloneQueue(items, 50, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise(resolve => setTimeout(resolve, 2));
      running -= 1;
      return "";
    });
    expect(peak).toBe(6);
    expect(await runCloneQueue([], Number.NaN, async () => "")).toEqual({ done: 0, skipped: 0, failed: 0 });
  });
});
