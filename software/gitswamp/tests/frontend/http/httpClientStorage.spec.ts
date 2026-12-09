import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  HTTP_COLLECTIONS_KEY,
  HTTP_ENVIRONMENTS_KEY,
  HTTP_EVENT,
  HTTP_HEADER_DOCS_KEY,
  HTTP_HISTORY_KEY,
  HTTP_JARS_KEY,
  HTTP_REQUESTS_KEY,
  HTTP_RUNS_KEY,
  HTTP_SETTINGS_KEY,
  HTTP_SIMULATIONS_KEY,
  HTTP_TABS_KEY,
  cloneCookieJar,
  createDraftCookie,
  createDraftRequest,
  getStoredCollections,
  getStoredCookieJars,
  getStoredEnvironments,
  getStoredHeaderDocuments,
  getStoredHistory,
  getStoredRequests,
  getStoredRunSteps,
  getStoredSettings,
  getStoredSimulations,
  getStoredTabs,
  hydrateHttpClientStorage,
  makeHeader,
  storeCollections,
  storeCookieJars,
  storeEnvironments,
  storeHeaderDocuments,
  storeHistory,
  storeRequests,
  storeRunSteps,
  storeSettings,
  storeSimulations,
  storeTabs,
} from "@/features/repository/http-client/httpClientStorage";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);

function seed(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value));
}

beforeEach(() => {
  localStorage.clear();
  ipc.mockReset();
  ipc.mockResolvedValue(null as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("http client storage defaults", () => {
  it("returns safe defaults when nothing is stored", () => {
    expect(getStoredCollections()).toEqual([]);
    expect(getStoredRequests()).toEqual([]);
    expect(getStoredHeaderDocuments()).toEqual([]);
    expect(getStoredHistory()).toEqual([]);
    expect(getStoredRunSteps()).toEqual([]);
    expect(getStoredSimulations()).toEqual([]);
    expect(getStoredCookieJars()).toEqual({});
    expect(getStoredTabs("repo")).toEqual({ open: [], active: null });
    expect(getStoredEnvironments()).toEqual([]);
    expect(getStoredSettings()).toMatchObject({
      sendCookiesFromJar: true,
      autoManageCookies: true,
      followRedirects: true,
      timeoutMs: 30000,
      activeEnvironmentId: "",
      simulationConfig: {},
    });
  });

  it("falls back when stored JSON is broken or the wrong shape", () => {
    for (const key of [HTTP_COLLECTIONS_KEY, HTTP_REQUESTS_KEY, HTTP_HEADER_DOCS_KEY, HTTP_HISTORY_KEY, HTTP_RUNS_KEY, HTTP_SIMULATIONS_KEY, HTTP_JARS_KEY, HTTP_SETTINGS_KEY, HTTP_ENVIRONMENTS_KEY]) {
      localStorage.setItem(key, "{broken");
    }
    localStorage.setItem(HTTP_TABS_KEY, "[]");
    expect(getStoredCollections()).toEqual([]);
    expect(getStoredRequests()).toEqual([]);
    expect(getStoredHeaderDocuments()).toEqual([]);
    expect(getStoredHistory()).toEqual([]);
    expect(getStoredRunSteps()).toEqual([]);
    expect(getStoredSimulations()).toEqual([]);
    expect(getStoredCookieJars()).toEqual({});
    expect(getStoredTabs("repo")).toEqual({ open: [], active: null });
    expect(getStoredEnvironments()).toEqual([]);
    expect(getStoredSettings().timeoutMs).toBe(30000);
  });
});

describe("http client request sanitization", () => {
  it("filters invalid entries and normalizes fields", () => {
    seed(HTTP_REQUESTS_KEY, [
      null,
      "nope",
      {
        method: "post",
        name: "   ",
        url: "https://example.com",
        scope: "weird",
        collectionId: 4,
        headerDocumentIds: ["a", "", 3],
        iterations: 9999,
        delayMs: -50,
        order: "nope",
        params: [null, { key: 1, value: 2, enabled: false }],
        headers: [{ key: "X-Test", value: "yes" }],
        extractors: [
          null,
          { variable: "  " },
          { variable: " token ", source: "bogus", scope: "bogus", expression: "a.b" },
        ],
        auth: { type: "bogus", apiKeyIn: "query" },
        body: { mode: "bogus", form: [{ key: "a", value: "b" }] },
      },
      {
        method: "WAT",
        iterations: 0.2,
        delayMs: 999999,
        cookies: [
          null,
          { name: "", domain: "" },
          { name: "sid", domain: ".example.com", path: "", expires: "never", sameSite: "LAX", hostOnly: true },
        ],
      },
    ]);

    const [first, second] = getStoredRequests();
    expect(getStoredRequests()).toHaveLength(2);
    expect(first).toMatchObject({
      name: "   ",
      method: "POST",
      scope: "repo",
      collectionId: null,
      headerDocumentIds: ["a"],
      iterations: 500,
      delayMs: 0,
      order: 0,
    });
    expect(first.params).toEqual([
      expect.objectContaining({ key: "", value: "", enabled: false }),
    ]);
    expect(first.headers[0]).toMatchObject({ key: "X-Test", value: "yes", enabled: true });
    expect(first.extractors).toHaveLength(1);
    expect(first.extractors[0]).toMatchObject({
      variable: "token",
      source: "json",
      scope: "session",
      expression: "a.b",
      enabled: true,
    });
    expect(first.auth).toMatchObject({ type: "none", apiKeyIn: "query" });
    expect(first.body.mode).toBe("none");
    expect(first.body.form[0]).toMatchObject({ key: "a", value: "b" });

    expect(second).toMatchObject({ method: "GET", iterations: 1, delayMs: 60000 });
    expect(second.cookies).toEqual([
      expect.objectContaining({
        name: "sid",
        domain: ".example.com",
        path: "/",
        expires: null,
        sameSite: "Lax",
        hostOnly: true,
      }),
    ]);
  });

  it("round-trips stored requests and clones draft values", () => {
    const listener = vi.fn();
    globalThis.addEventListener(HTTP_EVENT, listener);
    const draft = createDraftRequest({ name: "Ping", method: "HEAD", url: "/health" });
    storeRequests([draft]);
    expect(getStoredRequests()).toHaveLength(1);
    expect(getStoredRequests()[0]).toMatchObject({ name: "Ping", method: "HEAD", url: "/health" });
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({
      type: HTTP_EVENT,
      detail: { key: HTTP_REQUESTS_KEY },
    }));
    expect(createDraftRequest({ name: "Custom" })).toMatchObject({ name: "Custom", method: "GET", scope: "repo" });
    expect(createDraftCookie("example.com")).toMatchObject({ domain: "example.com", path: "/", name: "" });
    const header = makeHeader("Accept", "application/json");
    expect(header).toMatchObject({ key: "Accept", value: "application/json", enabled: true });
    expect(header.id).toMatch(/^kv_/);
    globalThis.removeEventListener(HTTP_EVENT, listener);
  });
});

describe("http client collections, documents and environments", () => {
  it("keeps named collections and header documents only", () => {
    seed(HTTP_COLLECTIONS_KEY, [
      null,
      { name: " " },
      { name: " Team ", scope: "global", parentId: 7, headers: [{ key: "A", value: "B" }] },
    ]);
    seed(HTTP_HEADER_DOCS_KEY, [
      null,
      { name: "" },
      { name: " Auth ", description: "token", scope: "bogus", headers: [{ key: "Authorization", value: "x" }] },
    ]);
    const collections = getStoredCollections();
    expect(collections).toHaveLength(1);
    expect(collections[0]).toMatchObject({ name: "Team", scope: "global", parentId: null });
    expect(collections[0].headers[0]).toMatchObject({ key: "A", value: "B" });
    const docs = getStoredHeaderDocuments();
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ name: "Auth", description: "token", scope: "repo" });
  });

  it("stores collections, documents and environments with change events", () => {
    storeCollections([{ id: "c", name: "Col", scope: "repo", repoPath: "", parentId: null, headers: [], auth: {} as never, order: 0, createdAt: 1, updatedAt: 1 }]);
    storeHeaderDocuments([{ id: "d", name: "Doc", description: "", headers: [], scope: "global", repoPath: "", createdAt: 1, updatedAt: 1 }]);
    storeEnvironments([{ id: "e", name: "Prod", variables: [{ id: "k", key: "HOST", value: "x", enabled: true }] }]);
    expect(getStoredCollections()).toHaveLength(1);
    expect(getStoredHeaderDocuments()).toHaveLength(1);
    expect(getStoredEnvironments()[0]).toMatchObject({ name: "Prod", variables: [expect.objectContaining({ key: "HOST" })] });
  });

  it("drops malformed environments and falls back to Local", () => {
    seed(HTTP_ENVIRONMENTS_KEY, [null, {}, { name: "   " }, "text", { name: " Stage ", variables: [{ key: "A", value: "B" }] }]);
    const environments = getStoredEnvironments();
    expect(environments).toHaveLength(1);
    expect(environments[0].name).toBe("Stage");
    seed(HTTP_ENVIRONMENTS_KEY, [null, {}]);
    expect(getStoredEnvironments()[0].name).toBe("Local");
  });
});

describe("http client settings and cookie jars", () => {
  it("defaults and clamps settings and simulation config", () => {
    seed(HTTP_SETTINGS_KEY, {
      sendCookiesFromJar: false,
      autoManageCookies: "yes",
      followRedirects: 0,
      timeoutMs: 999999,
      activeEnvironmentId: "env-1",
      simulationConfig: {
        smoke: { iterations: 9999, thresholdMs: -1, expectedStatus: 1000 },
        load: { iterations: 3.6, thresholdMs: 999999, expectedStatus: "nope" },
        bogus: { iterations: 1 },
      },
    });
    const settings = getStoredSettings();
    expect(settings).toMatchObject({
      sendCookiesFromJar: false,
      autoManageCookies: true,
      followRedirects: true,
      timeoutMs: 300000,
      activeEnvironmentId: "env-1",
    });
    expect(settings.simulationConfig.smoke).toEqual({ iterations: 500, thresholdMs: 0, expectedStatus: 599 });
    expect(settings.simulationConfig.load).toEqual({ iterations: 4, thresholdMs: 600000, expectedStatus: 200 });
    expect(settings.simulationConfig).not.toHaveProperty("bogus");

    seed(HTTP_SETTINGS_KEY, { timeoutMs: 1 });
    expect(getStoredSettings().timeoutMs).toBe(1000);

    storeSettings({ sendCookiesFromJar: true, autoManageCookies: false, followRedirects: false, timeoutMs: 5000, activeEnvironmentId: "x", simulationConfig: {} });
    expect(getStoredSettings()).toMatchObject({ autoManageCookies: false, followRedirects: false, timeoutMs: 5000, activeEnvironmentId: "x" });
  });

  it("sanitizes cookie jars and deep clones them", () => {
    seed(HTTP_JARS_KEY, {
      env1: {
        "example.com": [null, { name: "", domain: "" }, { name: "sid", value: "1", domain: "example.com", sameSite: "STRICT" }],
        "empty.com": [null],
      },
      env2: "nope",
      env3: { "x.com": [] },
    });
    const jars = getStoredCookieJars();
    expect(Object.keys(jars)).toEqual(["env1"]);
    expect(jars.env1["example.com"][0]).toMatchObject({ name: "sid", sameSite: "Strict", path: "/" });
    expect(jars.env1["empty.com"]).toBeUndefined();

    const clone = cloneCookieJar(jars);
    expect(clone).toEqual(jars);
    expect(clone).not.toBe(jars);
    clone.env1["example.com"][0].value = "changed";
    expect(jars.env1["example.com"][0].value).toBe("1");

    storeCookieJars({ env1: {} });
    expect(getStoredCookieJars()).toEqual({});
  });
});

describe("http client history, runs and simulations", () => {
  it("requires a valid request for history and fills defaults", () => {
    seed(HTTP_HISTORY_KEY, [
      null,
      {},
      { request: null, url: "https://ignored" },
      {
        url: "https://example.com",
        status: "200",
        durationMs: "fast",
        sizeBytes: null,
        requestId: 7,
        environmentId: 9,
        request: { method: "patch", url: "https://fallback.example" },
      },
    ]);
    const history = getStoredHistory();
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      url: "https://example.com",
      status: 0,
      durationMs: 0,
      sizeBytes: 0,
      requestId: null,
      environmentId: "",
    });
    expect(history[0].method).toBe("PATCH");
    expect(history[0].request.url).toBe("https://fallback.example");
    storeHistory(Array.from({ length: 120 }, (_, index) => ({
      ...history[0],
      id: `h${index}`,
    })));
    expect(getStoredHistory()).toHaveLength(80);
  });

  it("sanitizes run steps including headers, tests and extracted values", () => {
    seed(HTTP_RUNS_KEY, [
      null,
      "nope",
      {
        status: "weird",
        method: "bogus",
        iterations: "2",
        error: 4,
        extracted: { a: "1", b: 2 },
        tests: [null, { name: "ok", passed: true }, { name: 4, passed: "no" }],
        responseHeaders: [null, { name: "X", value: "Y" }, { name: 1 }],
        at: "now",
      },
    ]);
    const [step] = getStoredRunSteps();
    expect(step).toMatchObject({
      name: "Request",
      method: "GET",
      status: "passed",
      iterations: 1,
      error: null,
      extracted: { a: "1" },
      at: expect.any(Number),
    });
    expect(step.tests).toEqual([
      { name: "ok", passed: true, message: "" },
      { name: "", passed: false, message: "" },
    ]);
    expect(step.responseHeaders).toEqual([
      { name: "X", value: "Y" },
      { name: "", value: "" },
    ]);
    storeRunSteps(Array.from({ length: 500 }, (_, index) => ({ ...step, requestId: `r${index}` })));
    expect(getStoredRunSteps()).toHaveLength(400);
  });

  it("sanitizes simulations and stores only the most recent 60", () => {
    seed(HTTP_SIMULATIONS_KEY, [
      null,
      { kind: "bogus", iterations: "5", ok: "no", expectedStatus: "x" },
      { kind: "load", label: "", requestId: 4, method: "bad", numbers: "x" },
    ]);
    const [first, second] = getStoredSimulations();
    expect(first).toMatchObject({ kind: "smoke", iterations: 1, ok: true, expectedStatus: 200, label: "Simulation" });
    expect(second).toMatchObject({ kind: "load", method: "GET", expectedStatus: 200 });
    storeSimulations(Array.from({ length: 100 }, (_, index) => ({ ...first, id: `s${index}` })));
    expect(getStoredSimulations()).toHaveLength(60);
  });
});

describe("http client tabs and hydration", () => {
  it("reads per-repository tabs and merges writes", () => {
    seed(HTTP_TABS_KEY, {
      a: { open: ["1", 2, "3"], active: "3" },
      b: { open: "nope", active: 7 },
      c: null,
    });
    expect(getStoredTabs("a")).toEqual({ open: ["1", "3"], active: "3" });
    expect(getStoredTabs("b")).toEqual({ open: [], active: null });
    expect(getStoredTabs("c")).toEqual({ open: [], active: null });
    expect(getStoredTabs("missing")).toEqual({ open: [], active: null });

    storeTabs("a", { open: ["1"], active: "1" });
    storeTabs("b", { open: ["2"], active: "2" });
    expect(getStoredTabs("a")).toEqual({ open: ["1"], active: "1" });
    expect(getStoredTabs("b")).toEqual({ open: ["2"], active: "2" });
  });

  it("hydrates missing keys from the persisted app state and ignores failures", async () => {
    ipc.mockResolvedValueOnce(JSON.stringify({
      [HTTP_REQUESTS_KEY]: JSON.stringify([{ id: "r", url: "https://x" }]),
      [HTTP_SETTINGS_KEY]: JSON.stringify({ timeoutMs: 1234 }),
      ignoredKey: "value",
      [HTTP_COLLECTIONS_KEY]: 42,
    }) as never);
    localStorage.setItem(HTTP_SETTINGS_KEY, JSON.stringify({ timeoutMs: 9999 }));
    await hydrateHttpClientStorage();
    expect(getStoredRequests()).toHaveLength(1);
    expect(getStoredSettings().timeoutMs).toBe(9999);

    ipc.mockResolvedValueOnce("not json" as never);
    await expect(hydrateHttpClientStorage()).resolves.toBeUndefined();

    ipc.mockRejectedValueOnce(new Error("boom"));
    await expect(hydrateHttpClientStorage()).resolves.toBeUndefined();

    ipc.mockResolvedValueOnce(null as never);
    await expect(hydrateHttpClientStorage()).resolves.toBeUndefined();
  });

  it("mirrors writes to the app state after a debounce", async () => {
    vi.useFakeTimers();
    storeRequests([createDraftRequest({ name: "Mirror" })]);
    expect(ipc).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(600);
    expect(ipc).toHaveBeenCalledWith("write_app_state", expect.objectContaining({ name: "gitswamp-http-store" }));
    const payload = JSON.parse((ipc.mock.calls[0][1] as { contents: string }).contents);
    expect(payload[HTTP_REQUESTS_KEY]).toContain("Mirror");
  });
});
