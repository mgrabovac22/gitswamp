import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  cachedSearchProviders,
  clearProviderSearchCache,
  connectedProviders,
  mapAzureRepos,
  mapBitbucketRepos,
  mapGithubRepos,
  mapGitlabRepos,
  providerIsConnected,
  searchProvider,
  searchProviders,
  type ProviderSearchContext,
} from "@/features/repository/batch-clone/providerSearch";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const command = vi.mocked(invoke);

function context(tokens: Record<string, string | null>, azureDomain = "dev.azure.com/contoso"): ProviderSearchContext {
  return { tokenFor: provider => tokens[provider] ?? null, azureDomain };
}

const githubPayload = [
  { full_name: "acme/api", clone_url: "https://github.com/acme/api.git", description: "API", is_private: true, stars: 3, owner_login: "acme", owner_type: "Organization", viewer_permission: "admin" },
  { full_name: "ana/notes", clone_url: "https://github.com/ana/notes.git", description: "", is_private: false, stars: 0, owner_login: "ana", owner_type: "User", viewer_login: "ana" },
  { full_name: "other/lib", clone_url: "https://github.com/other/lib.git", description: "", is_private: false, stars: 9, is_public_search_result: true },
];

beforeEach(() => {
  command.mockReset();
  clearProviderSearchCache();
});

describe("payload mapping", () => {
  it("maps GitHub repositories with roles, access and owner type", () => {
    const [api, notes, lib] = mapGithubRepos(githubPayload);
    expect(api).toMatchObject({ id: "github:acme/api", ownerName: "acme", repoName: "api", viewerRole: "admin", accessSource: "connected", isPrivate: true, cloneUrlSsh: "git@github.com:acme/api.git" });
    expect(notes).toMatchObject({ ownerType: "user", viewerRole: "owner" });
    expect(lib).toMatchObject({ ownerName: "other", accessSource: "public", viewerRole: "public", webUrl: "https://github.com/other/lib" });
  });

  it("maps GitLab nested groups, Bitbucket and Azure", () => {
    const [gitlab] = mapGitlabRepos([{ full_name: "Group / Sub / Tool", path_with_namespace: "group/sub/tool", clone_url_ssh: "git@gitlab.com:group/sub/tool.git", clone_url_https: "https://gitlab.com/group/sub/tool.git", description: "", is_private: true, stars: 1 }]);
    expect(gitlab).toMatchObject({ ownerName: "group/sub", repoName: "tool", webUrl: "https://gitlab.com/group/sub/tool" });
    const [bitbucket] = mapBitbucketRepos([{ full_name: "team/site", clone_url_ssh: "git@bitbucket.org:team/site.git", clone_url_https: "https://bitbucket.org/team/site.git", description: "Site", is_private: false, stars: 0 }]);
    expect(bitbucket).toMatchObject({ provider: "bitbucket", ownerName: "team", repoName: "site" });
    const [azure] = mapAzureRepos([{ full_name: "Platform/api", clone_url_ssh: "git@ssh.dev.azure.com:v3/contoso/Platform/api", clone_url_https: "https://dev.azure.com/contoso/Platform/_git/api.git", description: "", is_private: true, stars: 0 }]);
    expect(azure).toMatchObject({ ownerType: "project", webUrl: "https://dev.azure.com/contoso/Platform/_git/api" });
  });
});

describe("connections", () => {
  it("needs a token, and an organisation for Azure DevOps", () => {
    expect(providerIsConnected("github", context({ github: "t" }))).toBe(true);
    expect(providerIsConnected("gitlab", context({}))).toBe(false);
    expect(providerIsConnected("azure", context({ azure: "t" }, ""))).toBe(false);
    expect(connectedProviders(context({ gitlab: "g", azure: "a" }))).toEqual(["gitlab", "azure"]);
  });
});

describe("searching", () => {
  it("calls each provider's command with its token", async () => {
    command.mockImplementation(async name => (name === "search_github_repos" ? githubPayload : []) as never);
    const ctx = context({ github: "gh", gitlab: "gl", bitbucket: "bb", azure: "az" });
    await searchProvider("github", "acme", ctx, { includePublic: true });
    await searchProvider("gitlab", "acme", ctx, { includePublic: true });
    await searchProvider("bitbucket", "acme", ctx, { includePublic: true });
    await searchProvider("azure", "acme", ctx, { includePublic: true });
    expect(command).toHaveBeenCalledWith("search_github_repos", { token: "gh", query: "acme", includePublic: true, refresh: false });
    expect(command).toHaveBeenCalledWith("search_gitlab_repos", { domain: "gitlab.com", token: "gl", query: "acme" });
    expect(command).toHaveBeenCalledWith("search_bitbucket_repos", { token: "bb", query: "acme" });
    expect(command).toHaveBeenCalledWith("search_azure_repos", { domain: "dev.azure.com/contoso", token: "az", query: "acme" });
  });

  it("explains missing connections", async () => {
    await expect(searchProvider("gitlab", "x", context({}), { includePublic: false })).rejects.toThrow("GitLab is not connected");
    await expect(searchProvider("azure", "x", context({ azure: "t" }, ""), { includePublic: false })).rejects.toThrow("Azure DevOps organisation is not configured");
    await expect(searchProviders([], "x", context({}), { includePublic: false })).rejects.toThrow("No provider is connected");
  });

  it("keeps results from providers that worked and reports the ones that failed", async () => {
    command.mockImplementation(async name => {
      if (name === "search_gitlab_repos") throw new Error("gitlab down");
      return githubPayload as never;
    });
    const result = await searchProviders(["github", "gitlab"], "acme", context({ github: "gh", gitlab: "gl" }), { includePublic: true });
    expect(result.failed).toEqual(["gitlab"]);
    expect(result.repos).toHaveLength(3);

    await expect(searchProviders(["gitlab"], "acme", context({ gitlab: "gl" }), { includePublic: true })).rejects.toThrow("gitlab down");
    command.mockRejectedValue(new Error("boom"));
    await expect(searchProviders(["github", "gitlab"], "acme", context({ github: "gh", gitlab: "gl" }), { includePublic: true }))
      .rejects.toThrow("Search failed for GitHub, GitLab.");
  });

  it("caches per query and token, and refresh skips the cache", async () => {
    command.mockResolvedValue(githubPayload as never);
    const ctx = context({ github: "gh-one" });
    await cachedSearchProviders(["github"], " Acme ", ctx, { includePublic: true });
    await cachedSearchProviders(["github"], "acme", ctx, { includePublic: true });
    expect(command).toHaveBeenCalledTimes(1);

    await cachedSearchProviders(["github"], "acme", context({ github: "gh-two" }), { includePublic: true });
    expect(command).toHaveBeenCalledTimes(2);

    await cachedSearchProviders(["github"], "acme", ctx, { includePublic: false });
    expect(command).toHaveBeenCalledTimes(3);

    await cachedSearchProviders(["github"], "acme", ctx, { includePublic: true, refresh: true });
    expect(command).toHaveBeenCalledTimes(4);
    expect(command).toHaveBeenLastCalledWith("search_github_repos", expect.objectContaining({ refresh: true }));
  });

  it("does not cache a partial failure", async () => {
    command.mockImplementation(async name => {
      if (name === "search_gitlab_repos") throw new Error("down");
      return githubPayload as never;
    });
    const ctx = context({ github: "gh", gitlab: "gl" });
    await cachedSearchProviders(["github", "gitlab"], "acme", ctx, { includePublic: true });
    await cachedSearchProviders(["github", "gitlab"], "acme", ctx, { includePublic: true });
    expect(command.mock.calls.filter(([name]) => name === "search_gitlab_repos")).toHaveLength(2);
  });
});
