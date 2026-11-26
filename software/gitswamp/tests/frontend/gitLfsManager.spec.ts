import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import GitLfsManager from "@/features/repository/GitLfsManager.vue";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const ipc = vi.mocked(invoke);
const repoPath = "/repos/project";

function overview() {
  return {
    version: "git-lfs/3.6.1 (GitHub)", configured: true, snapshot: "reviewed", warnings: [] as string[],
    remotes: ["mirror", "origin"],
    large_files: [{ path: "media/scene.psd", size: 130 * 1024 ** 2 }, { path: "media/film.mp4", size: 2 * 1024 ** 3 }],
    rules: [{ pattern: "*.psd", source: ".gitattributes", tracked: true, lockable: true },
      { pattern: "*.raw", source: "attributes.local", tracked: true, lockable: false },
      { pattern: "*.tmp", source: ".gitattributes", tracked: false, lockable: false }],
    files: [{ name: "checkout.png", size: 32, downloaded: true, checkout: true },
      { name: "cached.bin", size: 2048, downloaded: true, checkout: false },
      { name: "pointer.bin", size: 1024 ** 2, downloaded: false, checkout: false }],
  };
}

function panel(data: ReturnType<typeof overview> | Omit<ReturnType<typeof overview>, "version"> & { version: null } = overview(), requestedFiles?: string[]) {
  ipc.mockImplementation(async command => command === "get_lfs_overview" ? data : undefined);
  const wrapper = mount(GitLfsManager, { props: { repoPath, requestedFiles } });
  const button = (pattern: string | RegExp) => {
    const found = wrapper.findAll("button").find(item => typeof pattern === "string" ? item.text() === pattern : pattern.test(item.text()));
    if (!found) throw new Error(`Missing LFS button ${pattern}`);
    return found;
  };
  return { wrapper, button };
}

enableAutoUnmount(afterEach);
beforeEach(() => { ipc.mockReset(); vi.mocked(openUrl).mockReset(); });

describe("Git LFS Manager", () => {
  it("shows pointer, cached and checked-out files separately with readable sizes", async () => {
    const { wrapper } = panel();
    await flushPromises();
    expect(wrapper.text()).toContain("git-lfs/3.6.1");
    expect(wrapper.get('[data-state="checkout"]').text()).toBe("Checked out");
    expect(wrapper.get('[data-state="cached"]').text()).toBe("Cached");
    expect(wrapper.get('[data-state="pointer"]').text()).toBe("Pointer only");
    for (const size of ["32 B", "2.0 KiB", "1.0 MiB", "130.0 MiB", "2.00 GiB"]) expect(wrapper.text()).toContain(size);
  });

  it("limits a page to 50 rows and resets the page on filtering", async () => {
    const data = overview();
    data.files = Array.from({ length: 51 }, (_, index) => ({ name: `asset-${index}.bin`, size: index, downloaded: false, checkout: false }));
    const { wrapper, button } = panel(data);
    await flushPromises();
    expect(wrapper.findAll("tbody tr")).toHaveLength(50);
    await button("Next").trigger("click");
    expect(wrapper.findAll("tbody tr")).toHaveLength(1);
    await wrapper.get('[aria-label="Filter LFS files"]').setValue(" ASSET-0 ");
    expect(wrapper.findAll("tbody tr")).toHaveLength(1);
    expect(wrapper.get("tbody").text()).toContain("asset-0.bin");
    await wrapper.get('[aria-label="Filter LFS files"]').setValue("unknown");
    expect(wrapper.text()).toContain("No matching files");
  });

  it("preselects only requested oversized files and sends the reviewed snapshot", async () => {
    const { wrapper, button } = panel(overview(), ["media/film.mp4", "not present"]);
    await flushPromises();
    const checks = wrapper.findAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checks.map(item => item.element.checked)).toEqual([false, true]);
    await checks[1].setValue(false);
    expect(button(/Convert & Stage/).attributes("disabled")).toBeDefined();
    await checks[0].setValue(true);
    await button(/Convert & Stage/).trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("convert_staged_lfs", { path: repoPath, snapshot: "reviewed", files: ["media/scene.psd"] });
    expect(wrapper.emitted("changed")).toHaveLength(1);
    expect(wrapper.text()).toContain("No commit created");
  });

  it("caps oversized selection at 100 files and re-enables selection after a deselect", async () => {
    const data = overview();
    data.large_files = Array.from({ length: 102 }, (_, index) => ({ path: `asset-${index}.bin`, size: 130 * 1024 ** 2 }));
    const { wrapper, button } = panel(data);
    await flushPromises();
    const checks = wrapper.findAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checks.filter(item => item.element.checked)).toHaveLength(100);
    expect(checks[100].element.disabled).toBe(true);
    await checks[0].setValue(false);
    await checks[100].setValue(true);
    expect(button(/Convert & Stage/).text()).toContain("100");
  });

  it("allows removing only local rules and requires explicit confirmation", async () => {
    const { wrapper, button } = panel();
    await flushPromises();
    await button(/^Tracking rules/).trigger("click");
    expect(wrapper.text()).toContain("lockable");
    expect(wrapper.text()).not.toContain("*.tmp");
    expect(wrapper.find('[aria-label="Remove *.raw"]').exists()).toBe(false);
    await wrapper.get('[aria-label="Remove *.psd"]').trigger("click");
    await button("Cancel").trigger("click");
    expect(ipc).toHaveBeenCalledOnce();
    await wrapper.get('[aria-label="Remove *.psd"]').trigger("click");
    await button("Remove").trigger("click");
    expect(ipc).toHaveBeenCalledWith("change_lfs_rule", { path: repoPath, pattern: "*.psd", remove: true });
  });

  it("trims a pattern before sending it and leaves failures editable", async () => {
    const { wrapper, button } = panel();
    await flushPromises();
    await button(/^Tracking rules/).trigger("click");
    await wrapper.get('[aria-label="LFS pattern"]').setValue(" *.zip ");
    ipc.mockRejectedValueOnce(new Error("File is locked"));
    await wrapper.get("form").trigger("submit");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("change_lfs_rule", { path: repoPath, pattern: "*.zip", remove: false });
    expect(wrapper.get('[role="alert"]').text()).toContain("File is locked");
    expect(wrapper.get<HTMLInputElement>('[aria-label="LFS pattern"]').element.value).toBe(" *.zip ");
  });

  it("uses origin by default and does not confuse download with upload", async () => {
    const { wrapper, button } = panel();
    await flushPromises();
    const remote = wrapper.get<HTMLSelectElement>('[aria-label="LFS remote"]');
    expect(remote.element.value).toBe("origin");
    await remote.setValue("mirror");
    await button("Download").trigger("click");
    await flushPromises();
    await button("Upload").trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("transfer_lfs", { path: repoPath, remote: "mirror", upload: false });
    expect(ipc).toHaveBeenCalledWith("transfer_lfs", { path: repoPath, remote: "mirror", upload: true });
  });

  it("offers the official installer without attempting to convert files when LFS is unavailable", async () => {
    const { button } = panel({ ...overview(), version: null, configured: false });
    await flushPromises();
    expect(button(/Convert & Stage/).attributes("disabled")).toBeDefined();
    await button("Get Git LFS").trigger("click");
    expect(openUrl).toHaveBeenCalledExactlyOnceWith("https://git-lfs.com/");
    expect(ipc).toHaveBeenCalledOnce();
  });

  it("restricts operations while blocked and makes installation retryable", async () => {
    const { wrapper, button } = panel({ ...overview(), configured: false });
    await flushPromises();
    await wrapper.setProps({ blocked: true });
    expect(button("Set up Git LFS").attributes("disabled")).toBeDefined();
    await wrapper.setProps({ blocked: false });
    await button("Set up Git LFS").trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("setup_lfs", { path: repoPath });
    expect(wrapper.emitted("busy")?.slice(-2)).toEqual([[true], [false]]);
  });
});
