import { afterEach, describe, expect, it } from "vitest";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { defineComponent, h, nextTick } from "vue";
import { useCompactRowHeight } from "@/view/commit/graph/useCompactRowHeight";
import { useThemeMode } from "@/view/commit/graph/useThemeMode";
import { ROW_HEIGHT_COMPACT, ROW_HEIGHT_NORMAL } from "@/view/commit/graph/graph.constants";

enableAutoUnmount(afterEach);

function mountComposable<T>(composable: () => T) {
  let api!: T;
  const wrapper = mount(defineComponent({
    setup() {
      api = composable();
      return () => h("div");
    },
  }));
  return { wrapper, api };
}

async function flushClassMutations(): Promise<void> {
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

afterEach(() => {
  document.documentElement.classList.remove("compact", "light");
});

describe("useCompactRowHeight", () => {
  it("starts at the normal row height", () => {
    const { api } = mountComposable(useCompactRowHeight);
    expect(api.rowHeight.value).toBe(ROW_HEIGHT_NORMAL);
  });

  it("reacts to compact class changes", async () => {
    const { api } = mountComposable(useCompactRowHeight);
    document.documentElement.classList.add("compact");
    await flushClassMutations();
    expect(api.rowHeight.value).toBe(ROW_HEIGHT_COMPACT);

    document.documentElement.classList.remove("compact");
    await flushClassMutations();
    expect(api.rowHeight.value).toBe(ROW_HEIGHT_NORMAL);
  });

  it("stops observing after unmount", async () => {
    const { wrapper, api } = mountComposable(useCompactRowHeight);
    document.documentElement.classList.add("compact");
    await flushClassMutations();
    expect(api.rowHeight.value).toBe(ROW_HEIGHT_COMPACT);

    wrapper.unmount();
    document.documentElement.classList.remove("compact");
    await flushClassMutations();
    expect(api.rowHeight.value).toBe(ROW_HEIGHT_COMPACT);
  });
});

describe("useThemeMode", () => {
  it("reports dark theme colors by default", () => {
    const { api } = mountComposable(useThemeMode);
    expect(api.isLight.value).toBe(false);
    expect(api.svgBgOuter.value).toBe("#111520");
    expect(api.svgBgInner.value).toBe("#1a1f30");
  });

  it("reacts to the light theme class", async () => {
    const { api } = mountComposable(useThemeMode);
    document.documentElement.classList.add("light");
    await flushClassMutations();
    expect(api.isLight.value).toBe(true);
    expect(api.svgBgOuter.value).toBe("#bcc6d4");
    expect(api.svgBgInner.value).toBe("#cdd5e0");

    document.documentElement.classList.remove("light");
    await flushClassMutations();
    expect(api.isLight.value).toBe(false);
  });

  it("stops observing after unmount", async () => {
    const { wrapper, api } = mountComposable(useThemeMode);
    wrapper.unmount();
    document.documentElement.classList.add("light");
    await flushClassMutations();
    expect(api.isLight.value).toBe(false);
  });
});
