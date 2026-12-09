import { describe, expect, it } from "vitest";
import { validateImagePreview } from "@/shared/config/binaryPreview";

function bitmap(width: number, height: number, core = false): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set([66, 77]);
  const view = new DataView(bytes.buffer);
  view.setUint32(14, core ? 12 : 40, true);
  if (core) {
    view.setUint16(18, width, true);
    view.setUint16(20, height, true);
  } else {
    view.setInt32(18, width, true);
    view.setInt32(22, height, true);
  }
  return bytes;
}

function webpExtended(width: number, height: number, flags: number): Uint8Array {
  const bytes = new Uint8Array(32);
  bytes.set(new TextEncoder().encode("RIFF"));
  bytes.set(new TextEncoder().encode("WEBPVP8X"), 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 10, true);
  bytes[20] = flags;
  view.setUint32(24, width - 1, true);
  bytes[27] = (height - 1) & 255;
  bytes[28] = (height - 1) >>> 8;
  bytes[29] = (height - 1) >>> 16;
  return bytes;
}

describe("Image preview memory checks", () => {
  it.each([bitmap(32, 20, true), bitmap(32, -20)])("accepts both BMP header layouts", bytes => {
    expect(() => validateImagePreview(bytes, "header.bmp")).not.toThrow();
  });

  it.each([bitmap(0, 5), bitmap(-1, 5)])("rejects invalid bitmap dimensions", bytes => {
    expect(() => validateImagePreview(bytes, "header.bmp")).toThrow(/dimensions/);
  });

  it("guards against a truncated BMP header before reading height", () => {
    expect(() => validateImagePreview(bitmap(32, 20).subarray(0, 22), "header.bmp")).toThrow(/header is incomplete/);
  });

  it("accepts a JPEG frame header and rejects a stream without frame dimensions", () => {
    const jpeg = Uint8Array.from([255, 216, 255, 192, 0, 8, 8, 0, 24, 0, 32, 0, 255, 217]);
    expect(() => validateImagePreview(jpeg, "test.jpg")).not.toThrow();
    expect(() => validateImagePreview(Uint8Array.from([255, 216, 255, 217, 0, 0]), "test.jpg")).toThrow(/dimensions/);
  });

  it("checks the dimensions and animation flags of extended WebP headers", () => {
    expect(() => validateImagePreview(webpExtended(320, 240, 0), "a.webp")).not.toThrow();
    expect(() => validateImagePreview(webpExtended(320, 240, 2), "a.webp")).toThrow(/Animated/);
    expect(() => validateImagePreview(webpExtended(8193, 1, 0), "a.webp")).toThrow(/preview limit/);
  });

  it("accepts a static GIF logical screen and checks zero dimensions", () => {
    const gif = new Uint8Array(14);
    gif.set(new TextEncoder().encode("GIF89a"));
    gif[6] = gif[8] = 10;
    gif[13] = 0x3b;
    expect(() => validateImagePreview(gif, "a.gif")).not.toThrow();
    gif[6] = 0;
    expect(() => validateImagePreview(gif, "a.gif")).toThrow(/dimensions/);
  });

  it("uses dimensions from a simple SVG viewBox and applies the pixel budget", () => {
    const svg = (viewBox: string) => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"><rect width="10" height="10"/></svg>`);
    expect(() => validateImagePreview(svg("0 0 100 40"), "drawing.svg")).not.toThrow();
    expect(() => validateImagePreview(svg("0 0 10000 40"), "drawing.svg")).toThrow(/preview limit/);
  });

  it("does not try to decode empty or unsupported image files", () => {
    expect(() => validateImagePreview(new Uint8Array(), "a.jpg")).toThrow(/empty/);
    expect(() => validateImagePreview(new Uint8Array([1, 2, 3]), "a.jpg")).toThrow(/not available/);
  });
});
