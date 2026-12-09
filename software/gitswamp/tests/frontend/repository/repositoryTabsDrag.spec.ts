import { enableAutoUnmount, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import RepositoryTabs from "@/view/repository/RepositoryTabs.vue";
import type { RepoInfo } from "@/types";
import type { RepositoryTab } from "@/features/repository/tabs/repositoryTabs.types";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@/constants/app", () => ({ APP_VERSION: "0.0.0" }));

const repo = (name: string): RepoInfo => ({
  path: `/repos/${name}`, name, current_branch: "main", head_sha: "tip", is_clean: true, remotes: [], operation: null,
});

const tabs: RepositoryTab[] = ["one", "two", "three"].map(name => ({
  id: name, label: name, path: `/repos/${name}`, repo: repo(name),
}));

const tabCenters: Record<string, { left: number; width: number }> = {
  one: { left: 0, width: 100 },
  two: { left: 100, width: 100 },
  three: { left: 200, width: 100 },
};

function boot(activeTabId = "one"): VueWrapper {
  return mount(RepositoryTabs, {
    props: { tabs: tabs.map(tab => ({ ...tab })), activeTabId },
    global: { stubs: { teleport: true } },
  });
}

function pointerEvent(type: string, clientX: number): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    button: { value: 0 },
    clientX: { value: clientX },
    clientY: { value: 10 },
  });
  return event;
}

function keyEvent(key: string): KeyboardEvent {
  return new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true });
}

async function drag(wrapper: VueWrapper, from: string, toX: number) {
  wrapper.get(`[data-tab-id="${from}"]`).element.dispatchEvent(pointerEvent("pointerdown", 250));
  await nextTick();
  window.dispatchEvent(pointerEvent("pointermove", toX));
  await nextTick();
}

function mockTabRects() {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const id = (this as HTMLElement).dataset?.tabId;
    const rect = (id ? tabCenters[id] : undefined) ?? { left: 0, width: 1000 };
    return {
      left: rect.left, right: rect.left + rect.width, top: 0, bottom: 36,
      width: rect.width, height: 36, x: rect.left, y: 0, toJSON: () => ({}),
    } as DOMRect;
  });
}

enableAutoUnmount(afterEach);
afterEach(() => vi.restoreAllMocks());

describe("Repository tab drag reordering", () => {
  it("shows a drop indicator and emits the drop gap after crossing the drag threshold", async () => {
    mockTabRects();
    const wrapper = boot();

    await drag(wrapper, "three", 140);
    expect(wrapper.find(".tab-drop-indicator").exists()).toBe(true);
    expect(wrapper.emitted("selectTab")).toEqual([["three"]]);

    window.dispatchEvent(pointerEvent("pointerup", 140));
    await nextTick();

    expect(wrapper.emitted("reorderTabs")).toEqual([[{ id: "three", toIndex: 1 }]]);
    expect(wrapper.find(".tab-drop-indicator").exists()).toBe(false);

    wrapper.get('[data-tab-id="three"]').element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(wrapper.emitted("selectTab")).toEqual([["three"]]);
  });

  it("draws the indicator after the last tab when hovering past it", async () => {
    mockTabRects();
    const wrapper = boot();

    await drag(wrapper, "one", 900);

    expect(wrapper.find(".tab-drop-indicator").exists()).toBe(true);
    expect(wrapper.get(".tab-drop-indicator").attributes("style")).toContain("left: 299px");

    window.dispatchEvent(pointerEvent("pointerup", 900));
    await nextTick();
    expect(wrapper.emitted("reorderTabs")).toEqual([[{ id: "one", toIndex: 2 }]]);
  });

  it("treats a short movement as a click and does not reorder", async () => {
    const wrapper = boot();

    await drag(wrapper, "three", 252);
    window.dispatchEvent(pointerEvent("pointerup", 252));
    await nextTick();

    expect(wrapper.emitted("reorderTabs")).toBeUndefined();
    wrapper.get('[data-tab-id="three"]').element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await nextTick();
    expect(wrapper.emitted("selectTab")).toEqual([["three"]]);
  });

  it("cancels an active drag on Escape", async () => {
    const wrapper = boot();

    await drag(wrapper, "three", 140);
    expect(wrapper.find(".tab-drop-indicator").exists()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await nextTick();
    window.dispatchEvent(pointerEvent("pointerup", 140));
    await nextTick();

    expect(wrapper.find(".tab-drop-indicator").exists()).toBe(false);
    expect(wrapper.emitted("reorderTabs")).toBeUndefined();
  });

  it("does not start a drag from the close button", async () => {
    const wrapper = boot();
    const close = wrapper.get('[data-tab-id="one"] [data-tab-close]');

    close.element.dispatchEvent(pointerEvent("pointerdown", 40));
    await nextTick();
    window.dispatchEvent(pointerEvent("pointermove", 140));
    await nextTick();
    window.dispatchEvent(pointerEvent("pointerup", 140));
    await nextTick();

    expect(wrapper.find(".tab-drop-indicator").exists()).toBe(false);
    expect(wrapper.emitted("reorderTabs")).toBeUndefined();
  });

  it("reorders with Alt+Arrow keys as a keyboard alternative", async () => {
    const left = boot();
    left.get('[data-tab-id="two"]').element.dispatchEvent(keyEvent("ArrowLeft"));
    await nextTick();
    expect(left.emitted("reorderTabs")).toEqual([[{ id: "two", toIndex: 0 }]]);

    const right = boot();
    right.get('[data-tab-id="one"]').element.dispatchEvent(keyEvent("ArrowRight"));
    await nextTick();
    expect(right.emitted("reorderTabs")).toEqual([[{ id: "one", toIndex: 1 }]]);
  });
});
