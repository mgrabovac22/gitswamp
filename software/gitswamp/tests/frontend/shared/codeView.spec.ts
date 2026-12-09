import { describe, expect, it } from "vitest";
import {
  detectLanguageFromPath,
  highlightCode,
  highlightCodeLine,
  highlightFilePreview,
  splitFilePath,
} from "@/shared/config/code-view";

describe("code-view index", () => {
  it("detects languages from file extensions", () => {
    expect(detectLanguageFromPath("src/app.ts")).toBe("typescript");
    expect(detectLanguageFromPath("src/app.TSX")).toBe("typescript");
    expect(detectLanguageFromPath("src/main.vue")).toBe("xml");
    expect(detectLanguageFromPath("README.md")).toBe("markdown");
    expect(detectLanguageFromPath("styles.scss")).toBe("scss");
    expect(detectLanguageFromPath("Cargo.rs")).toBe("rust");
    expect(detectLanguageFromPath("script.mjs")).toBe("javascript");
    expect(detectLanguageFromPath("data.yaml")).toBe("yaml");
    expect(detectLanguageFromPath("data.yml")).toBe("yaml");
    expect(detectLanguageFromPath("package.lock")).toBe("plaintext");
  });

  it("returns null for unknown or extensionless paths", () => {
    expect(detectLanguageFromPath("Makefile")).toBeNull();
    expect(detectLanguageFromPath("file.unknown")).toBeNull();
    expect(detectLanguageFromPath("archive.")).toBeNull();
  });

  it("highlights individual lines for known languages", () => {
    const html = highlightCodeLine("const answer = 42;", "app.ts");
    expect(html).toContain("answer");
    expect(html).not.toContain("const answer = 42;");
  });

  it("escapes lines for unknown languages", () => {
    expect(highlightCodeLine("<script>alert('x')</script>", "Makefile")).toBe(
      "&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;",
    );
  });

  it("highlights code blocks with a language and falls back to auto detection", () => {
    expect(highlightCode("const x = 1;", "typescript")).toContain("x");
    expect(highlightCode("const x = 1;", null).length).toBeGreaterThan(0);
    expect(highlightCode("<b>", "not-a-language")).toContain("hljs");
  });

  it("highlights file previews within the size limits", () => {
    const preview = highlightFilePreview("const x = 1;", "app.ts");
    expect(preview).toContain("x");
  });

  it("refuses previews for unknown languages, binary files and oversized content", () => {
    expect(highlightFilePreview("const x = 1;", "Makefile")).toBeNull();
    expect(highlightFilePreview("a\0b", "app.ts")).toBeNull();
    expect(highlightFilePreview("x".repeat(60_001), "app.ts")).toBeNull();
    expect(highlightFilePreview(Array.from({ length: 1501 }, () => "x").join("\n"), "app.ts")).toBeNull();
    expect(highlightFilePreview(`${"x".repeat(2001)}\n`, "app.ts")).toBeNull();
  });

  it("splits file paths with either separator", () => {
    expect(splitFilePath("src/components/Button.vue")).toEqual({
      fileName: "Button.vue",
      directory: "src/components",
    });
    expect(splitFilePath("src\\components\\Button.vue")).toEqual({
      fileName: "Button.vue",
      directory: "src/components",
    });
    expect(splitFilePath("README.md")).toEqual({
      fileName: "README.md",
      directory: "",
    });
    expect(splitFilePath("")).toEqual({
      fileName: "",
      directory: "",
    });
  });
});
