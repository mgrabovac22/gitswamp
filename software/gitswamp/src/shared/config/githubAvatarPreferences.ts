import { safeStorageGet, safeStorageSet } from "@/app/storage/safeStorage";

export const GITHUB_AVATARS_STORAGE_KEY = "gitswamp-github-avatars";
export const GITHUB_AVATARS_EVENT = "gitswamp-github-avatars-changed";
export const GITHUB_AVATAR_PHOTO_SIZE = 40;

const GITHUB_AVATAR_ENDPOINT = "https://avatars.githubusercontent.com/u/e";
const GITHUB_AVATAR_URL_CACHE_LIMIT = 512;
const githubAvatarUrlCache = new Map<string, string>();

export function getStoredGithubAvatarsEnabled(): boolean {
  return safeStorageGet(GITHUB_AVATARS_STORAGE_KEY) === "true";
}

export function storeGithubAvatarsEnabled(enabled: boolean): void {
  safeStorageSet(GITHUB_AVATARS_STORAGE_KEY, String(enabled));
  globalThis.dispatchEvent(new CustomEvent(GITHUB_AVATARS_EVENT, { detail: enabled }));
}

export function normalizeGithubAvatarEmail(email: string | null | undefined): string | null {
  const normalized = (email ?? "").trim().replace(/^</, "").replace(/>$/, "").trim().toLowerCase();
  if (!normalized || normalized.length > 320 || !normalized.includes("@") || /\s/.test(normalized)) {
    return null;
  }
  return normalized;
}

/**
 * GitHub exposes an email-keyed avatar endpoint used by GitHub Desktop. The
 * browser/webview owns image caching, so the app only keeps a small bounded
 * URL cache and never holds decoded image data in JavaScript memory.
 */
export function githubAvatarUrl(
  email: string | null | undefined,
  size = GITHUB_AVATAR_PHOTO_SIZE,
): string | null {
  const normalized = normalizeGithubAvatarEmail(email);
  if (!normalized) {
    return null;
  }

  const cacheKey = `${normalized}|${size}`;
  const cached = githubAvatarUrlCache.get(cacheKey);
  if (cached) {
    // Refresh least-recently-used ordering without unbounded growth.
    githubAvatarUrlCache.delete(cacheKey);
    githubAvatarUrlCache.set(cacheKey, cached);
    return cached;
  }

  const url = `${GITHUB_AVATAR_ENDPOINT}?email=${encodeURIComponent(normalized)}&s=${size}`;
  if (githubAvatarUrlCache.size >= GITHUB_AVATAR_URL_CACHE_LIMIT) {
    const oldestKey = githubAvatarUrlCache.keys().next().value;
    if (oldestKey !== undefined) {
      githubAvatarUrlCache.delete(oldestKey);
    }
  }
  githubAvatarUrlCache.set(cacheKey, url);
  return url;
}

export function clearGithubAvatarUrlCache(): void {
  githubAvatarUrlCache.clear();
}
