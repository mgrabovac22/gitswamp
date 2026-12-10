import { describe, expect, it } from "vitest";
import {
  normalizeCloneUrl,
  parseRepositoryLink,
  parseRepositoryLinks,
  repositoryPathFromWebPath,
  repositoryProviderFromHost,
  resolveLinkCloneUrl,
  splitPastedRepositoryText,
} from "@/features/repository/batch-clone/repositoryLinks";

describe("normalizeCloneUrl (issue #27)", () => {
  it("drops trailing slashes from remote URLs and SSH remotes", () => {
    expect(normalizeCloneUrl("https://github.com/acme/api/")).toBe("https://github.com/acme/api");
    expect(normalizeCloneUrl("  https://github.com/acme/api.git//  ")).toBe("https://github.com/acme/api.git");
    expect(normalizeCloneUrl("ssh://git@host:2222/team/repo.git/")).toBe("ssh://git@host:2222/team/repo.git");
    expect(normalizeCloneUrl("git@github.com:acme/api.git/")).toBe("git@github.com:acme/api.git");
  });

  it("leaves local paths, file URLs and URLs with a query untouched", () => {
    expect(normalizeCloneUrl("/srv/git/project/")).toBe("/srv/git/project/");
    expect(normalizeCloneUrl("C:/repos/project/")).toBe("C:/repos/project/");
    expect(normalizeCloneUrl("file:///srv/git/project/")).toBe("file:///srv/git/project/");
    expect(normalizeCloneUrl("https://host/repo/?ref=main")).toBe("https://host/repo/?ref=main");
    expect(normalizeCloneUrl("https://")).toBe("https://");
  });
});

describe("repository providers and web paths", () => {
  it("maps hosts to providers", () => {
    expect(repositoryProviderFromHost("www.GitHub.com")).toBe("github");
    expect(repositoryProviderFromHost("gitlab.com")).toBe("gitlab");
    expect(repositoryProviderFromHost("bitbucket.org")).toBe("bitbucket");
    expect(repositoryProviderFromHost("dev.azure.com")).toBe("azure");
    expect(repositoryProviderFromHost("contoso.visualstudio.com")).toBe("azure");
    expect(repositoryProviderFromHost("git.example.com")).toBe("git");
  });

  it("strips browser-only suffixes from repository paths", () => {
    expect(repositoryPathFromWebPath("github", "/acme/api/tree/main/src")).toBe("acme/api");
    expect(repositoryPathFromWebPath("github", "/acme/api.git")).toBe("acme/api");
    expect(repositoryPathFromWebPath("bitbucket", "/team/repo/src/master/README.md")).toBe("team/repo");
    expect(repositoryPathFromWebPath("gitlab", "/group/sub/project/-/blob/main/x.ts")).toBe("group/sub/project");
    expect(repositoryPathFromWebPath("gitlab", "/group/sub/project")).toBe("group/sub/project");
    expect(repositoryPathFromWebPath("github", "/only-owner")).toBe("");
    expect(repositoryPathFromWebPath("git", "/team/repo?x=1")).toBe("team/repo");
  });
});

describe("parseRepositoryLink", () => {
  it("parses GitHub browser links into HTTPS and SSH clone URLs", () => {
    const link = parseRepositoryLink("https://github.com/acme/web/tree/main")!;
    expect(link).toMatchObject({
      id: "github:github.com/acme/web",
      label: "acme/web",
      owner: "acme",
      name: "web",
      provider: "github",
      cloneUrlHttps: "https://github.com/acme/web.git",
      cloneUrlSsh: "git@github.com:acme/web.git",
      webUrl: "https://github.com/acme/web",
    });
  });

  it("accepts links without a scheme and owner/repo shorthand", () => {
    expect(parseRepositoryLink("github.com/acme/api/")?.label).toBe("acme/api");
    expect(parseRepositoryLink("acme/cli")).toMatchObject({ provider: "github", cloneUrlHttps: "https://github.com/acme/cli.git" });
    expect(parseRepositoryLink("<https://github.com/acme/quoted>")?.name).toBe("quoted");
    expect(parseRepositoryLink("'acme/single'")?.name).toBe("single");
  });

  it("keeps GitLab nested groups", () => {
    const link = parseRepositoryLink("https://gitlab.com/group/sub/project/-/merge_requests/4")!;
    expect(link.owner).toBe("group/sub");
    expect(link.name).toBe("project");
    expect(link.cloneUrlSsh).toBe("git@gitlab.com:group/sub/project.git");
  });

  it("parses Azure DevOps HTTPS, legacy and SSH remotes", () => {
    const modern = parseRepositoryLink("https://dev.azure.com/contoso/Platform/_git/api?path=/src")!;
    expect(modern).toMatchObject({
      provider: "azure",
      label: "contoso/Platform/api",
      cloneUrlHttps: "https://dev.azure.com/contoso/Platform/_git/api",
      cloneUrlSsh: "git@ssh.dev.azure.com:v3/contoso/Platform/api",
    });
    const legacy = parseRepositoryLink("https://contoso.visualstudio.com/Platform/_git/web")!;
    expect(legacy.label).toBe("contoso/Platform/web");
    const ssh = parseRepositoryLink("git@ssh.dev.azure.com:v3/contoso/Platform/api")!;
    expect(ssh.id).toBe(modern.id);
    expect(parseRepositoryLink("https://dev.azure.com/contoso/Platform")).toBeNull();
    expect(parseRepositoryLink("git@ssh.dev.azure.com:v2/contoso")).toBeNull();
  });

  it("keeps SSH remotes exactly as typed and does not invent HTTPS for unknown servers", () => {
    const github = parseRepositoryLink("org-123@github.com:acme/daemon.git/")!;
    expect(github.cloneUrlSsh).toBe("org-123@github.com:acme/daemon.git");
    expect(github.cloneUrlHttps).toBe("https://github.com/acme/daemon.git");

    const custom = parseRepositoryLink("git@git.example.com:team/tool.git")!;
    expect(custom.provider).toBe("git");
    expect(custom.cloneUrlHttps).toBe("");
    expect(resolveLinkCloneUrl(custom, "https")).toBe("git@git.example.com:team/tool.git");

    const withPort = parseRepositoryLink("ssh://git@git.example.com:2222/team/tool.git")!;
    expect(withPort.cloneUrlSsh).toBe("ssh://git@git.example.com:2222/team/tool.git");
    expect(resolveLinkCloneUrl(withPort, "https")).toBe("ssh://git@git.example.com:2222/team/tool.git");
  });

  it("clones unknown HTTPS servers from the pasted address", () => {
    const link = parseRepositoryLink("https://git.example.com:8443/team/tool/")!;
    expect(link.provider).toBe("git");
    expect(link.cloneUrlHttps).toBe("https://git.example.com:8443/team/tool");
    expect(link.webUrl).toBe("https://git.example.com:8443/team/tool");
  });

  it("treats paths and file URLs as local repositories", () => {
    expect(parseRepositoryLink("C:\\repos\\project.git\\")).toMatchObject({ provider: "local", name: "project", cloneUrlHttps: "C:\\repos\\project.git" });
    expect(parseRepositoryLink("/srv/git/tool/")).toMatchObject({ provider: "local", name: "tool" });
    expect(parseRepositoryLink("file:///srv/git/lib.git")).toMatchObject({ provider: "local", name: "lib" });
    expect(parseRepositoryLink("~/code/site")).toMatchObject({ provider: "local", name: "site" });
  });

  it("rejects text that is not a repository", () => {
    expect(parseRepositoryLink("")).toBeNull();
    expect(parseRepositoryLink("hello world")).toBeNull();
    expect(parseRepositoryLink("https://github.com/acme")).toBeNull();
    expect(parseRepositoryLink("https://%zz")).toBeNull();
  });
});

describe("pasted lists", () => {
  it("splits lines and space/comma separated links", () => {
    expect(splitPastedRepositoryText("acme/a\n\n  https://github.com/acme/b , acme/c;acme/d\r\nnot a link")).toEqual([
      "acme/a",
      "https://github.com/acme/b",
      "acme/c",
      "acme/d",
      "not",
      "a",
      "link",
    ]);
  });

  it("keeps a local path with spaces as one entry", () => {
    expect(splitPastedRepositoryText("/home/ana/My Repos/tool\nC:\\My Repos\\tool")).toEqual([
      "/home/ana/My Repos/tool",
      "C:\\My Repos\\tool",
    ]);
  });

  it("de-duplicates the same repository pasted in different forms", () => {
    const result = parseRepositoryLinks([
      "https://github.com/acme/api",
      "git@github.com:acme/api.git",
      "https://github.com/acme/api/tree/main",
      "acme/web",
      "nope!",
    ].join("\n"));
    expect(result.links.map(link => link.label)).toEqual(["acme/api", "acme/web"]);
    expect(result.invalid).toEqual(["nope!"]);
  });

  it("chooses the clone URL for the requested protocol", () => {
    const link = parseRepositoryLink("acme/api")!;
    expect(resolveLinkCloneUrl(link, "ssh")).toBe("git@github.com:acme/api.git");
    expect(resolveLinkCloneUrl(link, "https")).toBe("https://github.com/acme/api.git");
    expect(resolveLinkCloneUrl({ cloneUrlHttps: "/srv/x", cloneUrlSsh: "" }, "ssh")).toBe("/srv/x");
  });
});
