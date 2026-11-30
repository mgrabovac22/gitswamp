import { afterEach, describe, expect, it, vi } from "vitest";
import * as http from "@/features/repository/http-client/httpClient.utils";
import type { HttpCollection, HttpResponseData } from "@/features/repository/http-client/httpClient.types";

const context = { variables: { key: "test-value", item: "7", host: "example.test" } };
const response: HttpResponseData = {
  status: 201, statusText: "Created", headers: [
    { name: "Content-Type", value: "application/json" }, { name: "Set-Cookie", value: "session=sample; Path=/" },
  ],
  body: '{"items":[{"id":7,"active":true}]}', bodyBase64: null, isBinary: false,
  sizeBytes: 32, durationMs: 125, finalUrl: "https://example.test/items",
};

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe("HTTP request construction", () => {
  it("resolves environment and dynamic variables while preserving unresolved values", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    vi.spyOn(Math, "random").mockReturnValue(0.42);
    expect(http.interpolateVariables("{{host}}/{{ item }}/{{missing}}/{{$timestamp}}/{{$randomInt}}", context))
      .toBe("example.test/7/{{missing}}/1767225600000/420");
    expect(http.resolveDynamicVariables("{{$isoTimestamp}}/{{$unknown}}")).toBe("2026-01-01T00:00:00.000Z/{{$unknown}}");
    expect(http.resolveDynamicVariables("{{$uuid}}")).toMatch(/^[a-f\d-]{36}$/i);
    expect(http.findVariables("{{ key }} and {{item}}")).toEqual(["key", "item"]);
  });

  it("gives explicit headers precedence over collection and document headers", () => {
    const request = http.createDefaultRequest({
      method: "POST", url: "https://example.test/list?limit=1",
      headers: [http.keyValue("X-Mode", "explicit"), http.keyValue("X-Disabled", "ignore", false)],
      params: [http.keyValue("q", "a b")],
      body: { ...http.createEmptyBody(), mode: "json", raw: '{"id":{{item}}}' },
      auth: { ...http.createEmptyAuth(), type: "bearer", bearerToken: "{{key}}" },
    });
    const result = http.resolveRequest(request,
      [http.keyValue("x-mode", "collection"), http.keyValue("X-Collection", "keep")], context,
      [http.keyValue("x-collection", "document"), http.keyValue("X-Document", "keep")]);
    expect(result.url).toBe("https://example.test/list?limit=1&q=a+b");
    expect(result.body).toBe('{"id":7}');
    expect(result.headers).toEqual([
      ["X-Mode", "explicit"], ["X-Collection", "keep"], ["X-Document", "keep"],
      ["Authorization", "Bearer test-value"], ["Content-Type", "application/json"],
    ]);
  });

  it("encodes form data and never sends disabled or unnamed cookies", () => {
    const input = http.createDefaultRequest({
      method: "PUT", url: "https://example.test",
      body: { ...http.createEmptyBody(), mode: "urlencoded", urlencoded: [http.keyValue("value", "a b"), http.keyValue("no", "x", false)] },
      cookies: [{ ...http.createEmptyCookie(), name: "keep", value: "sample" }, { ...http.createEmptyCookie(), name: "off", enabled: false }, http.createEmptyCookie()],
      auth: { ...http.createEmptyAuth(), type: "basic", basicUser: "dev", basicPassword: "sample" },
    });
    const result = http.resolveRequest(input, [], context);
    expect(result.body).toBe("value=a+b");
    expect(result.headers).toContainEqual(["Authorization", "Basic ZGV2OnNhbXBsZQ=="]);
    expect(result.headers).toContainEqual(["Content-Type", "application/x-www-form-urlencoded"]);
    expect(result.cookies.map(cookie => cookie.name)).toEqual(["keep"]);
    expect(http.buildCurlCommand(result, { includeCookies: true })).toContain("keep=sample");
    expect(http.buildCurlCommand({ ...result, method: "GET" }, { pretty: false })).not.toContain("--data-raw");
  });

  it.each([
    ['curl --url "https://example.test/space" --request put -H "X-Note: a b" --data-raw "body"', "PUT", "body"],
    ["curl https://example.test -d 'a=1&b=2'", "POST", "a=1&b=2"],
    ["curl HEAD https://example.test", "HEAD", ""],
    ["curl -X invalid https://example.test", "GET", ""],
  ])("imports the method and body from %s", (source, method, body) => {
    expect(http.parseCurlCommand(source)).toMatchObject({ method, body, url: expect.stringContaining("https://example.test") });
  });

  it.each(["wget https://example.test", "curl", "  "])("rejects an incomplete or unsupported command: %s", source => {
    expect(http.parseCurlCommand(source)).toBeNull();
  });
});

describe("HTTP cookies and response extraction", () => {
  it("normalizes cookie flags, expiry and subdomain matching", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const cookie = http.parseSetCookie("session=sample; Domain=.EXAMPLE.TEST; Path=/api; Max-Age=20; Secure; HttpOnly; SameSite=Strict")!;
    expect(cookie).toMatchObject({ name: "session", value: "sample", domain: "example.test", path: "/api", expires: 1767225620000, secure: true, httpOnly: true, sameSite: "Strict", hostOnly: false });
    expect(http.cookieToSetCookieString({ ...cookie, enabled: true })).toContain("SameSite=Strict");
    expect(http.cookieJarKey({ ...cookie, enabled: true })).toContain("session");
    expect(http.domainMatches("api.example.test", cookie.domain)).toBe(true);
    expect(http.domainMatches("otherexample.test", cookie.domain)).toBe(false);
    expect(http.pathMatches("/api/items", cookie.path)).toBe(true);
    expect(http.pathMatches("/apiv2/items", cookie.path)).toBe(false);
    expect(http.isCookieExpired(cookie)).toBe(false);
    vi.advanceTimersByTime(21000);
    expect(http.isCookieExpired(cookie)).toBe(true);
    expect(http.parseSetCookie("missing separator")).toBeNull();
    expect(http.parseSetCookie("=value")).toBeNull();
    expect(http.parseSetCookie("x=y; Expires=bad; Path=; SameSite=unknown", "example.test"))
      .toMatchObject({ hostOnly: true, expires: null, path: "/", sameSite: "" });
  });

  it("extracts case-insensitive headers, cookies, indexed JSON, and regex captures", () => {
    const extractor = http.createEmptyExtractor();
    expect(http.applyExtractors(response, [
      { ...extractor, variable: "code", source: "status" },
      { ...extractor, variable: "type", source: "header", expression: "content-type" },
      { ...extractor, variable: "token", source: "cookie", expression: "session" },
      { ...extractor, variable: "item", source: "json", expression: "$.items[0].id" },
      { ...extractor, variable: "active", source: "regex", expression: '"active":(true)' },
      { ...extractor, variable: "absent", source: "json", expression: "$.missing" },
      { ...extractor, variable: "invalid", source: "regex", expression: "[" },
      { ...extractor, variable: "disabled", source: "status", enabled: false },
    ])).toEqual({ code: "201", type: "application/json", token: "sample", item: "7", active: "true" });
    expect(http.evaluateExtractor({ ...response, body: "not json" }, { ...extractor, source: "json" })).toBeNull();
    expect(http.evaluateExtractor(response, { ...extractor, source: "text", expression: "" })).toBe(response.body);
  });
});

describe("HTTP sharing and simulation", () => {
  it("remaps collection and header relationships when importing another repository's bundle", () => {
    const parent: HttpCollection = { id: "top", name: "API", scope: "global", repoPath: "", parentId: null, headers: [], auth: http.createEmptyAuth(), order: 0, createdAt: 0, updatedAt: 0 };
    const child: HttpCollection = { ...parent, id: "child", parentId: parent.id, name: "Public" };
    const headers = http.createHeaderDocument("Standard");
    const request = http.createDefaultRequest({ collectionId: child.id, headerDocumentIds: [headers.id, "missing"] });
    const bundle = http.buildExportBundle("workspace", [parent, child], [request], [headers]);
    const saved = http.parseExportBundle(http.serializeExportBundle(bundle))!;
    const imported = http.remapBundleIds(saved, { scope: "repo", repoPath: "/work/import" });
    expect(imported.collections[0].id).not.toBe(parent.id);
    expect(imported.collections[1].parentId).toBe(imported.collections[0].id);
    expect(imported.requests[0]).toMatchObject({
      collectionId: imported.collections[1].id, headerDocumentIds: [imported.headerDocuments[0].id], scope: "repo", repoPath: "/work/import",
    });
    expect(http.remapBundleIds(saved, { scope: "global", preserveCollectionLinks: false }).requests[0])
      .toMatchObject({ collectionId: null, repoPath: "" });
    expect(http.parseExportBundle('{"format":"other"}')).toBeNull();
    expect(http.parseExportBundle("{")).toBeNull();
  });

  it.each(["load", "spike", "soak", "stress", "regression"] as const)("simulates %s reproducibly and respects failure accounting", kind => {
    const baseline = { status: 200, durationMs: 100, sizeBytes: 10, url: response.finalUrl };
    const config = { ...http.defaultSimulationConfig(kind), iterations: 100, thresholdMs: 1 };
    const result = http.simulateProfile(kind, baseline, 10, config);
    expect(http.simulateProfile(kind, baseline, 10, config)).toEqual(result);
    expect(result).toMatchObject({ requests: 100, failed: kind === "stress" ? 5 : 0, ok: false });
    expect(result.passed + result.failed).toBe(100);
    expect(result.p95Ms).toBeGreaterThanOrEqual(result.p50Ms);
  });

  it("formats extreme sizes, status classes and avoids duplicate names on import", () => {
    expect(http.normalizeMethod(" patch ")).toBe("PATCH");
    expect(http.hostnameFromUrl("https://example.test:8443/path")).toBe("example.test");
    expect(http.hostWithPortFromUrl("https://example.test:8443/path")).toBe("example.test:8443");
    expect(http.isHttps("http://example.test")).toBe(false);
    expect([0, 201, 301, 404, 500].map(http.statusTone)).toEqual(["muted", "success", "redirect", "warning", "danger"]);
    expect(http.formatBytes(1024)).toMatch(/1.*KB/);
    expect(http.formatDuration(1234)).toMatch(/1.*s/);
    expect(http.jsonPretty("<html>")).toBe("<html>");
    expect(http.uniqueName("API", ["API", "API (2)"])).not.toBe("API");
  });
});
