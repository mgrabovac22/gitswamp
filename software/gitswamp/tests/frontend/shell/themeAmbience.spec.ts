import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ThemeAmbience from "@/view/shell/ThemeAmbience.vue";
import { APP_PALETTE_STORAGE_KEY } from "@/shared/config/theme/preferences";

enableAutoUnmount(afterEach);

beforeEach(() => {
  localStorage.clear();
  delete document.documentElement.dataset.appTheme;
});

describe("ThemeAmbience", () => {
  it("renders no ambience for the default palette", () => {
    const wrapper = mount(ThemeAmbience);
    expect(wrapper.find(".theme-ambience").exists()).toBe(false);
    expect(document.documentElement.dataset.appTheme).toBeUndefined();
  });

  it("uses the stored palette when the dataset has no theme", () => {
    localStorage.setItem(APP_PALETTE_STORAGE_KEY, "kitty");
    const wrapper = mount(ThemeAmbience);
    expect(wrapper.findAll(".theme-ambience__glyph")).toHaveLength(14);
  });

  it("prefers the dataset theme and reacts to changes", async () => {
    document.documentElement.dataset.appTheme = "kitty";
    const wrapper = mount(ThemeAmbience);
    expect(wrapper.findAll(".theme-ambience__glyph")).toHaveLength(14);

    document.documentElement.dataset.appTheme = "anime-sakura";
    await Promise.resolve();
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll(".theme-ambience__glyph")).toHaveLength(16);
    expect(wrapper.find(".theme-crossing").exists()).toBe(true);
  });

  it("renders snow with the santa scene", () => {
    document.documentElement.dataset.appTheme = "snowy";
    const wrapper = mount(ThemeAmbience);
    expect(wrapper.findAll(".theme-ambience__glyph")).toHaveLength(64);
    expect(wrapper.findAll(".theme-ambience__glyph--snow").length).toBe(64);
    expect(wrapper.find(".theme-ambience__santa").exists()).toBe(true);
    expect(wrapper.find(".theme-crossing").attributes("data-crossing")).toBe("snowy");
  });

  it("marks bloom and bounce variants", () => {
    document.documentElement.dataset.appTheme = "lux-special";
    const bloom = mount(ThemeAmbience);
    expect(bloom.findAll(".theme-ambience__glyph--bloom").length).toBe(22);
    bloom.unmount();

    document.documentElement.dataset.appTheme = "toon-town";
    const bounce = mount(ThemeAmbience);
    expect(bounce.findAll(".theme-ambience__glyph--bounce").length).toBe(18);
  });

  it("delegates animated special themes to the scene component", async () => {
    document.documentElement.dataset.appTheme = "signal-rain";
    const wrapper = mount(ThemeAmbience);
    await flushPromises();
    expect(wrapper.find(".theme-ambience").exists()).toBe(false);
  });

  it("disconnects its observer on unmount", async () => {
    document.documentElement.dataset.appTheme = "kitty";
    const wrapper = mount(ThemeAmbience);
    wrapper.unmount();
    document.documentElement.dataset.appTheme = "snowy";
    await Promise.resolve();
  });
});
