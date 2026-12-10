import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import BinaryDiffViewer from "@/shared/ui/BinaryDiffViewer.vue";
import type { BinaryDiffInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);

function png(width = 32, height = 24): Uint8Array {
  const bytes = new Uint8Array(45);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13);
  bytes.set([73, 72, 68, 82], 12);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const side = (id = "blob", size = 45, exists = true) => ({ id, size, exists });
const both = (): BinaryDiffInfo => ({ old: side("before"), new: side("after") });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function mountViewer(props: Partial<InstanceType<typeof BinaryDiffViewer>["$props"]> = {}) {
  const wrapper = mount(BinaryDiffViewer, {
    props: {
      repoPath: "/repo",
      filePath: "assets/logo.png",
      staged: false,
      commitSha: null,
      oldPath: null,
      ...props,
    },
  });
  await flushPromises();
  return wrapper;
}

let createCalls = 0;
let revokeCalls: string[] = [];
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

beforeEach(() => {
  createCalls = 0;
  revokeCalls = [];
  ipc.mockReset();
  URL.createObjectURL = vi.fn(() => `blob:test-${++createCalls}`) as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn((url: string) => { revokeCalls.push(url); }) as unknown as typeof URL.revokeObjectURL;
});

afterEach(() => {
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  vi.restoreAllMocks();
});

describe("BinaryDiffViewer coverage", () => {
  it("renders side-by-side previews, metadata and dimensions on load", async () => {
    ipc.mockImplementation(async (command) => {
      if (command === "get_binary_diff_info") return both();
      if (command === "get_file_bytes") return png().buffer;
      return null;
    });

    const wrapper = await mountViewer();
    expect(wrapper.text()).toContain("logo.png");
    expect(wrapper.text()).toContain("image");
    expect(wrapper.text()).toContain("Previous: 45 B");
    expect(wrapper.text()).toContain("Current: 45 B");

    const imgs = wrapper.findAll("img.binary-diff-image");
    expect(imgs).toHaveLength(2);
    // naturalWidth/naturalHeight are read-only getters, so define them on the instance.
    const loadImage = async (index: number, width: number, height: number) => {
      const element = imgs[index].element as HTMLImageElement;
      Object.defineProperty(element, "naturalWidth", { configurable: true, value: width });
      Object.defineProperty(element, "naturalHeight", { configurable: true, value: height });
      await imgs[index].trigger("load");
    };
    await loadImage(0, 32, 24);
    await loadImage(1, 40, 30);
    await flushPromises();
    expect(wrapper.text()).toContain("32 × 24");
    expect(wrapper.text()).toContain("40 × 30");
  });

  it("shows loading then error and reloads on button click", async () => {
    const info = deferred<BinaryDiffInfo>();
    ipc.mockImplementation(async (command) => {
      if (command === "get_binary_diff_info") return info.promise;
      if (command === "get_file_bytes") return png().buffer;
      return null;
    });

    const wrapper = mount(BinaryDiffViewer, { props: { repoPath: "/repo", filePath: "a.png", staged: false } });
    expect(wrapper.text()).toContain("Loading binary data");

    info.reject(new Error("boom"));
    await flushPromises();
    expect(wrapper.text()).toContain("boom");

    ipc.mockImplementation(async (command) => {
      if (command === "get_binary_diff_info") return both();
      if (command === "get_file_bytes") return png().buffer;
      return null;
    });
    await wrapper.get("button.binary-diff-reload").trigger("click");
    await flushPromises();
    expect(wrapper.text()).not.toContain("boom");
    expect(wrapper.findAll("img.binary-diff-image")).toHaveLength(2);
  });

  it("renders non-image binary notice and size info", async () => {
    ipc.mockImplementation(async (command) => {
      if (command === "get_binary_diff_info") return { old: side("a", 10), new: side("b", 20) };
      return null;
    });
    const wrapper = await mountViewer({ filePath: "archive.zip" });
    expect(wrapper.text()).toContain("Binary file");
    expect(wrapper.text()).toContain("Text diff is not available for this file type.");
    expect(wrapper.text()).toContain("binary");
    // no image bytes requested
    expect(ipc.mock.calls.filter(([c]) => c === "get_file_bytes")).toHaveLength(0);
  });

  it("handles missing, oversized and failed sides with messages and no compare modes", async () => {
    ipc.mockImplementation(async (command) => {
      if (command === "get_binary_diff_info") {
        return { old: side("", 0, false), new: side("big", 11 * 1024 * 1024, true) };
      }
      if (command === "get_file_bytes") return png().buffer;
      return null;
    });
    const wrapper = await mountViewer();
    expect(wrapper.text()).toContain("No previous version");
    expect(wrapper.text()).toContain("File is too large to preview");
    // slider/difference disabled when cannot compare
    const buttons = wrapper.findAll("button.binary-diff-mode");
    expect(buttons).toHaveLength(3);
    const slider = buttons.find((b) => b.text().includes("Slider"));
    const diffBtn = buttons.find((b) => b.text().includes("Difference"));
    expect((slider?.element as HTMLButtonElement).disabled).toBe(true);
    expect((diffBtn?.element as HTMLButtonElement).disabled).toBe(true);
    expect(wrapper.text()).toContain("No previous version to compare.");
    expect(ipc.mock.calls.filter(([c]) => c === "get_file_bytes")).toHaveLength(0);
  });

  it("switches to slider and difference modes and updates slider position", async () => {
    ipc.mockImplementation(async (command) => {
      if (command === "get_binary_diff_info") return both();
      if (command === "get_file_bytes") return png().buffer;
      return null;
    });
    const wrapper = await mountViewer();
    const sliderBtn = wrapper.findAll("button.binary-diff-mode").find((b) => b.text().includes("Slider"));
    await sliderBtn?.trigger("click");
    await flushPromises();
    expect(wrapper.find(".binary-diff-stage").exists()).toBe(true);
    const range = wrapper.get("input.binary-diff-range");
    expect((range.element as HTMLInputElement).value).toBe("50");

    // simulate drag
    const stage = wrapper.get(".binary-diff-stage");
    const el = stage.element as HTMLElement;
    el.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, right: 200, bottom: 100, height: 100, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await stage.trigger("pointerdown", { clientX: 40, pointerId: 1 });
    await stage.trigger("pointermove", { clientX: 100, pointerId: 1 });
    await stage.trigger("pointerup", { clientX: 100, pointerId: 1 });
    await flushPromises();
    expect(Number((wrapper.get("input.binary-diff-range").element as HTMLInputElement).value)).toBe(50);

    const diffBtn = wrapper.findAll("button.binary-diff-mode").find((b) => b.text().includes("Difference"));
    await diffBtn?.trigger("click");
    await flushPromises();
    expect(wrapper.find(".binary-diff-stage--difference").exists()).toBe(true);
    // difference mode has two overlaid images
    expect(wrapper.findAll(".binary-diff-stage-image")).toHaveLength(2);
  });

  it("shows per-side load error and keeps other side visible", async () => {
    ipc.mockImplementation(async (command, args) => {
      if (command === "get_binary_diff_info") return both();
      if (command === "get_file_bytes") {
        const a = args as { side: string };
        if (a.side === "old") return png().buffer;
        throw new Error("Read failed");
      }
      return null;
    });
    const wrapper = await mountViewer();
    // old image present, new shows error message
    expect(wrapper.findAll("img.binary-diff-image")).toHaveLength(1);
    expect(wrapper.text()).toContain("Read failed");
    // comparison hint since canCompare false
    expect(wrapper.text()).toContain("Both images must be available for comparison.");
  });

  it("revokes object URLs on unmount and on refresh when blob changes", async () => {
    let infoCall = 0;
    ipc.mockImplementation(async (command) => {
      if (command === "get_binary_diff_info") {
        infoCall += 1;
        return infoCall === 1 ? both() : { old: side("before"), new: side("changed") };
      }
      if (command === "get_file_bytes") return png().buffer;
      return null;
    });
    const wrapper = await mountViewer();
    expect(createCalls).toBe(2);
    await (wrapper.vm as unknown as { refresh: () => Promise<void> }).refresh();
    await flushPromises();
    // old unchanged reused, new changed => old url kept, new replaced
    expect(revokeCalls.length).toBeGreaterThanOrEqual(1);
    wrapper.unmount();
    expect(revokeCalls.length).toBeGreaterThanOrEqual(2);
  });

  it("handles image decode error by clearing url and showing message", async () => {
    ipc.mockImplementation(async (command) => {
      if (command === "get_binary_diff_info") return { old: side("a", 10), new: side("", 0, false) };
      if (command === "get_file_bytes") return png().buffer;
      return null;
    });
    const wrapper = await mountViewer();
    const img = wrapper.get("img.binary-diff-image");
    // set src attribute to match component state
    (img.element as HTMLImageElement).setAttribute("src", "blob:test-1");
    await img.trigger("error");
    await flushPromises();
    expect(wrapper.text()).toContain("Image could not be decoded by this browser");
  });
});
