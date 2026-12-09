import { describe, expect, it } from "vitest";
import {
  detectGitIdentityMismatch,
  normalizeIdentityEmail,
  shortenIdentityRemote,
} from "@/features/repository/identity/identityGuard";

describe("normalizeIdentityEmail", () => {
  it("extracts and lowercases the first email address", () => {
    expect(normalizeIdentityEmail("John Doe <John.Doe@Example.COM>")).toBe("john.doe@example.com");
    expect(normalizeIdentityEmail("  jane+git@sub.example.org  ")).toBe("jane+git@sub.example.org");
    expect(normalizeIdentityEmail("not an address")).toBe("not an address");
    expect(normalizeIdentityEmail("   ")).toBe("");
  });
});

describe("detectGitIdentityMismatch", () => {
  it("reports a missing repository email", () => {
    const result = detectGitIdentityMismatch("", "global@example.com", "https://github.com/acme/repo.git");
    expect(result).toEqual({
      currentEmail: "",
      globalEmail: "global@example.com",
      reason: "No Git user.email is configured for this repository.",
      remoteUrl: "https://github.com/acme/repo.git",
      suggestedEmail: "global@example.com",
    });
  });

  it("reports a value without an @ as missing", () => {
    const result = detectGitIdentityMismatch("not-an-email", "global@example.com", "https://github.com/acme/repo.git");
    expect(result?.reason).toContain("No Git user.email");
    expect(result?.suggestedEmail).toBe("global@example.com");
  });

  it("shows no suggestion when the global email matches the current one", () => {
    const result = detectGitIdentityMismatch("same@example.com", "SAME@example.com", "https://github.com/acme/repo.git");
    expect(result).toBeNull();
  });

  it("flags a personal email on a work-hinted repository", () => {
    const result = detectGitIdentityMismatch(
      "jane@gmail.com",
      "jane@acme-corp.com",
      "https://github.com/acme-company/repo.git",
    );
    expect(result).toMatchObject({
      currentEmail: "jane@gmail.com",
      globalEmail: "jane@acme-corp.com",
      reason: "This remote looks like a team or company repository, but the active Git email looks personal.",
      suggestedEmail: "jane@acme-corp.com",
    });
  });

  it("does not suggest a personal global email for a work repository", () => {
    const result = detectGitIdentityMismatch(
      "jane@gmail.com",
      "other@gmail.com",
      "https://github.com/software-studio/repo.git",
    );
    expect(result?.reason).toContain("team or company repository");
    expect(result?.suggestedEmail).toBe("other@gmail.com");
  });

  it("treats self-hosted git hosts as work", () => {
    const result = detectGitIdentityMismatch(
      "jane@gmail.com",
      "",
      "https://git.internal.example.com/team/repo.git",
    );
    expect(result?.reason).toContain("team or company repository");
  });

  it("uses scp-like remotes", () => {
    const result = detectGitIdentityMismatch(
      "jane@gmail.com",
      "",
      "git@github.com:enterprise/repo.git",
    );
    expect(result?.reason).toContain("team or company repository");
  });

  it("flags a mismatched non-personal email when the global email matches the remote domain", () => {
    const result = detectGitIdentityMismatch(
      "worker@other.com",
      "worker@acme.com",
      "https://github.com/acme/repo.git",
    );
    expect(result).toMatchObject({
      reason: "The remote name matches another configured Git email better than the active repository email.",
      suggestedEmail: "worker@acme.com",
    });
  });

  it("does not flag when both emails match the remote domain", () => {
    expect(detectGitIdentityMismatch(
      "me@acme.com",
      "other@acme.com",
      "https://github.com/acme/repo.git",
    )).toBeNull();
  });

  it("flags a work email on a personally-owned remote", () => {
    const result = detectGitIdentityMismatch(
      "worker@acme.com",
      "jane.doe@gmail.com",
      "https://github.com/jane-doe/personal-repo.git",
    );
    expect(result).toMatchObject({
      reason: "This remote looks personal, but the active Git email looks like a work identity.",
      suggestedEmail: "jane.doe@gmail.com",
    });
  });

  it("does not flag a personal-looking email owned by the same person", () => {
    expect(detectGitIdentityMismatch(
      "jane.doe@gmail.com",
      "",
      "https://github.com/jane-doe/personal-repo.git",
    )).toBeNull();
  });

  it("does not flag a public owner that only has one token", () => {
    expect(detectGitIdentityMismatch(
      "jane@gmail.com",
      "",
      "https://github.com/jane/repo.git",
    )).toBeNull();
  });

  it("does not flag work emails on work remotes", () => {
    expect(detectGitIdentityMismatch(
      "worker@acme.com",
      "other@acme.com",
      "https://git.acme.com/group/repo.git",
    )).toBeNull();
  });

  it("handles Azure DevOps remotes with owner tokens", () => {
    const result = detectGitIdentityMismatch(
      "jane@gmail.com",
      "jane@acme.com",
      "https://dev.azure.com/acme-company/project/_git/repo",
    );
    expect(result).not.toBeNull();
    expect(result?.reason).toContain("team or company repository");
  });

  it("ignores malformed remotes instead of throwing", () => {
    expect(() => detectGitIdentityMismatch("jane@gmail.com", "", "not a url")).not.toThrow();
    expect(detectGitIdentityMismatch(
      "worker@acme.com",
      "jane@gmail.com",
      "not a url",
    )).toBeNull();
  });

  it("normalises mixed-case addresses before comparing", () => {
    const result = detectGitIdentityMismatch(
      "Jane@Gmail.com",
      "JANE@ACME.COM",
      "https://github.com/acme-company/repo.git",
    );
    expect(result?.currentEmail).toBe("jane@gmail.com");
    expect(result?.globalEmail).toBe("jane@acme.com");
  });

  it("returns null for empty remotes when the current identity is work", () => {
    expect(detectGitIdentityMismatch("worker@acme.com", "worker@acme.com", "")).toBeNull();
  });
});

describe("shortenIdentityRemote", () => {
  it("shortens https and scp remotes to host/path", () => {
    expect(shortenIdentityRemote("https://github.com/acme/repo.git")).toBe("github.com/acme/repo");
    expect(shortenIdentityRemote("git@github.com:acme/repo.git")).toBe("github.com/acme/repo");
    expect(shortenIdentityRemote("ssh://git@git.example.com:2222/group/sub/repo.git")).toBe(
      "git.example.com/2222/group/sub/repo",
    );
  });

  it("returns invalid short remotes unchanged", () => {
    expect(shortenIdentityRemote("not a url")).toBe("not a url");
    expect(shortenIdentityRemote("   ")).toBe("   ");
  });

  it("truncates long parsed and unparsed remotes", () => {
    const longPath = "group/" + "x".repeat(120);
    const parsed = shortenIdentityRemote(`https://example.com/${longPath}`);
    expect(parsed).toHaveLength(96);
    expect(parsed.endsWith("...")).toBe(true);
    expect(parsed.startsWith("example.com/group/")).toBe(true);

    const unparsed = "y".repeat(120);
    const shortened = shortenIdentityRemote(unparsed);
    expect(shortened).toHaveLength(96);
    expect(shortened.endsWith("...")).toBe(true);
  });
});
