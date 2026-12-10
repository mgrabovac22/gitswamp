import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_THEME_OPTIONS } from "@/shared/config/theme/themeCatalog";

// Vitest runs from the package root (software/gitswamp).
const stylesDir = resolve(process.cwd(), "src/styles");
const themeCss = readFileSync(resolve(stylesDir, "theme.css"), "utf8");
const specialCss = readFileSync(resolve(stylesDir, "specialThemes.css"), "utf8");

const HIGH_CONTRAST_DARK_THEMES = [
  "eva-dark",
  "carbon-contrast",
  "high-contrast-dark",
  "glacier-night",
  "ember-slate",
  "moonlit-plum",
  "jade-ink",
  "indigo-terminal",
] as const;

function findThemeBlock(id: string): string | undefined {
  const selector = `html[data-app-theme="${id}"]`;
  const start = themeCss.indexOf(`${selector} {`);
  if (start < 0) return undefined;
  const open = themeCss.indexOf("{", start);
  return themeCss.slice(open + 1, themeCss.indexOf("}", open));
}

function themeBlock(id: string): string {
  const block = findThemeBlock(id);
  if (block === undefined) throw new Error(`No CSS block for theme ${id}`);
  return block;
}

function token(block: string, name: string): string {
  const match = block.match(new RegExp(String.raw`--${name}:\s*(#[0-9a-fA-F]{6})\s*;`));
  if (!match) throw new Error(`Missing --${name}`);
  return match[1]!;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16) / 255);
  const [r, g, b] = channels.map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("theme contrast", () => {
  it("ships a CSS palette for every theme in the catalog", () => {
    const missing = APP_THEME_OPTIONS
      .map(option => option.id)
      .filter(id => !themeCss.includes(`data-app-theme="${id}"`) && !specialCss.includes(`data-app-theme="${id}"`));
    expect(missing).toEqual([]);
  });

  it("lists the high-contrast palettes as dark themes", () => {
    for (const id of HIGH_CONTRAST_DARK_THEMES) {
      expect(APP_THEME_OPTIONS.find(option => option.id === id)).toMatchObject({ mode: "dark", group: "dark" });
    }
  });

  it.each(HIGH_CONTRAST_DARK_THEMES)("%s keeps text at WCAG AAA contrast", id => {
    const block = themeBlock(id);
    const background = token(block, "background");
    const popover = token(block, "popover");
    const secondary = token(block, "secondary");
    const foreground = token(block, "foreground");
    const muted = token(block, "muted-foreground");
    const primary = token(block, "primary");
    const primaryForeground = token(block, "primary-foreground");

    expect(luminance(background)).toBeLessThan(0.03);
    expect(contrast(foreground, background)).toBeGreaterThanOrEqual(12);
    expect(contrast(foreground, secondary)).toBeGreaterThanOrEqual(7);
    expect(contrast(muted, background)).toBeGreaterThanOrEqual(7);
    expect(contrast(muted, popover)).toBeGreaterThanOrEqual(7);
    expect(contrast(primary, background)).toBeGreaterThanOrEqual(7);
    expect(contrast(primaryForeground, primary)).toBeGreaterThanOrEqual(7);
  });

  it("keeps every dark palette readable (WCAG AA) where it overrides text colours", () => {
    const failures: string[] = [];
    for (const option of APP_THEME_OPTIONS.filter(item => item.group === "dark")) {
      const block = findThemeBlock(option.id) ?? "";
      if (!/--background:\s*#/.test(block) || !/--foreground:\s*#/.test(block)) continue;
      const ratio = contrast(token(block, "foreground"), token(block, "background"));
      if (ratio < 4.5) failures.push(`${option.id}: ${ratio.toFixed(2)}`);
    }
    expect(failures).toEqual([]);
  });

  it("draws a high-contrast checkbox in light mode", () => {
    expect(themeCss).toMatch(/html\.light input\[type="checkbox"\]\s*\{[^}]*appearance:\s*none/);
    expect(themeCss).toMatch(/html\.light input\[type="checkbox"\]:checked,[\s\S]*?background-color:\s*var\(--primary\)/);
    expect(themeCss).toMatch(/html\.light input\[type="checkbox"\]:focus-visible\s*\{[^}]*outline:/);
  });

  it("scales commit context menu text with every commit font scale", () => {
    const scales = ["tiny", "small", "medium", "largest", "huge", "xlarge", "xxlarge", "xxxlarge", "xxxxlarge"];
    const pxAfter = (needle: string): number => {
      const start = themeCss.indexOf(needle);
      if (start < 0) throw new Error(`Missing rule: ${needle}`);
      const match = themeCss.slice(start + needle.length).match(/(\d+)px/);
      return Number(match?.[1]);
    };
    const sizes = scales.map(scale => pxAfter(`html.font-scale-${scale} {`));
    expect(sizes).toEqual([...sizes].sort((a, b) => a - b));
    for (const [index, scale] of scales.entries()) {
      // The commit message uses text-[11px]; menus must render at the same size.
      expect(pxAfter(String.raw`html.font-scale-${scale} .commit-scroll .text-\[11px\] {`)).toBe(sizes[index]);
    }
  });
});
