import { beforeEach, describe, expect, it } from "vitest";
import { useAppAppearance } from "@/app/preferences/useAppAppearance";
import {
  APP_PALETTE_STORAGE_KEY,
  THEME_MODE_STORAGE_KEY,
} from "@/shared/themePreferences";

const DOCUMENT_CLASSES = [
  "light",
  "compact",
  "dummy-mode",
  "hide-avatars",
  "reduced-motion",
  "diff-wrap-lines",
  "hide-diff-line-numbers",
  "font-scale-tiny",
  "font-scale-small",
  "font-scale-medium",
  "font-scale-largest",
  "font-scale-huge",
  "font-scale-xlarge",
  "font-scale-xxlarge",
  "font-scale-xxxlarge",
  "font-scale-xxxxlarge",
];

function resetDocument(): void {
  localStorage.clear();
  for (const className of DOCUMENT_CLASSES) {
    document.documentElement.classList.remove(className);
  }
  document.documentElement.style.removeProperty("--font-size");
  delete document.documentElement.dataset.appTheme;
}

beforeEach(() => {
  resetDocument();
});

describe("useAppAppearance", () => {
  it("applies default appearance when no preferences are stored", () => {
    const appearance = useAppAppearance();
    expect(appearance.generalFontSize.value).toBe(16);
    expect(appearance.commitNumeric.value).toBe(4);
    expect(document.documentElement.style.getPropertyValue("--font-size")).toBe("16px");
    expect(document.documentElement.classList.contains("font-scale-huge")).toBe(true);
    expect(document.documentElement.classList.contains("light")).toBe(false);
    expect(document.documentElement.dataset.appTheme).toBe("swamp");
    expect(localStorage.getItem("gitswamp-general-font-size")).toBe("16");
    expect(localStorage.getItem("gitswamp-font-size")).toBe("huge");
  });

  it("uses the legacy scale mapping to derive the general font size", () => {
    localStorage.setItem("gitswamp-font-size", "largest");
    const appearance = useAppAppearance();
    expect(appearance.generalFontSize.value).toBe(22);
    expect(appearance.commitNumeric.value).toBe(3);
    expect(document.documentElement.classList.contains("font-scale-largest")).toBe(true);
  });

  it("falls back to 16 for unknown legacy scales", () => {
    localStorage.setItem("gitswamp-font-size", "nonsense");
    const appearance = useAppAppearance();
    expect(appearance.generalFontSize.value).toBe(16);
    expect(appearance.commitNumeric.value).toBe(4);
  });

  it("falls back to 16 for invalid stored numeric font sizes", () => {
    localStorage.setItem("gitswamp-general-font-size", "abc");
    const appearance = useAppAppearance();
    expect(appearance.generalFontSize.value).toBe(16);
  });

  it("clamps stored font sizes into range", () => {
    localStorage.setItem("gitswamp-general-font-size", "99");
    expect(useAppAppearance().generalFontSize.value).toBe(40);

    resetDocument();
    localStorage.setItem("gitswamp-general-font-size", "2");
    expect(useAppAppearance().generalFontSize.value).toBe(10);
  });

  it("applies and clamps font sizes on demand", () => {
    const appearance = useAppAppearance();
    appearance.applyGeneralFontSize(99);
    expect(appearance.generalFontSize.value).toBe(40);
    expect(document.documentElement.style.getPropertyValue("--font-size")).toBe("40px");
    expect(localStorage.getItem("gitswamp-general-font-size")).toBe("40");

    appearance.applyGeneralFontSize(15.6);
    expect(appearance.generalFontSize.value).toBe(16);
    expect(document.documentElement.style.getPropertyValue("--font-size")).toBe("16px");
  });

  it("applies and clamps commit scale classes", () => {
    const appearance = useAppAppearance();
    appearance.applyCommitNumeric(99);
    expect(appearance.commitNumeric.value).toBe(8);
    expect(document.documentElement.classList.contains("font-scale-xxxxlarge")).toBe(true);
    expect(document.documentElement.classList.contains("font-scale-huge")).toBe(false);
    expect(localStorage.getItem("gitswamp-font-size")).toBe("xxxxlarge");

    appearance.applyCommitNumeric(-5);
    expect(appearance.commitNumeric.value).toBe(0);
    expect(document.documentElement.classList.contains("font-scale-tiny")).toBe(true);
    expect(document.documentElement.classList.contains("font-scale-xxxxlarge")).toBe(false);

    appearance.applyCommitNumeric(2.6);
    expect(appearance.commitNumeric.value).toBe(3);
    expect(document.documentElement.classList.contains("font-scale-largest")).toBe(true);
    expect(document.documentElement.classList.contains("font-scale-tiny")).toBe(false);
    expect(localStorage.getItem("gitswamp-font-size")).toBe("largest");
  });

  it("initializes document classes from stored flags", () => {
    localStorage.setItem(THEME_MODE_STORAGE_KEY, "light");
    localStorage.setItem(APP_PALETTE_STORAGE_KEY, "github-dark");
    localStorage.setItem("gitswamp-compact-mode", "true");
    localStorage.setItem("gitswamp-dummy-mode", "true");
    localStorage.setItem("gitswamp-show-avatars", "false");
    localStorage.setItem("gitswamp-reduced-motion", "true");
    localStorage.setItem("gitswamp-wrap-diff-lines", "true");
    localStorage.setItem("gitswamp-show-diff-line-numbers", "false");
    useAppAppearance();
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(document.documentElement.dataset.appTheme).toBe("github-dark");
    expect(document.documentElement.classList.contains("compact")).toBe(true);
    expect(document.documentElement.classList.contains("dummy-mode")).toBe(true);
    expect(document.documentElement.classList.contains("hide-avatars")).toBe(true);
    expect(document.documentElement.classList.contains("reduced-motion")).toBe(true);
    expect(document.documentElement.classList.contains("diff-wrap-lines")).toBe(true);
    expect(document.documentElement.classList.contains("hide-diff-line-numbers")).toBe(true);
  });

  it("does not apply document classes for disabled flags", () => {
    localStorage.setItem("gitswamp-compact-mode", "false");
    localStorage.setItem("gitswamp-show-avatars", "true");
    localStorage.setItem("gitswamp-show-diff-line-numbers", "true");
    useAppAppearance();
    expect(document.documentElement.classList.contains("compact")).toBe(false);
    expect(document.documentElement.classList.contains("hide-avatars")).toBe(false);
    expect(document.documentElement.classList.contains("hide-diff-line-numbers")).toBe(false);
  });
});
