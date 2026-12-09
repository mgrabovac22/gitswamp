import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  relaunch: vi.fn(),
  openUrl: vi.fn(),
  toast: {
    action: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  Channel: class {
    onmessage: ((message: unknown) => void) | null = null;
  },
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: mocks.relaunch }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: mocks.openUrl }));
vi.mock("@/shared/notifications/useToast", () => ({ useToast: () => mocks.toast }));

function updateInfo(overrides: Record<string, unknown> = {}) {
  return {
    tag: "v1.2.3",
    version: "1.2.3",
    currentVersion: "1.2.2",
    name: "GitSwamp 1.2.3",
    notes: "Notes",
    publishedAt: "2026-01-01",
    prerelease: false,
    htmlUrl: "https://example.test/release",
    manifestUrl: "https://example.test/manifest",
    ...overrides,
  };
}

async function load() {
  vi.resetModules();
  const { useAppUpdate } = await import("@/features/updater/useAppUpdate");
  return useAppUpdate();
}

beforeEach(() => {
  localStorage.clear();
  mocks.invoke.mockReset();
  mocks.relaunch.mockReset();
  mocks.openUrl.mockReset();
  for (const fn of Object.values(mocks.toast)) fn.mockReset();
  mocks.relaunch.mockResolvedValue(undefined);
  mocks.openUrl.mockResolvedValue(undefined);
});

describe("useAppUpdate", () => {
  it("starts idle and hidden", async () => {
    const api = await load();
    expect(api.status.value).toBe("idle");
    expect(api.info.value).toBeNull();
    expect(api.isVisible.value).toBe(false);
    expect(api.percent.value).toBeNull();
  });

  it("reports no update available", async () => {
    mocks.invoke.mockResolvedValue(null);
    const api = await load();
    await api.check();
    expect(api.status.value).toBe("none");
    expect(api.info.value).toBeNull();
    expect(api.isVisible.value).toBe(false);
  });

  it("reports an available update and exposes visibility", async () => {
    mocks.invoke.mockResolvedValue(updateInfo());
    const api = await load();
    await api.check();
    expect(api.status.value).toBe("available");
    expect(api.info.value?.tag).toBe("v1.2.3");
    expect(api.isVisible.value).toBe(true);
  });

  it("hides dismissed tags unless forced", async () => {
    localStorage.setItem("gitswamp-dismissed-update", "v1.2.3");
    mocks.invoke.mockResolvedValue(updateInfo());
    const api = await load();
    await api.check();
    expect(api.status.value).toBe("none");

    await api.check(true);
    expect(api.status.value).toBe("available");
  });

  it("reports already installed updates", async () => {
    mocks.invoke.mockResolvedValue(updateInfo({ alreadyInstalled: true }));
    const api = await load();
    await api.check();
    expect(api.status.value).toBe("installed");
    expect(api.isVisible.value).toBe(true);
  });

  it("captures check failures", async () => {
    mocks.invoke.mockRejectedValue(new Error("network down"));
    const api = await load();
    await api.check();
    expect(api.status.value).toBe("error");
    expect(api.errorMessage.value).toBe("network down");
  });

  it("stringifies non-error check failures", async () => {
    mocks.invoke.mockRejectedValue("offline");
    const api = await load();
    await api.check();
    expect(api.errorMessage.value).toBe("offline");
  });

  it("ignores a second check while one is in progress", async () => {
    let release!: (value: unknown) => void;
    mocks.invoke.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const api = await load();
    const first = api.check();
    const second = api.check();
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    release(null);
    await first;
    await second;
  });

  it("installs non-deb updates and relaunches", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "check_for_update") return updateInfo({ downloadSize: 100 });
      return undefined;
    });
    const api = await load();
    await api.check();
    await api.install();

    expect(mocks.invoke).toHaveBeenCalledWith("install_update", { onEvent: expect.anything() });
    expect(mocks.relaunch).toHaveBeenCalled();
    expect(api.status.value).toBe("installed");
  });

  it("keeps installed status when relaunch fails", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "check_for_update") return updateInfo();
      return undefined;
    });
    mocks.relaunch.mockRejectedValue(new Error("installer exited"));
    const api = await load();
    await api.check();
    await api.install();
    expect(api.status.value).toBe("installed");
    expect(api.errorMessage.value).toBe("");
  });

  it("downloads deb packages with progress and opens them", async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === "check_for_update") return updateInfo({ debInstallation: true, downloadSize: 100 });
      if (command === "download_deb_update") {
        const channel = args.onEvent as { onmessage: (message: unknown) => void };
        channel.onmessage({ event: "Started", data: { contentLength: 200 } });
        channel.onmessage({ event: "Progress", data: { chunkLength: 50 } });
        return { path: "/tmp/gitswamp.deb", version: "1.2.3", alreadyInstalled: false };
      }
      if (command === "open_deb_update") return true;
      return undefined;
    });
    const api = await load();
    await api.check();
    await api.install();

    expect(api.status.value).toBe("downloaded");
    expect(api.downloaded.value).toBe(50);
    expect(api.total.value).toBe(200);
    expect(api.percent.value).toBe(25);
    expect(mocks.toast.action).toHaveBeenCalledTimes(1);

    await api.openDownloadedPackage();
    expect(mocks.invoke).toHaveBeenCalledWith("open_deb_update");
    expect(mocks.toast.info).not.toHaveBeenCalled();
  });

  it("keeps a downloaded deb package across repeated checks", async () => {
    mocks.invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === "check_for_update") return updateInfo({ debInstallation: true, downloadSize: 50 });
      if (command === "download_deb_update") return {
        path: "/tmp/keep.deb",
        version: "1.2.3",
        alreadyInstalled: false,
        onEvent: args.onEvent,
      };
      return undefined;
    });
    const api = await load();
    await api.check();
    await api.install();
    expect(api.status.value).toBe("downloaded");

    await api.check();
    expect(api.status.value).toBe("downloaded");
    expect(api.info.value?.tag).toBe("v1.2.3");
  });

  it("handles deb packages that are already installed or missing a path", async () => {
    const api = await load();
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "check_for_update") return updateInfo({ debInstallation: true });
      if (command === "download_deb_update") return { path: null, version: "1.2.3", alreadyInstalled: true };
      return undefined;
    });
    await api.check();
    await api.install();
    expect(api.status.value).toBe("installed");

    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "check_for_update") return updateInfo({ debInstallation: true });
      if (command === "download_deb_update") return { path: null, version: "1.2.3", alreadyInstalled: false };
      return undefined;
    });
    await api.check(true);
    await api.install();
    expect(api.status.value).toBe("available");
    expect(api.errorMessage.value).toBe("The Debian download returned no package path.");
  });

  it("falls back to available when an install fails", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "check_for_update") return updateInfo();
      throw new Error("install failed");
    });
    const api = await load();
    await api.check();
    await api.install();
    expect(api.status.value).toBe("available");
    expect(api.errorMessage.value).toBe("install failed");
  });

  it("does not install without update info or while installing", async () => {
    const api = await load();
    await api.install();
    expect(mocks.invoke).not.toHaveBeenCalled();

    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "check_for_update") return updateInfo();
      return undefined;
    });
    await api.check();
    let release!: () => void;
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "install_update") return new Promise<void>(resolve => { release = resolve; });
      return undefined;
    });
    const installing = api.install();
    await api.install();
    release();
    await installing;
    expect(api.status.value).toBe("installed");
  });

  it("dismisses updates and remembers the tag", async () => {
    mocks.invoke.mockResolvedValue(updateInfo());
    const api = await load();
    await api.check();
    api.dismiss();
    expect(api.status.value).toBe("none");
    expect(localStorage.getItem("gitswamp-dismissed-update")).toBe("v1.2.3");
  });

  it("opens the release page only when an html url exists", async () => {
    const api = await load();
    await api.openReleasePage();
    expect(mocks.openUrl).not.toHaveBeenCalled();

    mocks.invoke.mockResolvedValue(updateInfo());
    await api.check();
    await api.openReleasePage();
    expect(mocks.openUrl).toHaveBeenCalledWith("https://example.test/release");
  });

  it("reports installer failures when opening a downloaded package", async () => {
    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "check_for_update") return updateInfo({ debInstallation: true });
      if (command === "download_deb_update") return { path: "/tmp/a.deb", version: "1.2.3", alreadyInstalled: false };
      if (command === "open_deb_update") return false;
      return undefined;
    });
    const api = await load();
    await api.check();
    await api.install();
    await api.openDownloadedPackage();
    expect(mocks.toast.info).toHaveBeenCalledWith(expect.stringContaining("No package installer opened"), 12000);

    mocks.invoke.mockImplementation(async (command: string) => {
      if (command === "open_deb_update") throw new Error("blocked");
      return undefined;
    });
    await api.openDownloadedPackage();
    expect(mocks.toast.info).toHaveBeenCalledWith(expect.stringContaining("Could not open the installer"), 12000);
  });

  it("reports restart failures", async () => {
    const api = await load();
    mocks.relaunch.mockRejectedValue(new Error("no relaunch"));
    await api.restart();
    expect(mocks.toast.error).toHaveBeenCalledWith(expect.stringContaining("no relaunch"));
  });

  it("exposes the module-level checking helpers", async () => {
    vi.resetModules();
    const mod = await import("@/features/updater/useAppUpdate");
    mocks.invoke.mockResolvedValue(null);
    await mod.checkForAppUpdate();
    expect(mocks.invoke).toHaveBeenCalledWith("check_for_update");
  });
});
