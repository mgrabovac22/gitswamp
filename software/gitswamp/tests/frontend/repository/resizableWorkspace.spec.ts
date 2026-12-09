import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import { useResizableWorkspace } from "@/features/repository/workspace/useResizableWorkspace";

enableAutoUnmount(afterEach);

function harness(showTerminal: boolean, preferences: Record<string, string> = {}) {
  localStorage.clear();
  for (const [key, value] of Object.entries(preferences)) localStorage.setItem(key, value);
  const visible = ref(showTerminal);
  let api!: ReturnType<typeof useResizableWorkspace>;
  const wrapper = mount(defineComponent({
    setup() {
      api = useResizableWorkspace(() => visible.value);
      return () => h("div");
    },
  }));
  return { wrapper, api, visible };
}

function mouse(type: string, x: number, y = 0) {
  window.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true }));
}

beforeEach(() => {
  localStorage.clear();
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
});

afterEach(() => {
  localStorage.clear();
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  vi.useRealTimers();
});

describe("useResizableWorkspace", () => {
  it("starts from the stored widths and falls back for invalid preferences", () => {
    const withDefaults = harness(false);
    expect(withDefaults.api.sidebarWidth.value).toBe(224);
    expect(withDefaults.api.detailsWidth.value).toBe(320);
    expect(withDefaults.api.logsWidth.value).toBe(360);
    expect(withDefaults.api.terminalPanelStyle.value).toEqual({ height: "240px" });
    expect(withDefaults.api.contentAreaStyle.value).toBeUndefined();
    withDefaults.wrapper.unmount();

    const configured = harness(true, {
      "gitswamp-sidebar-width": "300",
      "gitswamp-details-width": "480",
      "gitswamp-logs-width": "500",
      "gitswamp-terminal-height": "250",
    });
    expect(configured.api.sidebarWidth.value).toBe(300);
    expect(configured.api.detailsWidth.value).toBe(480);
    expect(configured.api.logsWidth.value).toBe(500);
    expect(configured.api.contentAreaStyle.value).toEqual({ height: "calc(100% - 250px)" });
    configured.wrapper.unmount();

    const invalid = harness(false, {
      "gitswamp-sidebar-width": "not-a-number",
      "gitswamp-details-width": "-10",
      "gitswamp-logs-width": "0",
      "gitswamp-terminal-height": "",
    });
    expect(invalid.api.sidebarWidth.value).toBe(224);
    expect(invalid.api.detailsWidth.value).toBe(320);
    expect(invalid.api.logsWidth.value).toBe(360);
  });

  it("reacts to the terminal visibility flag", async () => {
    const { api, visible } = harness(false);
    expect(api.contentAreaStyle.value).toBeUndefined();
    visible.value = true;
    await nextTick();
    expect(api.contentAreaStyle.value).toEqual({ height: "calc(100% - 240px)" });
    visible.value = false;
    await nextTick();
    expect(api.contentAreaStyle.value).toBeUndefined();
  });

  it("clamps sidebar resizes and persists the final width", () => {
    const { api } = harness(false);
    api.beginResize("sidebar", new MouseEvent("mousedown", { clientX: 300 }));
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");

    mouse("mousemove", 600);
    expect(api.sidebarWidth.value).toBe(420);
    mouse("mousemove", 0);
    expect(api.sidebarWidth.value).toBe(180);
    mouse("mouseup", 0);
    expect(localStorage.getItem("gitswamp-sidebar-width")).toBe("180");
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
  });

  it("inverts pointer movement for logs and details with their own bounds", () => {
    const { api } = harness(false);

    api.beginResize("logs", new MouseEvent("mousedown", { clientX: 300 }));
    mouse("mousemove", 0);
    expect(api.logsWidth.value).toBe(660);
    mouse("mousemove", 500);
    expect(api.logsWidth.value).toBe(280);
    mouse("mouseup", 500);
    expect(localStorage.getItem("gitswamp-logs-width")).toBe("280");

    api.beginResize("details", new MouseEvent("mousedown", { clientX: 300 }));
    mouse("mousemove", 0);
    expect(api.detailsWidth.value).toBe(620);
    mouse("mousemove", 500);
    expect(api.detailsWidth.value).toBe(260);
    mouse("mouseup", 500);
    expect(localStorage.getItem("gitswamp-details-width")).toBe("260");
  });

  it("resizes the terminal against the workspace height and clamps on window resize", () => {
    const { api } = harness(false);
    api.workspaceColumnRef.value = { clientHeight: 1000 } as HTMLElement;

    api.beginResize("terminal", new MouseEvent("mousedown", { clientY: 500 }));
    expect(document.body.style.cursor).toBe("row-resize");
    mouse("mousemove", 0, 0);
    expect(api.terminalPanelStyle.value).toEqual({ height: "700px" });
    mouse("mousemove", 0, 2000);
    expect(api.terminalPanelStyle.value).toEqual({ height: "140px" });
    mouse("mouseup", 0);
    expect(localStorage.getItem("gitswamp-terminal-height")).toBe("140");

    api.workspaceColumnRef.value = { clientHeight: 300 } as HTMLElement;
    api.terminalPanelStyle.value;
    api.beginResize("terminal", new MouseEvent("mousedown", { clientY: 200 }));
    mouse("mousemove", 0, 0);
    expect(api.terminalPanelStyle.value).toEqual({ height: "210px" });
    mouse("mouseup", 0);

    api.workspaceColumnRef.value = { clientHeight: 200 } as HTMLElement;
    window.dispatchEvent(new Event("resize"));
    expect(api.terminalPanelStyle.value).toEqual({ height: "180px" });
  });

  it("stops tracking after unmount and removes the global listeners", () => {
    const { wrapper, api } = harness(false);
    api.beginResize("sidebar", new MouseEvent("mousedown", { clientX: 300 }));
    expect(document.body.style.cursor).toBe("col-resize");
    wrapper.unmount();
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");

    const width = api.sidebarWidth.value;
    mouse("mousemove", 450);
    mouse("mouseup", 450);
    expect(api.sidebarWidth.value).toBe(width);
    expect(localStorage.getItem("gitswamp-sidebar-width")).toBeNull();
  });

  it("ignores pointer movement without an active resize and end without a target", () => {
    const { api } = harness(false);
    mouse("mousemove", 500);
    mouse("mouseup", 500);
    expect(api.sidebarWidth.value).toBe(224);
    expect(localStorage.getItem("gitswamp-sidebar-width")).toBeNull();
    expect(document.body.style.cursor).toBe("");
  });
});
