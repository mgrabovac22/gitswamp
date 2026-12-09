import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { defineComponent, h, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useFileSecrets } from "@/shared/config/useFileSecrets";
import { SECRET_DETECTOR_EVENT, storeSecretDetectorEnabled } from "@/shared/config/secretDetectorPreferences";
import type { FileStatusInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const ipc = vi.mocked(invoke);

enableAutoUnmount(afterEach);

function mountSecrets(options: {
  repo?: string;
  active?: boolean;
  files?: Array<{ path: string }>;
  staged?: boolean;
}) {
  const repo = ref(options.repo ?? "/repo");
  const files = ref((options.files ?? [{ path: "src/a.ts" }]) as unknown as FileStatusInfo[]);
  const active = ref(options.active ?? true);
  let api!: ReturnType<typeof useFileSecrets>;
  const wrapper = mount(defineComponent({
    setup() {
      api = useFileSecrets(() => repo.value, () => files.value, () => active.value, options.staged);
      return () => h("div");
    },
  }));
  return { wrapper, api, repo, files, active };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  ipc.mockReset();
  ipc.mockImplementation(async () => ({
    findings: [
      { path: "src/a.ts", line: 3, kind: "api-key", tracked: true },
      { path: "src/a.ts", line: 9, kind: "token", tracked: false },
      { path: "src/b.ts", line: 1, kind: "password", tracked: true },
    ],
    scannedFiles: 2,
  }) as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useFileSecrets", () => {
  it("does nothing when the secret detector is disabled", async () => {
    const { api } = mountSecrets({});
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(ipc).not.toHaveBeenCalled();
    expect(api.findingsByPath.value.size).toBe(0);
  });

  it("scans active files and indexes findings by path", async () => {
    storeSecretDetectorEnabled(true);
    const { api } = mountSecrets({ staged: true });
    vi.advanceTimersByTime(6000);
    await flushPromises();

    expect(ipc).toHaveBeenCalledWith("scan_secrets", {
      path: "/repo",
      staged: true,
      filePaths: ["src/a.ts"],
    });
    expect(api.findingsByPath.value.get("src/a.ts")).toEqual(["api-key · line 3", "token · line 9"]);
    expect(api.findingsByPath.value.get("src/b.ts")).toEqual(["password · line 1"]);
  });

  it("skips scanning when inactive, without a repo, or without files", async () => {
    storeSecretDetectorEnabled(true);
    mountSecrets({ active: false });
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(ipc).not.toHaveBeenCalled();

    localStorage.clear();
    storeSecretDetectorEnabled(true);
    mountSecrets({ repo: "" });
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(ipc).not.toHaveBeenCalled();

    localStorage.clear();
    storeSecretDetectorEnabled(true);
    mountSecrets({ files: [] });
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(ipc).not.toHaveBeenCalled();
  });

  it("clears the report when scanning fails", async () => {
    storeSecretDetectorEnabled(true);
    const { api } = mountSecrets({});
    ipc.mockRejectedValue(new Error("scan failed"));
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(api.findingsByPath.value.size).toBe(0);
  });

  it("rescans after the secret detector setting changes", async () => {
    const { api } = mountSecrets({});
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(ipc).not.toHaveBeenCalled();

    storeSecretDetectorEnabled(true);
    globalThis.dispatchEvent(new CustomEvent(SECRET_DETECTOR_EVENT, { detail: true }));
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(ipc).toHaveBeenCalledTimes(1);
    expect(api.findingsByPath.value.size).toBe(2);

    storeSecretDetectorEnabled(false);
    globalThis.dispatchEvent(new CustomEvent(SECRET_DETECTOR_EVENT, { detail: false }));
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(api.findingsByPath.value.size).toBe(0);
  });

  it("clears and reschedules when the repository changes", async () => {
    storeSecretDetectorEnabled(true);
    const { api, repo } = mountSecrets({});
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(api.findingsByPath.value.size).toBe(2);

    repo.value = "/other";
    await flushPromises();
    expect(api.findingsByPath.value.size).toBe(0);

    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(ipc).toHaveBeenLastCalledWith("scan_secrets", expect.objectContaining({ path: "/other" }));
    expect(api.findingsByPath.value.size).toBe(2);
  });

  it("stops scheduling scans after unmount", async () => {
    storeSecretDetectorEnabled(true);
    const { wrapper } = mountSecrets({});
    wrapper.unmount();
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(ipc).not.toHaveBeenCalled();
  });
});
