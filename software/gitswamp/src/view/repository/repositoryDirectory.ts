import { homeDir, join } from "@tauri-apps/api/path";
import { safeStorageGet, safeStorageSet } from "@/app/storage/safeStorage";

const cloneDirectoryKey = "gitswamp-clone-path";
export const DEFAULT_REPOSITORY_FOLDER_NAME = "Repozitoriji";

export type HostPlatform = "windows" | "macos" | "linux" | "unknown";

/**
 * Best-effort host OS detection from the webview user agent. WebView2 reports
 * "Windows NT", WKWebView "Mac OS X" and WebKitGTK "Linux"/"X11".
 */
export function detectHostPlatform(userAgent: string = globalThis.navigator?.userAgent ?? ""): HostPlatform {
  const ua = userAgent.toLowerCase();
  if (ua.includes("windows")) return "windows";
  if (ua.includes("mac os") || ua.includes("macintosh")) return "macos";
  if (ua.includes("linux") || ua.includes("x11") || ua.includes("cros")) return "linux";
  return "unknown";
}

function isWindowsAbsolutePath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || /^\\\\[^\\]+\\/.test(path);
}

function isPosixAbsolutePath(path: string): boolean {
  return path.startsWith("/") || path.startsWith("~/") || path === "~";
}

/**
 * A remembered folder is only reused on the OS it was chosen on. Earlier
 * versions defaulted batch clone to a hard-coded `C:\Repozitoriji`, which then
 * showed up (and failed) on Linux and macOS.
 */
export function isDirectoryForPlatform(path: string, platform: HostPlatform = detectHostPlatform()): boolean {
  const trimmed = path.trim();
  if (!trimmed) return false;
  if (platform === "unknown") return isWindowsAbsolutePath(trimmed) || isPosixAbsolutePath(trimmed);
  if (platform === "windows") return isWindowsAbsolutePath(trimmed);
  return isPosixAbsolutePath(trimmed);
}

export function sanitizeStoredDirectory(path: string | null | undefined, platform: HostPlatform = detectHostPlatform()): string | null {
  const trimmed = path?.trim() ?? "";
  return trimmed && isDirectoryForPlatform(trimmed, platform) ? trimmed : null;
}

/** The separator a folder already uses, so joined paths stay consistent. */
export function directorySeparator(base: string, platform: HostPlatform = detectHostPlatform()): "\\" | "/" {
  if (isWindowsAbsolutePath(base) || /^[a-zA-Z]:$/.test(base) || (base.includes("\\") && !base.includes("/"))) return "\\";
  if (base.includes("/")) return "/";
  return platform === "windows" ? "\\" : "/";
}

/** Joins path segments using the base folder's own separator. */
export function joinDirectory(base: string, ...segments: string[]): string {
  const separator = directorySeparator(base);
  const cleaned = segments
    .map(segment => segment.replace(/^[\\/]+|[\\/]+$/g, ""))
    .filter(Boolean);
  if (!cleaned.length) return base;
  const trimmedBase = base.length > 1 ? base.replace(/[\\/]+$/, "") : base;
  const prefix = /^[a-zA-Z]:$/.test(trimmedBase) ? `${trimmedBase}${separator}` : trimmedBase;
  const glue = prefix.endsWith(separator) ? "" : separator;
  return `${prefix}${glue}${cleaned.join(separator)}`;
}

/** `~/Repozitoriji` (or `%USERPROFILE%\Repozitoriji`) for the current OS. */
export async function platformDefaultRepositoryDirectory(): Promise<string> {
  try {
    return await join(await homeDir(), DEFAULT_REPOSITORY_FOLDER_NAME);
  } catch {
    return "";
  }
}

export async function defaultRepositoryDirectory(): Promise<string> {
  const lastClone = sanitizeStoredDirectory(safeStorageGet(cloneDirectoryKey));
  if (lastClone) return lastClone;
  return platformDefaultRepositoryDirectory();
}

export function rememberCloneDirectory(path: string) {
  if (path.trim()) safeStorageSet(cloneDirectoryKey, path.trim());
}
