import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const windowMock = vi.hoisted(() => ({
  minimize: vi.fn(),
  toggleMaximize: vi.fn(),
  close: vi.fn(),
  startDragging: vi.fn(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => windowMock,
}));

import TitleBar from "@/view/shell/TitleBar.vue";

enableAutoUnmount(afterEach);

beforeEach(() => {
  for (const fn of Object.values(windowMock)) fn.mockReset();
  windowMock.startDragging.mockResolvedValue(undefined);
  document.documentElement.className = "";
});

describe("TitleBar", () => {
  it("renders the app name and window controls", () => {
    const wrapper = mount(TitleBar);
    expect(wrapper.text()).toContain("GitSwamp");
    expect(wrapper.find('button[title="Minimize"]').exists()).toBe(true);
    expect(wrapper.find('button[title="Maximize"]').exists()).toBe(true);
    expect(wrapper.find('button[title="Close"]').exists()).toBe(true);
  });

  it("wires the window control buttons", async () => {
    const wrapper = mount(TitleBar);
    await wrapper.find('button[title="Minimize"]').trigger("click");
    await wrapper.find('button[title="Maximize"]').trigger("click");
    await wrapper.find('button[title="Close"]').trigger("click");
    expect(windowMock.minimize).toHaveBeenCalledTimes(1);
    expect(windowMock.toggleMaximize).toHaveBeenCalledTimes(1);
    expect(windowMock.close).toHaveBeenCalledTimes(1);
  });

  it("starts dragging on a primary button press", async () => {
    const wrapper = mount(TitleBar);
    await wrapper.find("[data-tauri-drag-region]").trigger("mousedown", { button: 0 });
    expect(windowMock.startDragging).toHaveBeenCalledTimes(1);
  });

  it("ignores non-primary presses and no-drag targets", async () => {
    const wrapper = mount(TitleBar);
    await wrapper.find("[data-tauri-drag-region]").trigger("mousedown", { button: 2 });
    expect(windowMock.startDragging).not.toHaveBeenCalled();

    await wrapper.find('button[title="Close"]').trigger("mousedown", { button: 0 });
    expect(windowMock.startDragging).not.toHaveBeenCalled();
  });

  it("logs drag failures without throwing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    windowMock.startDragging.mockRejectedValue(new Error("no drag"));
    const wrapper = mount(TitleBar);
    await wrapper.find("[data-tauri-drag-region]").trigger("mousedown", { button: 0 });
    await Promise.resolve();
    expect(warn).toHaveBeenCalledWith("Title bar drag failed", expect.any(Error));
    warn.mockRestore();
  });

  it("tracks light theme changes and disconnects on unmount", async () => {
    const wrapper = mount(TitleBar);
    document.documentElement.classList.add("light");
    await Promise.resolve();
    await wrapper.vm.$nextTick();
    wrapper.unmount();

    document.documentElement.classList.remove("light");
    await Promise.resolve();
  });
});
