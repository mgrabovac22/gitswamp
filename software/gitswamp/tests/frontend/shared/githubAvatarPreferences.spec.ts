import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GITHUB_AVATARS_EVENT,
  GITHUB_AVATARS_STORAGE_KEY,
  clearGithubAvatarUrlCache,
  getStoredGithubAvatarsEnabled,
  githubAvatarUrl,
  normalizeGithubAvatarEmail,
  storeGithubAvatarsEnabled,
} from "@/shared/config/githubAvatarPreferences";
import { avatarSvg } from "@/view/commit/graph/graph.utils";

beforeEach(() => {
  localStorage.clear();
  clearGithubAvatarUrlCache();
});

afterEach(() => {
  localStorage.clear();
  clearGithubAvatarUrlCache();
  vi.restoreAllMocks();
});

describe("GitHub avatar preferences", () => {
  it("is disabled by default and persists explicit changes", () => {
    expect(getStoredGithubAvatarsEnabled()).toBe(false);

    storeGithubAvatarsEnabled(true);
    expect(localStorage.getItem(GITHUB_AVATARS_STORAGE_KEY)).toBe("true");
    expect(getStoredGithubAvatarsEnabled()).toBe(true);

    storeGithubAvatarsEnabled(false);
    expect(getStoredGithubAvatarsEnabled()).toBe(false);
  });

  it("notifies listeners when the setting changes", () => {
    const listener = vi.fn();
    globalThis.addEventListener(GITHUB_AVATARS_EVENT, listener);
    storeGithubAvatarsEnabled(true);
    globalThis.removeEventListener(GITHUB_AVATARS_EVENT, listener);

    expect(listener).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0]?.[0] as CustomEvent<boolean>).detail).toBe(true);
  });
});

describe("GitHub avatar URLs", () => {
  it("normalizes usable commit emails and rejects empty or malformed values", () => {
    expect(normalizeGithubAvatarEmail("  Linus@Example.COM ")).toBe("linus@example.com");
    expect(normalizeGithubAvatarEmail("<linus@example.com>")).toBe("linus@example.com");
    expect(normalizeGithubAvatarEmail("")).toBeNull();
    expect(normalizeGithubAvatarEmail("not-an-email")).toBeNull();
    expect(normalizeGithubAvatarEmail("two words@example.com")).toBeNull();
  });

  it("builds an email-keyed GitHub avatar URL and reuses the cached value", () => {
    const first = githubAvatarUrl("Linus@Example.com");
    const second = githubAvatarUrl("linus@example.com");

    expect(first).toBe("https://avatars.githubusercontent.com/u/e?email=linus%40example.com&s=40");
    expect(second).toBe(first);
  });

  it("returns null for missing email addresses", () => {
    expect(githubAvatarUrl(null)).toBeNull();
    expect(githubAvatarUrl(undefined)).toBeNull();
    expect(githubAvatarUrl("")).toBeNull();
  });
});

describe("Commit avatar SVG", () => {
  const options = { svgBgOuter: "#111520", svgBgInner: "#1a1f30", colors: ["#8b5cf6"] };

  it("keeps the generated fallback when no profile picture is available", () => {
    const svg = avatarSvg("Linus", 10, 10, 8, "#8b5cf6", options);
    expect(svg).toContain("commit-avatar-pattern");
    expect(svg).not.toContain("commit-avatar-photo");
  });

  it("renders a clipped profile picture above the generated fallback", () => {
    const svg = avatarSvg("Linus", 10, 10, 8, "#8b5cf6", {
      ...options,
      photoUrl: "https://avatars.githubusercontent.com/u/e?email=linus%40example.com&s=40",
    });

    expect(svg).toContain('class="commit-avatar-photo"');
    expect(svg).toContain('href="https://avatars.githubusercontent.com/u/e?email=linus%40example.com&amp;s=40"');
    expect(svg).toContain('width="16"');
    expect(svg).toContain('height="16"');
  });
});
