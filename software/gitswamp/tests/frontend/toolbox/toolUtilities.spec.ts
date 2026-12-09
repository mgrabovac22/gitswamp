import { afterEach, describe, expect, it, vi } from "vitest";
import {
  contrastRatio,
  hexToRgb,
  hslToRgb,
  rgbToHex,
  rgbToHsl,
} from "@/features/toolbox/colorTool";
import { hashAll, md5, SHA_ALGORITHMS, shaHash } from "@/features/toolbox/hashTool";
import {
  formatJson,
  jsonStats,
  minifyJson,
  parseJson,
  queryJsonPath,
  sortJsonKeys,
} from "@/features/toolbox/jsonTool";
import { csvToJson, jsonToCsv } from "@/features/toolbox/csvJsonTool";
import {
  applyLineOp,
  CASE_TRANSFORMS,
  LINE_OPS,
  textStats,
  toCamelCase,
  toConstantCase,
  toDotCase,
  toKebabCase,
  toPascalCase,
  toSentenceCase,
  toSnakeCase,
  toTitleCase,
  type LineOp,
} from "@/features/toolbox/textTool";
import {
  describeTimestamp,
  generateBase64UrlToken,
  generateHexToken,
  generateNumericCode,
  generateUuid,
  parseTimestamp,
  randomBytes,
  relativeFromNow,
} from "@/features/toolbox/idTimeTool";
import { jsonToTypescript } from "@/features/toolbox/jsonToTsTool";
import {
  buildUrl,
  decodeBase64,
  encodeBase64,
  newParam,
  parseUrl,
  safeDecode,
  safeEncode,
} from "@/features/toolbox/urlTool";
import { decodeJwt, jwtTimeClaims } from "@/features/toolbox/jwtTool";
import { escapeAttribute, escapeHtml, unescapeHtml } from "@/features/toolbox/htmlEntitiesTool";
import { levenshteinDistance, levenshteinRatio } from "@/features/toolbox/levenshteinTool";
import { convertNumber } from "@/features/toolbox/numberBaseTool";
import { bumpSemver, compareSemver, parseSemver } from "@/features/toolbox/semverTool";
import { slugify } from "@/features/toolbox/slugTool";
import {
  buildCron,
  explainCron,
  nextCronRuns,
  normalizeCron,
  parseCron,
} from "@/features/toolbox/cronTool";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("color tool", () => {
  it("parses short, long, alpha and invalid hex colors", () => {
    expect(hexToRgb(" #fff ")).toEqual({ r: 255, g: 255, b: 255 });
    expect(hexToRgb("#0f08")).toBeNull();
    expect(hexToRgb("102030")).toEqual({ r: 16, g: 32, b: 48 });
    expect(hexToRgb("gggggg")).toBeNull();
    expect(hexToRgb("#12")).toBeNull();
    expect(hexToRgb("#1234567890")).toBeNull();
    expect(hexToRgb("#12zz34")).toBeNull();
    expect(hexToRgb("#000000zz")).toBeNull();
  });

  it("formats rgb and clamps channels", () => {
    expect(rgbToHex({ r: 0, g: 15, b: 255 })).toBe("#000fff");
    expect(rgbToHex({ r: -10, g: 260.4, b: 7.6 })).toBe("#00ff08");
    expect(rgbToHex({ r: 255, g: 0, b: 128, a: 1 })).toBe("#ff0080ff");
    expect(rgbToHex({ r: 255, g: 0, b: 128, a: 0.5 })).toBe("#ff008080");
    expect(rgbToHex({ r: 255, g: 0, b: 128, a: 2 })).toBe("#ff0080");
  });

  it("converts hsl to rgb including grayscale, wrapping hue and clamped saturation", () => {
    expect(hslToRgb({ h: 0, s: 0, l: 0.5 })).toEqual({ r: 128, g: 128, b: 128, a: undefined });
    expect(hslToRgb({ h: 360, s: 1, l: 0.5, a: 0.25 })).toEqual({ r: 255, g: 0, b: 0, a: 0.25 });
    expect(hslToRgb({ h: -120, s: 5, l: -3 })).toEqual({ r: 0, g: 0, b: 0, a: undefined });
    expect(hslToRgb({ h: 120, s: 1, l: 0.25 })).toEqual({ r: 0, g: 128, b: 0, a: undefined });
    expect(hslToRgb({ h: 240, s: 1, l: 0.75 })).toEqual({ r: 128, g: 128, b: 255, a: undefined });
  });

  it("converts rgb to hsl across every dominant channel path", () => {
    expect(rgbToHsl({ r: 255, g: 0, b: 0 })).toEqual({ h: 0, s: 1, l: 0.5, a: undefined });
    expect(rgbToHsl({ r: 0, g: 255, b: 0 })).toEqual({ h: 120, s: 1, l: 0.5, a: undefined });
    expect(rgbToHsl({ r: 0, g: 0, b: 255 })).toEqual({ h: 240, s: 1, l: 0.5, a: undefined });
    expect(rgbToHsl({ r: 128, g: 128, b: 128 })).toEqual({ h: 0, s: 0, l: 0.502, a: undefined });
    expect(rgbToHsl({ r: 40, g: 90, b: 200, a: 0.4 })).toMatchObject({ s: 0.667, l: 0.471, a: 0.4 });
    expect(rgbToHsl({ r: 200, g: 40, b: 90 }).h).toBe(341);
  });

  it("computes contrast ratios and rejects invalid inputs", () => {
    expect(contrastRatio("#000", "#fff")).toBe(21);
    expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
    expect(contrastRatio("#000000", "#777777")).toBe(4.69);
    expect(contrastRatio("nope", "#fff")).toBeNull();
  });
});

describe("hash tool", () => {
  it("hashes known MD5 vectors, unicode and long inputs", () => {
    expect(md5("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(md5("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(md5("The quick brown fox jumps over the lazy dog")).toBe("9e107d9d372bb6826bd81d3542a419d6");
    expect(md5("žlutý kůň")).toHaveLength(32);
    expect(md5("x".repeat(200))).toHaveLength(32);
  });

  it("hashes with every SHA algorithm", async () => {
    expect(await shaHash("SHA-1", "abc")).toEqual({
      hex: "a9993e364706816aba3e25717850c26c9cd0d89d",
      error: null,
    });
    expect(await shaHash("SHA-256", "abc")).toEqual({
      hex: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      error: null,
    });
    const sha384 = await shaHash("SHA-384", "abc");
    const sha512 = await shaHash("SHA-512", "abc");
    expect(sha384.error).toBeNull();
    expect(sha384.hex).toHaveLength(96);
    expect(sha512.error).toBeNull();
    expect(sha512.hex).toHaveLength(128);
  });

  it("reports missing or failing subtle crypto without throwing", async () => {
    vi.stubGlobal("crypto", {});
    expect(await shaHash("SHA-256", "abc")).toEqual({
      hex: "",
      error: "Secure hashing is unavailable in this environment.",
    });

    vi.stubGlobal("crypto", {
      subtle: { digest: vi.fn(async () => { throw new Error("digest boom"); }) },
    });
    expect(await shaHash("SHA-256", "abc")).toEqual({ hex: "", error: "digest boom" });

    vi.stubGlobal("crypto", {
      subtle: { digest: vi.fn(async () => { throw "plain failure"; }) },
    });
    expect(await shaHash("SHA-256", "abc")).toEqual({ hex: "", error: "plain failure" });
  });

  it("returns every algorithm in order and leaves MD5 empty for empty input", async () => {
    const results = await hashAll("abc");
    expect(results.map(result => result.algorithm)).toEqual(["MD5", ...SHA_ALGORITHMS]);
    expect(results[0].hex).toBe("900150983cd24fb0d6963f7d28e17f72");
    const empty = await hashAll("");
    expect(empty[0]).toEqual({ algorithm: "MD5", hex: "", error: null });
    expect(empty.slice(1).every(result => result.hex.length > 0 && result.error === null)).toBe(true);
  });
});

describe("JSON tool", () => {
  it("parses blank, valid and invalid JSON", () => {
    expect(parseJson("   ")).toEqual({ value: undefined, error: null });
    expect(parseJson('{"a":1}')).toEqual({ value: { a: 1 }, error: null });
    const invalid = parseJson("{");
    expect(invalid.value).toBeUndefined();
    expect(invalid.error).toBeTruthy();
  });

  it("formats, minifies and recursively sorts keys", () => {
    const value = { z: 1, a: { d: [4, { b: 2, a: 1 }], c: null }, m: "x" };
    expect(formatJson(value, 4)).toContain('    "a"');
    expect(formatJson(value, 0)).toBe(JSON.stringify(value, null, 0));
    expect(minifyJson(value)).toBe(JSON.stringify(value));
    expect(sortJsonKeys(value)).toBe(JSON.stringify({
      a: { c: null, d: [4, { a: 1, b: 2 }] },
      m: "x",
      z: 1,
    }, null, 2));
    expect(sortJsonKeys([3, 1, [2]])).toBe(JSON.stringify([3, 1, [2]], null, 2));
    expect(sortJsonKeys("scalar")).toBe('"scalar"');
  });

  it("describes JSON types, sizes, keys and depth", () => {
    expect(jsonStats("[1,2]", [1, 2])).toEqual({ type: "array", size: 5, keys: 0, depth: 1 });
    expect(jsonStats('{"a":{"b":1}}', { a: { b: 1 } })).toEqual({ type: "object", size: 13, keys: 1, depth: 2 });
    expect(jsonStats("null", null)).toEqual({ type: "null", size: 4, keys: 0, depth: 0 });
    expect(jsonStats('"text"', "text")).toEqual({ type: "string", size: 6, keys: 0, depth: 0 });
    expect(jsonStats("12", 12)).toEqual({ type: "number", size: 2, keys: 0, depth: 0 });
    expect(jsonStats("true", true)).toEqual({ type: "boolean", size: 4, keys: 0, depth: 0 });
    expect(jsonStats("", undefined)).toEqual({ type: "undefined", size: 0, keys: 0, depth: 0 });
    expect(jsonStats("[]", [[1], [2]])).toEqual({ type: "array", size: 2, keys: 0, depth: 2 });
  });

  it("queries dot and bracket paths and explains every failure mode", () => {
    const root = { user: { name: "Ana", tags: ["a", "b"], nested: [{ id: 7 }] } };
    expect(queryJsonPath(root, "  ")).toEqual({ found: true, value: root, error: null, path: "" });
    expect(queryJsonPath(root, "user.name")).toMatchObject({ found: true, value: "Ana" });
    expect(queryJsonPath(root, "user.tags[1]")).toMatchObject({ found: true, value: "b" });
    expect(queryJsonPath(root, "user.nested[0].id")).toMatchObject({ found: true, value: 7 });
    expect(queryJsonPath(root, "user.missing").error).toBe("Path not found: user.missing");
    expect(queryJsonPath(null, "a").error).toContain("Cannot read");
    expect(queryJsonPath(root, "user.name[0]").error).toContain("expects an array");
    expect(queryJsonPath(root, "user[0]").error).toContain("expects an array");
    expect(queryJsonPath(root, "user.nested[9].id").error).toContain("Path not found");
  });
});

describe("CSV / JSON tool", () => {
  it("converts CSV with quotes, missing cells and empty headers", () => {
    expect(csvToJson("")).toEqual({ json: "[]", error: null });
    expect(csvToJson("\r\n  \r\n")).toEqual({ json: "[]", error: null });
    const result = csvToJson('name,note,,\n"Ana, A.","he said ""hi""",x\nIvo');
    expect(result.error).toBeNull();
    expect(JSON.parse(result.json)).toEqual([
      { name: "Ana, A.", note: 'he said "hi"', col3: "x", col4: "" },
      { name: "Ivo", note: "", col3: "", col4: "" },
    ]);
    expect(csvToJson("a,b\n1,2").json).toBe('[\n  {\n    "a": "1",\n    "b": "2"\n  }\n]');
  });

  it("converts JSON arrays to CSV with union headers and escaping", () => {
    expect(jsonToCsv("")).toEqual({ csv: "", error: null });
    expect(jsonToCsv("{")).toMatchObject({ csv: "", error: expect.any(String) });
    expect(jsonToCsv("{}")).toEqual({ csv: "", error: "Need a non-empty array of objects." });
    expect(jsonToCsv("[]")).toEqual({ csv: "", error: "Need a non-empty array of objects." });
    const result = jsonToCsv(JSON.stringify([
      { a: 1, b: "x,y", c: 'say "hi"', d: "line\nbreak", e: null },
      { b: "skip", f: undefined, g: 0 },
      null,
      "scalar",
    ]));
    expect(result.error).toBeNull();
    expect(result.csv.split("\n")[0]).toBe("a,b,c,d,e,g");
    expect(result.csv).toContain('1,"x,y","say ""hi""","line\nbreak",,');
    expect(result.csv).toContain(',skip,,,,0');
  });
});

describe("text tool", () => {
  it("transforms identifiers across all casing styles", () => {
    const input = "HTTPServer hello_world 2nd value";
    expect(toCamelCase(input)).toBe("httpServerHelloWorld2ndValue");
    expect(toPascalCase(input)).toBe("HttpServerHelloWorld2ndValue");
    expect(toSnakeCase(input)).toBe("http_server_hello_world_2nd_value");
    expect(toKebabCase(input)).toBe("http-server-hello-world-2nd-value");
    expect(toConstantCase(input)).toBe("HTTP_SERVER_HELLO_WORLD_2ND_VALUE");
    expect(toTitleCase(input)).toBe("Http Server Hello World 2nd Value");
    expect(toDotCase(input)).toBe("http.server.hello.world.2nd.value");
    expect(toSentenceCase("hello. world? yes! done")).toBe("Hello. World? Yes! Done");
    expect(toCamelCase("")).toBe("");
  });

  it("runs every declared case transform and line operation", () => {
    for (const transform of CASE_TRANSFORMS) {
      expect(typeof transform.run("two words")).toBe("string");
      expect(transform.id).toBeTruthy();
      expect(transform.label).toBeTruthy();
    }
    for (const op of LINE_OPS) {
      expect(typeof applyLineOp("b\na", op.id)).toBe("string");
    }
  });

  it("applies every line operation and tolerates unknown operations", () => {
    const input = "b\r\na\n\nb";
    expect(applyLineOp(input, "sort-asc")).toBe("\na\nb\nb");
    expect(applyLineOp(input, "sort-desc")).toBe("b\nb\na\n");
    expect(applyLineOp(input, "unique")).toBe("b\na\n");
    expect(applyLineOp(input, "remove-empty")).toBe("b\na\nb");
    expect(applyLineOp(" a \n b ", "trim")).toBe("a\nb");
    expect(applyLineOp(input, "reverse")).toBe("b\n\na\nb");
    expect(applyLineOp("a\nb\nc", "number")).toBe("1. a\n2. b\n3. c");
    vi.spyOn(Math, "random").mockReturnValue(0);
    const shuffled = applyLineOp("a\nb\nc\nd", "shuffle").split("\n");
    expect([...shuffled].sort()).toEqual(["a", "b", "c", "d"]);
    expect(applyLineOp("same", "unknown" as LineOp)).toBe("same");
  });

  it("counts characters, words, lines and bytes", () => {
    expect(textStats("")).toEqual({ characters: 0, charactersNoSpaces: 0, words: 0, lines: 0, bytes: 0 });
    expect(textStats("Hello world\nsecond line")).toEqual({
      characters: 23,
      charactersNoSpaces: 20,
      words: 4,
      lines: 2,
      bytes: 23,
    });
    expect(textStats("é")).toEqual({ characters: 1, charactersNoSpaces: 1, words: 1, lines: 1, bytes: 2 });
  });
});

describe("id / time tool", () => {
  it("generates UUIDs, random bytes and encoded tokens", () => {
    const ids = new Set(Array.from({ length: 5 }, () => generateUuid()));
    expect(ids.size).toBe(5);
    for (const id of ids) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect(randomBytes(0)).toHaveLength(1);
    expect(randomBytes(3.9)).toHaveLength(3);
    expect(generateHexToken(2)).toMatch(/^[0-9a-f]{4}$/);
    expect(generateHexToken(-1)).toHaveLength(2);
    const base64 = generateBase64UrlToken(8);
    expect(base64).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(generateNumericCode(0)).toHaveLength(1);
    expect(generateNumericCode(3)).toMatch(/^\d{3}$/);
    expect(generateNumericCode(99)).toHaveLength(18);
  });

  it("falls back to Math.random when crypto is unavailable", () => {
    vi.stubGlobal("crypto", undefined);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    expect(generateUuid()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Array.from(randomBytes(2))).toEqual([128, 128]);
    expect(generateHexToken(2)).toBe("8080");
    expect(generateBase64UrlToken(3)).toBe("gICA");
    expect(generateNumericCode(3)).toBe("555");
  });

  it("parses blank, epoch seconds, epoch milliseconds, negative and date strings", () => {
    expect(parseTimestamp(" ")).toEqual({ valid: false, ms: null, error: null });
    expect(parseTimestamp("1700000000")).toEqual({ valid: true, ms: 1700000000000, error: null });
    expect(parseTimestamp("1700000000000")).toEqual({ valid: true, ms: 1700000000000, error: null });
    expect(parseTimestamp("-1000")).toEqual({ valid: true, ms: -1000000, error: null });
    expect(parseTimestamp("2024-01-01T00:00:00.000Z")).toEqual({
      valid: true,
      ms: Date.parse("2024-01-01T00:00:00.000Z"),
      error: null,
    });
    expect(parseTimestamp("not a date")).toEqual({
      valid: false,
      ms: null,
      error: "Could not understand that date or timestamp.",
    });
  });

  it("formats relative times across units and both directions", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-06-15T12:00:00.000Z"));
    const now = Date.now();
    expect(relativeFromNow(now)).toBe("just now");
    expect(relativeFromNow(now - 1000)).toBe("1 second ago");
    expect(relativeFromNow(now - 2 * 60_000)).toBe("2 minutes ago");
    expect(relativeFromNow(now - 3 * 3_600_000)).toBe("3 hours ago");
    expect(relativeFromNow(now - 2 * 86_400_000)).toBe("2 days ago");
    expect(relativeFromNow(now - 2 * 2_592_000_000)).toBe("2 months ago");
    expect(relativeFromNow(now - 2 * 31_536_000_000)).toBe("2 years ago");
    expect(relativeFromNow(now + 1000)).toBe("1 second from now");
    expect(relativeFromNow(now + 2 * 86_400_000)).toBe("2 days from now");
    const parts = describeTimestamp(now);
    expect(parts.epochSeconds).toBe(String(Math.floor(now / 1000)));
    expect(parts.epochMillis).toBe(String(now));
    expect(parts.iso).toBe("2024-06-15T12:00:00.000Z");
    expect(parts.relative).toBe("just now");
    expect(parts.local).toBeTruthy();
  });
});

describe("JSON to TypeScript tool", () => {
  it("handles primitives, undefined and empty arrays", () => {
    expect(jsonToTypescript(undefined)).toEqual({ code: "", error: null });
    expect(jsonToTypescript(null, "Maybe")).toEqual({ code: "export type Maybe = null;", error: null });
    expect(jsonToTypescript("x", "name")).toEqual({ code: "export type Name = string;", error: null });
    expect(jsonToTypescript(2, "count")).toEqual({ code: "export type Count = number;", error: null });
    expect(jsonToTypescript(true, "flag")).toEqual({ code: "export type Flag = boolean;", error: null });
    expect(jsonToTypescript([], "items")).toEqual({ code: "export type Items = unknown[];", error: null });
  });

  it("builds interfaces, unions, quoted keys and unique names", () => {
    const result = jsonToTypescript({
      user: { id: 1, name: "Ana", active: true, missing: null },
      users: { id: 2 },
      "dash-key": "x",
      "2fa": 1,
    }, "payload");
    expect(result.error).toBeNull();
    expect(result.code).toContain("export interface Payload {");
    expect(result.code).toContain("user: User;");
    expect(result.code).toContain("users: Users;");
    expect(result.code).toContain('"dash-key": string;');
    expect(result.code).toContain('"2fa": number;');
    expect(result.code).toContain("missing: null;");
    expect(jsonToTypescript({}, "empty")).toEqual({
      code: "export interface Empty {\n  [key: string]: unknown;\n}",
      error: null,
    });
  });

  it("unions heterogenous arrays and singularizes common plural forms", () => {
    const result = jsonToTypescript({
      values: [1, "two", true, { nested: 1 }],
      categories: [{ id: 1 }],
      boxes: [{ id: 1 }],
      churches: [{ id: 1 }],
      statuses: [{ id: 1 }],
      companies: [{ id: 1 }],
      classes: [{ id: 1 }],
      buses: [{ id: 1 }],
    }, "root");
    expect(result.code).toContain("values: (number | string | boolean | Value)[];");
    expect(result.code).toContain("categories: Category[];");
    expect(result.code).toContain("boxes: Box[];");
    expect(result.code).toContain("churches: Church[];");
    expect(result.code).toContain("statuses: Status[];");
    expect(result.code).toContain("companies: Company[];");
    expect(result.code).toContain("classes: Class[];");
    expect(result.code).toContain("buses: Bus[];");
    expect(jsonToTypescript([1, "x"], "value").code).toBe("export type Value = (number | string)[];");
    expect(jsonToTypescript({ list: [] }, "root").code).toContain("list: unknown[];");
  });
});

describe("URL tool", () => {
  it("creates unique editable parameters", () => {
    const first = newParam("a", "1");
    const second = newParam();
    expect(first.key).toBe("a");
    expect(first.value).toBe("1");
    expect(first.id).not.toBe(second.id);
    expect(first.id).toMatch(/^param-/);
  });

  it("parses complete and invalid URLs", () => {
    const parsed = parseUrl(" https://ana:secret@example.com:8443/path/to?q=one&q=two#section ");
    expect(parsed).toMatchObject({
      protocol: "https",
      username: "ana",
      password: "secret",
      host: "example.com:8443",
      hostname: "example.com",
      port: "8443",
      pathname: "/path/to",
      hash: "section",
      valid: true,
      error: null,
    });
    expect(parsed.params.map(param => [param.key, param.value])).toEqual([["q", "one"], ["q", "two"]]);
    expect(parseUrl("")).toMatchObject({ valid: false, error: null, params: [] });
    expect(parseUrl("not a url")).toMatchObject({ valid: false, error: expect.any(String) });
  });

  it("builds URLs by replacing query strings and skipping blank keys", () => {
    expect(buildUrl("", [newParam("a", "1")])).toBe("");
    expect(buildUrl("https://example.com/path?old=1", [newParam("a", "x y"), newParam(" ", "skip")]))
      .toBe("https://example.com/path?a=x+y");
    expect(buildUrl("https://example.com", [])).toBe("https://example.com/");
    expect(buildUrl("https://example.com?keep=1", [newParam("new", "v")]))
      .toBe("https://example.com/?new=v");
    expect(buildUrl("custom:base?x=1", [newParam("a b", "c d")])).toBe("custom:base?a+b=c+d");
    expect(buildUrl("custom:base", [newParam("a", "1")])).toBe("custom:base?a=1");
    expect(buildUrl("custom:base", [])).toBe("custom:base");
  });

  it("encodes and decodes URI and Base64 content safely", () => {
    expect(safeEncode("a b&c")).toEqual({ value: "a%20b%26c", error: null });
    expect(safeEncode("\ud800")).toMatchObject({ value: "", error: expect.any(String) });
    expect(safeDecode("a%20b%26c")).toEqual({ value: "a b&c", error: null });
    expect(safeDecode("%E0%A4%A")).toMatchObject({ value: "", error: expect.any(String) });
    expect(encodeBase64("héllo")).toEqual({ value: "aMOpbGxv", error: null });
    expect(decodeBase64("aMOpbGxv")).toEqual({ value: "héllo", error: null });
    expect(decodeBase64("!!!")).toMatchObject({ value: "", error: expect.any(String) });
  });
});

describe("JWT tool", () => {
  const segment = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  it("decodes valid tokens and validates malformed input", () => {
    expect(decodeJwt(" ")).toEqual({ valid: false, error: null, header: null, payload: null, signature: "" });
    expect(decodeJwt("abc")).toMatchObject({
      valid: false,
      error: "A JWT needs at least two dot-separated segments.",
    });
    const token = `${segment({ alg: "none" })}.${segment({ sub: "ana", iat: 100 })}.signature`;
    expect(decodeJwt(token)).toEqual({
      valid: true,
      error: null,
      header: { alg: "none" },
      payload: { sub: "ana", iat: 100 },
      signature: "signature",
    });
    expect(decodeJwt(`${segment({ a: 1 })}.${segment({ b: 2 })}`).signature).toBe("");
    expect(decodeJwt("a.!!!")).toMatchObject({ valid: false, error: expect.any(String) });
  });

  it("describes numeric time claims, expiry and relative distances", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T12:00:00.000Z"));
    const nowSeconds = Math.floor(Date.now() / 1000);
    expect(jwtTimeClaims(null)).toEqual([]);
    expect(jwtTimeClaims("text")).toEqual([]);
    const claims = jwtTimeClaims({
      iat: nowSeconds - 2 * 86_400,
      nbf: nowSeconds + 3 * 3_600,
      exp: nowSeconds - 5 * 60,
      ignored: "x",
    });
    expect(claims).toHaveLength(3);
    expect(claims[0]).toMatchObject({ claim: "Issued at", relative: "2 days ago", expired: false });
    expect(claims[1]).toMatchObject({ claim: "Not before", relative: "3 hours from now", expired: false });
    expect(claims[2]).toMatchObject({ claim: "Expires", relative: "5 minutes ago", expired: true });
    expect(jwtTimeClaims({ exp: nowSeconds + 30 })[0]).toMatchObject({ relative: "30 seconds from now", expired: false });
    expect(jwtTimeClaims({ nbf: nowSeconds })[0].relative).toBe("now");
  });
});

describe("small text and number tools", () => {
  it("escapes and unescapes HTML entities", () => {
    const raw = `& < > " '`;
    expect(escapeHtml(raw)).toBe("&amp; &lt; &gt; &quot; &#039;");
    expect(escapeAttribute("<a>")).toBe("&lt;a&gt;");
    expect(unescapeHtml("&amp;&lt;&gt;&quot;&#039;&#x27;&#39;&apos;")).toBe(`&<>"''''`);
    expect(unescapeHtml("plain")).toBe("plain");
  });

  it("computes Levenshtein distance and similarity", () => {
    expect(levenshteinDistance("kitten", "kitten")).toBe(0);
    expect(levenshteinDistance("kitten", "sitting")).toBe(3);
    expect(levenshteinDistance("", "abc")).toBe(3);
    expect(levenshteinDistance("abc", "")).toBe(3);
    expect(levenshteinRatio("", "")).toBe(1);
    expect(levenshteinRatio("kitten", "sitting")).toBe(0.571);
    expect(levenshteinRatio("same", "same")).toBe(1);
  });

  it("converts between number bases", () => {
    expect(convertNumber("", 10, 16)).toEqual({ value: "", error: null });
    expect(convertNumber("zz", 10, 16)).toEqual({ value: "", error: "Invalid number for selected base." });
    expect(convertNumber("255", 10, 10)).toEqual({ value: "255", error: null });
    expect(convertNumber("255", 10, 16)).toEqual({ value: "FF", error: null });
    expect(convertNumber("255", 10, 8)).toEqual({ value: "377", error: null });
    expect(convertNumber("255", 10, 2)).toEqual({ value: "11111111", error: null });
    expect(convertNumber("255", 10, 36)).toEqual({ value: "73", error: null });
    expect(convertNumber("ff", 16, 10)).toEqual({ value: "255", error: null });
  });

  it("parses, compares and bumps semantic versions", () => {
    expect(parseSemver("v1.2.3-alpha.1+build.5")).toEqual({
      major: 1, minor: 2, patch: 3, prerelease: ["alpha", "1"],
    });
    expect(parseSemver("2.0.0")).toMatchObject({ prerelease: [] });
    expect(parseSemver("1.2")).toBeNull();
    expect(parseSemver("x.y.z")).toBeNull();

    const version = (value: string) => parseSemver(value)!;
    expect(compareSemver(version("1.0.0"), version("2.0.0"))).toBeLessThan(0);
    expect(compareSemver(version("1.1.0"), version("1.0.9"))).toBeGreaterThan(0);
    expect(compareSemver(version("1.0.1"), version("1.0.0"))).toBeGreaterThan(0);
    expect(compareSemver(version("1.0.0"), version("1.0.0-alpha"))).toBeGreaterThan(0);
    expect(compareSemver(version("1.0.0-alpha"), version("1.0.0-beta"))).toBeLessThan(0);
    expect(compareSemver(version("1.0.0-1"), version("1.0.0-alpha"))).toBeLessThan(0);
    expect(compareSemver(version("1.0.0-alpha"), version("1.0.0-1"))).toBeGreaterThan(0);
    expect(compareSemver(version("1.0.0-alpha"), version("1.0.0-alpha.1"))).toBeLessThan(0);
    expect(compareSemver(version("1.0.0-alpha.1"), version("1.0.0-alpha"))).toBeGreaterThan(0);
    expect(compareSemver(version("1.0.0-alpha.2"), version("1.0.0-alpha.10"))).toBeLessThan(0);
    expect(compareSemver(version("1.0.0-alpha"), version("1.0.0-alpha"))).toBe(0);
    expect(compareSemver(version("1.0.0"), version("1.0.0"))).toBe(0);

    expect(bumpSemver(version("1.2.3"), "major")).toBe("2.0.0");
    expect(bumpSemver(version("1.2.3"), "minor")).toBe("1.3.0");
    expect(bumpSemver(version("1.2.3"), "patch")).toBe("1.2.4");
  });

  it("slugifies accents, separators and casing", () => {
    expect(slugify("")).toBe("");
    expect(slugify("  Hello, World!  ")).toBe("hello-world");
    expect(slugify("Žluťoučký kůň")).toBe("zlutoucky-kun");
    expect(slugify("Hello World", false)).toBe("Hello-World");
    expect(slugify("a__b---c")).toBe("a__b-c");
    expect(slugify("!!!")).toBe("");
  });
});

describe("cron tool", () => {
  it("normalizes aliases and validates field counts and ranges", () => {
    expect(normalizeCron(" @DAILY ")).toBe("0 0 * * *");
    expect(normalizeCron("@yearly")).toBe("0 0 1 1 *");
    expect(normalizeCron("@annually")).toBe("0 0 1 1 *");
    expect(normalizeCron("@monthly")).toBe("0 0 1 * *");
    expect(normalizeCron("@weekly")).toBe("0 0 * * 0");
    expect(normalizeCron("@midnight")).toBe("0 0 * * *");
    expect(normalizeCron("@hourly")).toBe("0 * * * *");
    expect(normalizeCron("  * * * * * ")).toBe("* * * * *");

    expect(parseCron("")).toEqual({ valid: false, error: null, fields: [], parts: [] });
    expect(parseCron("* * * *").error).toContain("needs 5 fields (found 4)");
    expect(parseCron("* * * * * *").error).toContain("found 6");
    expect(parseCron("60 * * * *").error).toContain("Invalid minute");
    expect(parseCron("* 24 * * *").error).toContain("Invalid hour");
    expect(parseCron("* * 0 * *").error).toContain("Invalid day of month");
    expect(parseCron("* * * 13 *").error).toContain("Invalid month");
    expect(parseCron("* * * * 8").error).toContain("Invalid day of week");
    expect(parseCron("*/0 * * * *").error).toContain("invalid step");
    expect(parseCron("*/x * * * *").error).toContain("invalid step");
    expect(parseCron("1/2/3 * * * *").error).toContain("invalid step");
    expect(parseCron("5-1 * * * *").error).toContain("out of range");
    expect(parseCron("a * * * *").error).toContain("out of range");
    expect(parseCron("*/5 * * * ?").valid).toBe(true);
  });

  it("explains valid expressions and adds Sunday for day-of-week 7", () => {
    const everyMinute = parseCron("* * * * *");
    expect(everyMinute.valid).toBe(true);
    expect(everyMinute.fields[0].set).toBeNull();
    expect(everyMinute.fields[4].set).toBeNull();

    const weekly = parseCron("0 9 * * 1-5");
    expect(weekly.fields[4].set).toEqual(new Set([1, 2, 3, 4, 5]));
    const sunday = parseCron("0 0 * * 7");
    expect(sunday.fields[4].set).toEqual(new Set([0, 7]));

    expect(explainCron("* * * * *").lines).toEqual([
      "Runs every minute of every hour.",
      "Every day of the month.",
      "Every month.",
      "On every weekday.",
    ]);
    expect(explainCron("*/15 9-17 1 12 1-5")).toEqual({
      lines: [
        "Runs at minute 0, 15, 30, 45 of hour 9, 10, 11, 12, 13, 14, 15, 16, 17.",
        "On day of month 1.",
        "Only in January.",
        "Only on Monday, Tuesday, Wednesday, Thursday, Friday.",
      ],
      error: null,
    });
    expect(explainCron("bad")).toEqual({ lines: [], error: expect.any(String) });
  });

  it("computes upcoming runs and reports impossible schedules", () => {
    const from = new Date(2026, 0, 1, 0, 0, 30);
    const everyFive = nextCronRuns("*/5 * * * *", 3, from);
    expect(everyFive.error).toBeNull();
    expect(everyFive.runs.map(run => [run.getHours(), run.getMinutes()])).toEqual([
      [0, 5], [0, 10], [0, 15],
    ]);
    const weekdays = nextCronRuns("0 9 * * 1-5", 5, from);
    expect(weekdays.error).toBeNull();
    expect(weekdays.runs).toHaveLength(5);
    expect(weekdays.runs.every(run => run.getHours() === 9 && run.getMinutes() === 0)).toBe(true);
    expect(nextCronRuns("0 0 31 2 *", 1, from)).toEqual({
      runs: [],
      error: "No matching run found within the next year.",
    });
    expect(nextCronRuns("nope", 1, from)).toMatchObject({ runs: [], error: expect.any(String) });
  });

  it("builds expressions and exposes presets", () => {
    expect(buildCron()).toBe("* * * * *");
    expect(buildCron("0", "9", "1", "6", "1-5")).toBe("0 9 1 6 1-5");
    expect(buildCron("0", "0", "1", "1", "0")).toBe("0 0 1 1 0");
  });
});
