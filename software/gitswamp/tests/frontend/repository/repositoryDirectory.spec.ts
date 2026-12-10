import { beforeEach, describe, expect, it, vi } from "vitest";

const paths = vi.hoisted(() => ({
  home: "/home/ana",
  fail: false,
}));

vi.mock("@tauri-apps/api/path", () => ({
  homeDir: async () => {
    if (paths.fail) throw new Error("no home");
    return paths.home;
  },
  join: async (...parts: string[]) => parts.join(paths.home.includes("\\") ? "\\" : "/"),
}));

import {
  DEFAULT_REPOSITORY_FOLDER_NAME,
  defaultRepositoryDirectory,
  detectHostPlatform,
  directorySeparator,
  isDirectoryForPlatform,
  joinDirectory,
  platformDefaultRepositoryDirectory,
  rememberCloneDirectory,
  sanitizeStoredDirectory,
} from "@/view/repository/repositoryDirectory";

const WINDOWS_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/120";
const MAC_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15";
const LINUX_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15";

beforeEach(() => {
  localStorage.clear();
  paths.home = "/home/ana";
  paths.fail = false;
});

describe("host platform", () => {
  it("detects the OS from the webview user agent", () => {
    expect(detectHostPlatform(WINDOWS_UA)).toBe("windows");
    expect(detectHostPlatform(MAC_UA)).toBe("macos");
    expect(detectHostPlatform(LINUX_UA)).toBe("linux");
    expect(detectHostPlatform("Mozilla/5.0 (X11; CrOS x86_64)")).toBe("linux");
    expect(detectHostPlatform("curl/8")).toBe("unknown");
  });

  it("only reuses folders that belong to the current OS", () => {
    expect(isDirectoryForPlatform("C:\\Repozitoriji", "windows")).toBe(true);
    expect(isDirectoryForPlatform("\\\\server\\share\\repos", "windows")).toBe(true);
    expect(isDirectoryForPlatform("/home/ana/repos", "windows")).toBe(false);
    expect(isDirectoryForPlatform("C:\\Repozitoriji", "linux")).toBe(false);
    expect(isDirectoryForPlatform("~/repos", "macos")).toBe(true);
    expect(isDirectoryForPlatform("relative/repos", "linux")).toBe(false);
    expect(isDirectoryForPlatform("  ", "linux")).toBe(false);
    expect(isDirectoryForPlatform("C:/x", "unknown")).toBe(true);
    expect(isDirectoryForPlatform("/x", "unknown")).toBe(true);
  });

  it("drops a remembered C:\\ folder on Linux and macOS", () => {
    expect(sanitizeStoredDirectory("C:\\Repozitoriji", "linux")).toBeNull();
    expect(sanitizeStoredDirectory(" /srv/repos ", "linux")).toBe("/srv/repos");
    expect(sanitizeStoredDirectory(null, "windows")).toBeNull();
    expect(sanitizeStoredDirectory(undefined, "macos")).toBeNull();
  });
});

describe("joining folders", () => {
  it("keeps the separator the base folder already uses", () => {
    expect(directorySeparator("C:\\Users\\ana", "linux")).toBe("\\");
    expect(directorySeparator("relative\\dir", "linux")).toBe("\\");
    expect(directorySeparator("/home/ana", "windows")).toBe("/");
    expect(directorySeparator("plain", "windows")).toBe("\\");
    expect(directorySeparator("plain", "linux")).toBe("/");
  });

  it("joins segments without doubling separators", () => {
    expect(joinDirectory("/home/ana/", "acme", "/api/")).toBe("/home/ana/acme/api");
    expect(joinDirectory("C:\\Repos\\", "acme")).toBe("C:\\Repos\\acme");
    expect(joinDirectory("C:", "acme")).toBe("C:\\acme");
    expect(joinDirectory("/", "acme")).toBe("/acme");
    expect(joinDirectory("/home/ana", "", "/")).toBe("/home/ana");
  });
});

describe("default clone folder", () => {
  it("uses the home folder of the current OS", async () => {
    expect(await platformDefaultRepositoryDirectory()).toBe(`/home/ana/${DEFAULT_REPOSITORY_FOLDER_NAME}`);
    paths.fail = true;
    expect(await platformDefaultRepositoryDirectory()).toBe("");
  });

  it("prefers the last clone folder when it fits this OS", async () => {
    const posix = !globalThis.navigator.userAgent.toLowerCase().includes("windows");
    rememberCloneDirectory(posix ? " /srv/repos " : " C:\\Repos ");
    expect(await defaultRepositoryDirectory()).toBe(posix ? "/srv/repos" : "C:\\Repos");

    rememberCloneDirectory("   ");
    expect(await defaultRepositoryDirectory()).toBe(posix ? "/srv/repos" : "C:\\Repos");

    rememberCloneDirectory(posix ? "C:\\Repozitoriji" : "/srv/repos");
    expect(await defaultRepositoryDirectory()).toBe(`/home/ana/${DEFAULT_REPOSITORY_FOLDER_NAME}`);
  });
});
