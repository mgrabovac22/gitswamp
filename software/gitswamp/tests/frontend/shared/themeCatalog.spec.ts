import { describe, expect, it } from "vitest";
import {
  ANIMATED_SPECIAL_THEMES,
  APP_THEME_OPTIONS,
} from "@/shared/config/theme/themeCatalog";

describe("themeCatalog", () => {
  it("defines ten animated special themes with unique ids", () => {
    expect(ANIMATED_SPECIAL_THEMES).toHaveLength(10);
    expect(new Set(ANIMATED_SPECIAL_THEMES.map((theme) => theme.id)).size).toBe(10);
    for (const theme of ANIMATED_SPECIAL_THEMES) {
      expect(theme.group).toBe("special");
      expect(["dark", "light"]).toContain(theme.mode);
      expect(theme.particles).toBeGreaterThan(0);
      expect(theme.period).toBeGreaterThan(0);
      expect(theme.label.length).toBeGreaterThan(0);
    }
  });

  it("includes every animated theme in the app theme options", () => {
    for (const theme of ANIMATED_SPECIAL_THEMES) {
      const option = APP_THEME_OPTIONS.find((item) => item.id === theme.id);
      expect(option).toMatchObject({
        id: theme.id,
        label: theme.label,
        mode: theme.mode,
        group: "special",
      });
    }
  });

  it("keeps theme option ids unique", () => {
    const ids = APP_THEME_OPTIONS.map((option) => option.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("starts with the swamp dark palette", () => {
    expect(APP_THEME_OPTIONS[0]).toEqual({
      id: "swamp",
      label: "Swamp",
      mode: "dark",
      group: "dark",
    });
  });

  it("keeps modes consistent with their groups", () => {
    for (const option of APP_THEME_OPTIONS) {
      if (option.group === "dark") expect(option.mode).toBe("dark");
      if (option.group === "light") expect(option.mode).toBe("light");
      expect(option.label.trim().length).toBeGreaterThan(0);
    }
  });

  it("contains the expected number of options", () => {
    expect(APP_THEME_OPTIONS).toHaveLength(69);
  });
});
