import { describe, expect, it } from "vitest";
import {
  getOriginUrl,
  getTokenForUrl,
  getTokenParam,
  isAuthenticationError,
  isRemoteBehindPushError,
  isRepositoryRulePushError,
  statusHash,
} from "@/domain/git/composables/gitHelpers";
import { createGitState } from "@/domain/git/composables/gitState";
import type { FileStatusInfo, RepoInfo } from "@/types";

function file(overrides: Partial<FileStatusInfo> = {}): FileStatusInfo {
  return {
    path: "src/index.ts",
    status: "modified",
    staged: false,
    ...overrides,
  } as FileStatusInfo;
}

function stateWith(remoteUrl?: string) {
  const state = createGitState();
  if (remoteUrl !== undefined) {
    state.repoInfo.value = {
      path: "/repo",
      name: "repo",
      current_branch: "main",
      is_clean: true,
      head_sha: null,
      remotes: [{ name: "origin", url: remoteUrl, provider: "github" }],
      operation: null,
    } as RepoInfo;
  }
  return state;
}

describe("statusHash", () => {
  it("is empty for an empty list", () => {
    expect(statusHash([])).toBe("");
  });

  it("includes path, status, staged flag and conflict marker for each file", () => {
    const result = statusHash([
      file({ path: "a.ts", status: "modified", staged: true }),
      file({ path: "b.ts", status: "new", staged: false, conflicted: true }),
      file({ path: "c.ts", status: "deleted", staged: false }),
    ]);
    expect(result).toBe("a.ts:modified:true:false|b.ts:new:false:true|c.ts:deleted:false:false");
  });

  it("changes when any tracked field changes", () => {
    const base = statusHash([file()]);
    expect(statusHash([file({ path: "other.ts" })])).not.toBe(base);
    expect(statusHash([file({ status: "new" })])).not.toBe(base);
    expect(statusHash([file({ staged: true })])).not.toBe(base);
    expect(statusHash([file({ conflicted: true })])).not.toBe(base);
  });
});

describe("push error classification", () => {
  it.each([
    "Authentication failed for repository",
    "PERMISSION DENIED (publickey)",
    "fatal: could not read Username for 'https://github.com'",
    "remote: HTTP 401",
    "server returned HTTP 403",
    "requires authentication",
    "Invalid credentials supplied",
  ])("recognises authentication message %s", (message) => {
    expect(isAuthenticationError(message)).toBe(true);
  });

  it("does not treat unrelated commands as authentication failures", () => {
    expect(isAuthenticationError("nothing to commit")).toBe(false);
    expect(isAuthenticationError("")).toBe(false);
  });

  it.each([
    "! [rejected] main -> main (non-fast-forward)",
    "failed to push some refs to 'origin'",
    "Updates were rejected because the tip of your current branch is behind",
    "remote rejected pre-receive hook declined",
  ])("recognises remote-behind message %s", (message) => {
    expect(isRemoteBehindPushError(message)).toBe(true);
  });

  it("does not flag ordinary push success text", () => {
    expect(isRemoteBehindPushError("Everything up-to-date")).toBe(false);
    expect(isRemoteBehindPushError("rejected by formatter")).toBe(false);
  });

  it("requires both 'rejected' and 'push' for the generic branch", () => {
    expect(isRemoteBehindPushError("Updates were rejected because the remote contains work that you do not have")).toBe(false);
    expect(isRemoteBehindPushError("push declined by remote")).toBe(false);
    expect(isRemoteBehindPushError("push rejected by server")).toBe(true);
  });

  it.each([
    "remote: Repository rule violation",
    "Repository rule violations found",
    "protected ref refs/heads/main",
    "Changes must be made through a pull request",
    "push declined due to repository rule",
  ])("recognises repository rule message %s", (message) => {
    expect(isRepositoryRulePushError(message)).toBe(true);
  });

  it("does not classify unrelated messages as repository rules", () => {
    expect(isRepositoryRulePushError("permission denied")).toBe(false);
  });
});

describe("origin and token lookup", () => {
  it("returns the origin URL only when present", () => {
    expect(getOriginUrl(stateWith("https://github.com/acme/repo.git"))).toBe("https://github.com/acme/repo.git");
    expect(getOriginUrl(stateWith())).toBeUndefined();
    const state = createGitState();
    state.repoInfo.value = {
      path: "/repo", name: "repo", current_branch: "main", is_clean: true, head_sha: null,
      remotes: [{ name: "upstream", url: "https://example.com/x", provider: "github" }], operation: null,
    } as RepoInfo;
    expect(getOriginUrl(state)).toBeUndefined();
  });

  it("prefers the github provider token over the legacy token", () => {
    const state = createGitState();
    state.githubToken.value = "legacy";
    expect(getTokenParam(state)).toBe("legacy");
    state.providerTokens.value = { github: "provider" };
    expect(getTokenParam(state)).toBe("provider");
    state.providerTokens.value = { github: "" };
    expect(getTokenParam(state)).toBe("legacy");
  });

  it("falls back to the default token for empty or missing remote URLs", () => {
    const state = createGitState();
    state.githubToken.value = "token";
    expect(getTokenForUrl(state)).toBe("token");
    expect(getTokenForUrl(state, "")).toBe("token");
    expect(getTokenForUrl(state, "   ")).toBe("token");
  });

  it("returns provider-specific tokens for scp-like and https remotes", () => {
    const state = createGitState();
    state.providerTokens.value = {
      bitbucket: "bb",
      azure: "az",
      gitlab: "gl",
    };
    expect(getTokenForUrl(state, "git@bitbucket.org:acme/repo.git")).toBe("bb");
    expect(getTokenForUrl(state, "https://bitbucket.org/acme/repo.git")).toBe("bb");
    expect(getTokenForUrl(state, "git@ssh.dev.azure.com:v3/acme/project/repo")).toBe("az");
    expect(getTokenForUrl(state, "https://dev.azure.com/acme/project/_git/repo")).toBe("az");
    expect(getTokenForUrl(state, "https://visualstudio.com/acme/repo")).toBe("az");
    expect(getTokenForUrl(state, "https://gitlab.com/acme/repo.git")).toBe("gl");
  });

  it("uses hosted GitLab matching and self-hosted tokens", () => {
    const state = createGitState();
    state.providerTokens.value = {
      gitlab: "gl",
      "gitlab-self": "git.example.com|self-token",
    };
    expect(getTokenForUrl(state, "https://git.example.com/group/repo.git")).toBe("self-token");
    expect(getTokenForUrl(state, "https://git.example.com:8443/group/repo.git")).toBe("self-token");
    expect(getTokenForUrl(state, "https://code.gitlab.example.com/group/repo")).toBe("gl");
    expect(getTokenForUrl(state, "https://example.com/gitlab/group/repo")).toBe("gl");
  });

  it("returns malformed self-hosted token values for GitLab-looking hosts", () => {
    const state = createGitState();
    state.providerTokens.value = { "gitlab-self": "not-a-pair", gitlab: "gl" };
    expect(getTokenForUrl(state, "https://code.gitlab.example.com/group/repo")).toBe("not-a-pair");
    expect(getTokenForUrl(state, "https://gitlab.com/group/repo")).toBe("gl");
  });

  it("uses unscoped fallback tokens for unknown hosts and malformed urls", () => {
    const state = createGitState();
    state.githubToken.value = "fallback";
    expect(getTokenForUrl(state, "https://example.com/acme/repo.git")).toBe("fallback");
    expect(getTokenForUrl(state, "not a url")).toBe("fallback");
    expect(getTokenForUrl(state, "mailto:user@example.com")).toBe("fallback");
  });

  it("honours domain matching with protocol and port variations", () => {
    const state = createGitState();
    state.providerTokens.value = { "gitlab-self": "git.example.com|self-token", gitlab: "gl" };
    expect(getTokenForUrl(state, "ssh://git@git.example.com:2222/group/repo.git")).toBe("self-token");
    expect(getTokenForUrl(state, "https://GIT.EXAMPLE.COM/group/repo.git")).toBe("self-token");
  });
});
