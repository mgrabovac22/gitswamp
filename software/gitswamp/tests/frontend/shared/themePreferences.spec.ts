import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APP_PALETTE_STORAGE_KEY,
  THEME_MODE_STORAGE_KEY,
  applyAppPalettePreference,
  applyThemeModePreference,
  getStoredAppPalettePreference,
  getStoredThemeModePreference,
  storeAppPalettePreference,
  storeThemeModePreference,
} from "@/shared/config/theme/preferences";

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("light");
  delete document.documentElement.dataset.appTheme;
});

afterEach(() => {
  document.documentElement.classList.remove("light");
  delete document.documentElement.dataset.appTheme;
});

describe("theme preferences", () => {
  it("defaults to dark mode and the swamp palette", () => {
    expect(getStoredThemeModePreference()).toBe("dark");
    expect(getStoredAppPalettePreference()).toBe("swamp");
  });

  it("reads valid stored values", () => {
    localStorage.setItem(THEME_MODE_STORAGE_KEY, "light");
    localStorage.setItem(APP_PALETTE_STORAGE_KEY, "github-dark");
    expect(getStoredThemeModePreference()).toBe("light");
    expect(getStoredAppPalettePreference()).toBe("github-dark");
  });

  it("rejects unknown stored values", () => {
    localStorage.setItem(THEME_MODE_STORAGE_KEY, "purple");
    localStorage.setItem(APP_PALETTE_STORAGE_KEY, "not-a-theme");
    expect(getStoredThemeModePreference()).toBe("dark");
    expect(getStoredAppPalettePreference()).toBe("swamp");
  });

  it("applies and stores the theme mode", () => {
    applyThemeModePreference("light");
    expect(document.documentElement.classList.contains("light")).toBe(true);
    storeThemeModePreference("light");
    expect(localStorage.getItem(THEME_MODE_STORAGE_KEY)).toBe("light");

    applyThemeModePreference("dark");
    expect(document.documentElement.classList.contains("light")).toBe(false);
    storeThemeModePreference("dark");
    expect(localStorage.getItem(THEME_MODE_STORAGE_KEY)).toBe("dark");
  });

  it("applies and stores the palette", () => {
    applyAppPalettePreference("github-dark");
    expect(document.documentElement.dataset.appTheme).toBe("github-dark");
    storeAppPalettePreference("github-dark");
    expect(localStorage.getItem(APP_PALETTE_STORAGE_KEY)).toBe("github-dark");
  });
});
