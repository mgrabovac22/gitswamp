import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useHttpClient, type HttpClientController } from "@/features/repository/http-client/useHttpClient";
import {
  HTTP_ENVIRONMENTS_KEY,
  HTTP_HISTORY_KEY,
  HTTP_REQUESTS_KEY,
  HTTP_SETTINGS_KEY,
  HTTP_TABS_KEY,
} from "@/features/repository/http-client/httpClientStorage";
import {
  createEmptyCookie,
  createEmptyExtractor,
  createHeaderDocument,
  keyValue,
  serializeExportBundle,
} from "@/features/repository/http-client/httpClient.utils";
import { useToast } from "@/shared/notifications/useToast";
import type { HttpExportBundle, HttpResponseData } from "@/features/repository/http-client/httpClient.types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);
const mounted: VueWrapper[] = [];
const toasts = useToast().toasts;

const result: HttpResponseData = {
  status: 200,
  statusText: "OK",
  headers: [
    { name: "Content-Type", value: "application/json" },
    { name: "Set-Cookie", value: "session=sample; Path=/api; Secure" },
  ],
  body: '{"version":"2"}',
  bodyBase64: null,
  isBinary: false,
  sizeBytes: 15,
  durationMs: 18,
  finalUrl: "https://example.test/api",
};

async function workspace(path = "/work/first") {
  const repo = ref(path);
  let api!: HttpClientController;
  const wrapper = mount(defineComponent({
    setup() {
      api = useHttpClient(() => repo.value);
      return () => h("div");
    },
  }));
  mounted.push(wrapper);
  await flushPromises();
  return { api, repo };
}

function resetToasts(): void {
  toasts.value.splice(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem(HTTP_ENVIRONMENTS_KEY, "[]");
  resetToasts();
  ipc.mockReset();
  ipc.mockImplementation(async name => (name === "http_send_request" ? result : null) as never);
});

afterEach(async () => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
  await vi.runOnlyPendingTimersAsync();
  vi.clearAllTimers();
  vi.useRealTimers();
  resetToasts();
});

describe("useHttpClient request editing", () => {
  it("creates requests in collections and globals while keeping tabs consistent", async () => {
    const { api } = await workspace();
    const collection = api.createCollection();
    expect(collection).toMatchObject({ scope: "repo", repoPath: "/work/first", parentId: null });
    const child = api.createCollection(collection.id);
    expect(child.name).toBe("New folder");

    const first = api.newRequest(child.id, "POST");
    expect(first).toMatchObject({ method: "POST", collectionId: child.id, scope: "repo", name: "New folder request" });
    const second = api.newRequest();
    expect(second.name).toBe("New request");
    expect(api.openIds.value).toEqual([first.id, second.id]);
    expect(api.activeId.value).toBe(second.id);

    api.openRequest(first.id);
    expect(api.activeId.value).toBe(first.id);
    api.closeTab(first.id);
    expect(api.activeId.value).toBe(second.id);
    api.closeTab("missing");
    api.openRequest("missing");
    expect(api.openIds.value).toEqual([second.id]);

    api.closeTab(second.id);
    expect(api.activeId.value).toBeNull();
    api.deleteRequest(second.id);
    expect(api.requests.value.map(item => item.id)).toEqual([first.id]);
    api.deleteRequest(first.id);
    expect(api.requests.value).toEqual([]);
  });

  it("duplicates, renames, reorders and moves requests between collections", async () => {
    const { api } = await workspace();
    const left = api.createCollection();
    const right = api.createCollection();
    api.renameCollection(left.id, "Left");
    api.renameCollection(left.id, "   ");
    api.renameCollection("missing", "Ignored");
    expect(api.collections.value.find(item => item.id === left.id)?.name).toBe("Left");

    const alpha = api.newRequest(left.id, "GET");
    alpha.name = "Alpha";
    const beta = api.newRequest(left.id, "GET");
    beta.name = "Beta";
    expect(api.requestsForCollection(left.id).map(item => item.name)).toEqual(["Alpha", "Beta"]);
    api.reorderRequestInCollection(beta.id, -1);
    expect(api.requestsForCollection(left.id).map(item => item.name)).toEqual(["Beta", "Alpha"]);
    api.reorderRequestInCollection(beta.id, -1);
    api.reorderRequestInCollection("missing", 1);

    api.renameRequest(alpha.id, "  Renamed  ");
    api.renameRequest(alpha.id, "  ");
    api.renameRequest("missing", "Nope");
    expect(alpha.name).toBe("Renamed");

    api.duplicateRequest(alpha.id);
    const copy = api.activeRequest.value!;
    expect(copy.name).toBe("Renamed copy");
    expect(copy.collectionId).toBe(left.id);
    api.duplicateRequest("missing");

    api.moveRequestToCollection(copy.id, right.id);
    expect(copy.collectionId).toBe(right.id);
    api.moveRequestToCollection(copy.id, null);
    expect(copy.collectionId).toBeNull();
    api.moveRequestToCollection("missing", left.id);

    api.deleteCollection(left.id);
    expect(api.collections.value.some(item => item.id === left.id)).toBe(false);
    expect(api.requests.value.some(item => item.id === alpha.id)).toBe(false);
  });

  it("tracks nested collections scoped to the repository and globals", async () => {
    const { api, repo } = await workspace();
    const root = api.createCollection();
    const child = api.createCollection(root.id);
    const request = api.newRequest(child.id);
    expect(api.visibleRequests.value.map(item => item.id)).toContain(request.id);

    root.scope = "global";
    root.repoPath = "";
    request.repoPath = "/work/other";
    await nextTick();
    expect(api.visibleRequests.value.map(item => item.id)).toContain(request.id);

    const globalDoc = api.createHeaderDocument("Global set");
    globalDoc.scope = "global";
    await nextTick();
    expect(api.visibleHeaderDocuments.value.map(item => item.id)).toContain(globalDoc.id);

    repo.value = "/work/second";
    await nextTick();
    expect(api.collectionHeadersFor(request)).toEqual([]);
    expect(api.visibleHeaderDocuments.value.map(item => item.id)).toContain(globalDoc.id);
  });

  it("switches repository scope and clears transient response state", async () => {
    const { api, repo } = await workspace();
    const request = api.newRequest();
    api.response.value = result;
    api.responseError.value = "old";
    api.testResults.value = [{ name: "old", passed: true, message: "" }];
    repo.value = "/work/second";
    await nextTick();
    expect(api.activeRequest.value).toBeNull();
    expect(api.response.value).toBeNull();
    expect(api.responseError.value).toBeNull();
    expect(api.testResults.value).toEqual([]);

    repo.value = "";
    await nextTick();
    const global = api.newRequest();
    expect(global.scope).toBe("global");
    expect(api.repoKey.value).toBe("__global__");
    expect(request.repoPath).toBe("/work/first");
  });
});

describe("useHttpClient sending", () => {
  it("sends resolved variables, cookies, scripts, tests and extractors", async () => {
    const { api } = await workspace();
    api.newRequest();
    const active = api.activeRequest.value!;
    api.setSessionVariable("host", "example.test");
    api.setSessionVariable("  ", "ignored");
    active.url = "https://{{host}}/api";
    active.headers = [keyValue("X-Client", "GitSwamp")];
    active.scripts = "pm.environment.set('from_script', 'yes');";
    active.tests = "pm.test('status', () => pm.expect(pm.response.code).toBe(200));";
    active.extractors = [
      { ...createEmptyExtractor(), variable: "version", source: "json", expression: "$.version" },
      { ...createEmptyExtractor(), variable: "status", source: "status", scope: "environment" },
    ];

    await api.sendActive();

    expect(ipc).toHaveBeenCalledWith("http_send_request", { payload: expect.objectContaining({
      method: "GET",
      url: "https://example.test/api",
      headers: [{ name: "X-Client", value: "GitSwamp" }],
      timeoutMs: 30000,
      followRedirects: true,
    }) });
    expect(api.response.value).toEqual(result);
    expect(api.responseDurationMs.value).toBe(18);
    expect(api.timeline.value.map(entry => entry.label)).toEqual([
      "Request prepared", "Waiting for server", "Content download",
    ]);
    expect(api.testResults.value).toEqual([{ name: "status", passed: true, message: "" }]);
    expect(api.lastExtracted.value).toEqual({ version: "2", status: "200" });
    expect(api.sessionVariables.value.version).toBe("2");
    expect(api.environmentVariables.value.status).toBe("200");
    expect(api.environmentVariables.value.from_script).toBe("yes");
    expect(api.history.value[0]).toMatchObject({
      status: 200, requestId: active.id, url: "https://example.test/api",
    });

    await api.sendActive();
    expect(ipc).toHaveBeenLastCalledWith("http_send_request", { payload: expect.objectContaining({
      headers: expect.arrayContaining([{ name: "Cookie", value: "session=sample" }]),
    }) });
  });

  it("warns about unresolved variables while still sending the request", async () => {
    const { api } = await workspace();
    api.newRequest();
    api.activeRequest.value!.url = "https://example.test/{{missing}}";
    await api.sendActive();
    expect(toasts.value.at(-1)?.message).toContain("Unresolved variables: missing");
    expect(ipc).toHaveBeenCalledWith("http_send_request", { payload: expect.objectContaining({
      url: "https://example.test/{{missing}}",
    }) });
  });

  it("blocks concurrent sends and releases the busy state on errors", async () => {
    const { api } = await workspace();
    api.newRequest();
    api.activeRequest.value!.url = "https://example.test/api";

    let release!: (value: never) => void;
    ipc.mockImplementation(async name => {
      if (name === "http_send_request") {
        return new Promise<never>(resolve => { release = resolve as (value: never) => void; });
      }
      return null as never;
    });
    const first = api.sendRequest(api.activeRequest.value!);
    await flushPromises();
    expect(api.loading.value).toBe(true);
    await api.sendActive();
    expect(toasts.value.at(-1)?.message).toBe("A request or run is already in progress.");
    const toastCount = toasts.value.length;
    await api.sendRequest(api.activeRequest.value!, { keepResponse: true });
    expect(toasts.value.length).toBe(toastCount);
    release(result as never);
    await first;
    expect(api.loading.value).toBe(false);

    ipc.mockImplementation(async name => {
      if (name === "http_send_request") throw new Error("Request timed out");
      return null as never;
    });
    await api.sendActive();
    expect(api.responseError.value).toBe("Request timed out");
    // A failed send does not append a new history entry (the earlier success is kept).
    expect(api.history.value).toHaveLength(1);

    ipc.mockImplementation(async name => {
      if (name === "http_send_request") throw "plain failure";
      return null as never;
    });
    await api.sendActive();
    expect(api.responseError.value).toBe("plain failure");

    ipc.mockImplementation(async name => {
      if (name === "http_send_request") throw {};
      return null as never;
    });
    await api.sendActive();
    expect(api.responseError.value).toBe("[object Object]");
    expect(api.loading.value).toBe(false);
  });

  it("clears response, history and session variables", async () => {
    const { api } = await workspace();
    api.newRequest();
    await api.sendActive();
    expect(api.history.value).toHaveLength(1);
    api.responseError.value = "stale";
    api.testResults.value = [{ name: "x", passed: false, message: "no" }];
    api.timeline.value = [{ label: "x", durationMs: 1, offsetMs: 0, tone: "info" }];
    api.clearResponse();
    expect(api.response.value).toBeNull();
    expect(api.responseError.value).toBeNull();
    expect(api.testResults.value).toEqual([]);
    expect(api.timeline.value).toEqual([]);
    api.clearHistory();
    expect(api.history.value).toEqual([]);
    api.setSessionVariable("token", "abc");
    api.clearSessionVariables();
    expect(api.sessionVariables.value).toEqual({});
  });

  it("skips sending when no request is active", async () => {
    const { api } = await workspace();
    await api.sendActive();
    expect(ipc.mock.calls.some(([name]) => name === "http_send_request")).toBe(false);
  });
});

describe("useHttpClient runs and simulations", () => {
  it("runs requests with iterations, delays and records per-collection stats", async () => {
    const { api } = await workspace();
    const collection = api.createCollection();
    api.newRequest(collection.id);
    const active = api.activeRequest.value!;
    active.url = "https://example.test/one";
    active.iterations = 2;
    active.delayMs = 25;

    api.runCollection(collection.id);
    await flushPromises();
    expect(ipc.mock.calls.filter(([name]) => name === "http_send_request")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(30);
    await flushPromises();

    expect(api.runActive.value).toBe(false);
    expect(api.runSteps.value[0]).toMatchObject({ status: "passed", iterations: 2, httpStatus: 200, durationMs: 36 });
    expect(api.runStats.value).toMatchObject({ total: 1, passed: 1, failed: 0 });
    expect(api.collectionStats.value[collection.id]).toMatchObject({ total: 1, passed: 1 });
    api.clearRun();
    expect(api.runSteps.value).toEqual([]);
    expect(api.runStats.value).toBeNull();
  });

  it("stops a run and marks the remaining steps as skipped", async () => {
    const { api } = await workspace();
    const collection = api.createCollection();
    for (const url of ["https://example.test/one", "https://example.test/two"]) {
      api.newRequest(collection.id);
      api.activeRequest.value!.url = url;
    }
    let release!: (value: never) => void;
    ipc.mockImplementation(async name => {
      if (name !== "http_send_request") return null as never;
      return new Promise<never>(resolve => { release = resolve; });
    });

    api.runCollection(collection.id);
    await flushPromises();
    api.stopRun();
    release({ ...result, finalUrl: "https://example.test/one" } as never);
    await flushPromises();
    await vi.advanceTimersByTimeAsync(10);
    await flushPromises();

    expect(api.runActive.value).toBe(false);
    expect(api.runSteps.value.map(step => step.status)).toEqual(["passed", "skipped"]);
    expect(toasts.value.some(toast => toast.message === "Run stopped.")).toBe(true);
  });

  it("records failed iterations and runs the whole workspace", async () => {
    const { api } = await workspace();
    const collection = api.createCollection();
    api.newRequest(collection.id);
    api.activeRequest.value!.url = "https://example.test/collection";
    api.activeRequest.value!.iterations = 2;
    const loose = api.newRequest();
    loose.url = "https://example.test/loose";

    let calls = 0;
    ipc.mockImplementation(async name => {
      if (name !== "http_send_request") return null as never;
      calls += 1;
      if (calls === 2) throw new Error("second attempt failed");
      return result as never;
    });

    api.runAll();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(10);
    await flushPromises();

    expect(api.runSteps.value.map(step => step.status)).toEqual(["failed", "passed"]);
    expect(api.runSteps.value[0].error).toBe("second attempt failed");
    expect(toasts.value.some(toast => /failed request/.test(toast.message))).toBe(true);
    expect(api.runActive.value).toBe(false);

    api.runActiveRequest();
    await flushPromises();
    expect(api.runSteps.value).toHaveLength(1);
    expect(api.runSteps.value[0].requestId).toBe(loose.id);
  });

  it("ignores empty or duplicate runs", async () => {
    const { api } = await workspace();
    api.runAll();
    await flushPromises();
    expect(api.runSteps.value).toEqual([]);
    api.runCollection("missing");
    await flushPromises();
    expect(api.runSteps.value).toEqual([]);
  });

  it("clamps simulation configuration and resets defaults", async () => {
    const { api } = await workspace();
    expect(api.simulationConfigFor("smoke").iterations).toBeGreaterThan(0);
    api.updateSimulationConfig("load", { iterations: 9999, thresholdMs: -50, expectedStatus: 1000 });
    expect(api.settings.value.simulationConfig.load).toEqual({ iterations: 500, thresholdMs: 0, expectedStatus: 599 });
    expect(api.simulationConfigFor("load")).toEqual({ iterations: 500, thresholdMs: 0, expectedStatus: 599 });
    api.resetSimulationConfig("load");
    expect(api.settings.value.simulationConfig.load).toBeUndefined();
  });

  it("reports a missing request and failed probes during simulations", async () => {
    const { api } = await workspace();
    await api.runSimulations(["smoke"]);
    expect(toasts.value.at(-1)?.message).toBe("Open a request before running simulated tests.");
    expect(api.simulationActive.value).toBe(false);

    api.newRequest();
    api.activeRequest.value!.url = "https://example.test/api";
    ipc.mockImplementation(async name => {
      if (name === "http_send_request") throw new Error("offline");
      return null as never;
    });
    await api.runSimulations(["smoke", "load"]);
    expect(api.simulationResults.value).toEqual([]);
    expect(toasts.value.some(toast => /probe failed/.test(toast.message))).toBe(true);
    expect(api.simulationActive.value).toBe(false);
  });

  it("stores simulations and clears them", async () => {
    const { api } = await workspace();
    api.newRequest();
    api.activeRequest.value!.url = "https://example.test/api";
    await api.runSimulations(["smoke"], api.activeRequest.value!.id);
    expect(api.simulationResults.value).toHaveLength(1);
    expect(api.simulationResults.value[0]).toMatchObject({ kind: "smoke", requestId: api.activeRequest.value!.id });
    api.clearSimulationResults();
    expect(api.simulationResults.value).toEqual([]);
  });
});

describe("useHttpClient environments and cookies", () => {
  it("adds, selects and deletes environments while guarding Local and the last one", async () => {
    const { api } = await workspace();
    const local = api.environments.value[0];
    api.deleteEnvironment(local.id);
    expect(toasts.value.at(-1)?.message).toBe("The Local environment cannot be deleted.");
    expect(api.environments.value).toHaveLength(1);

    const stage = api.addEnvironment();
    expect(stage.name).toBe("Environment");
    api.selectEnvironment(stage.id);
    expect(api.activeEnvironmentId.value).toBe(stage.id);
    api.deleteEnvironment(stage.id);
    expect(api.environments.value.some(item => item.id === stage.id)).toBe(false);
    expect(api.activeEnvironmentId.value).toBe(local.id);

    api.environments.value = [{ id: "only", name: "Prod", variables: [] }];
    api.deleteEnvironment("only");
    expect(toasts.value.at(-1)?.message).toBe("Keep at least one environment.");
    expect(api.environments.value).toHaveLength(1);
  });

  it("persists extracted environment variables and session values", async () => {
    const { api } = await workspace();
    const environment = api.environments.value[0];
    environment.variables = [
      { id: "kv1", key: "token", value: "old", enabled: true },
      { id: "kv2", key: "disabled", value: "no", enabled: false },
    ];
    api.persistVariables({ token: "new", added: "yes", disabled: "skip" });
    expect(environment.variables.map(item => [item.key, item.value])).toEqual([
      ["token", "new"], ["disabled", "no"], ["added", "yes"],
    ]);
    environment.variables = [];
    api.environments.value = [];
    api.persistVariables({ ignored: "x" });
    expect(environment.variables).toEqual([]);
  });

  it("saves, updates and removes cookies from the active jar", async () => {
    const { api } = await workspace();
    api.newRequest();
    api.activeRequest.value!.url = "https://api.example.test/items";

    api.saveCookieToJar({ ...createEmptyCookie(), name: "nosdomain", value: "x", domain: "" });
    expect(api.jarDomains.value).toEqual(["api.example.test"]);
    expect(api.activeJar.value["api.example.test"][0]).toMatchObject({ name: "nosdomain", fromJar: true });

    api.saveCookieToJar({ ...createEmptyCookie(), name: "sid", value: "one", domain: "api.example.test" });
    const sid = api.activeJar.value["api.example.test"].find(cookie => cookie.name === "sid")!;
    api.upsertJarCookie("api.example.test", { ...sid, value: "two" });
    expect(api.activeJar.value["api.example.test"].find(cookie => cookie.name === "sid")?.value).toBe("two");
    api.upsertJarCookie("other.example.test", { ...sid, id: "new-id", name: "other" });
    expect(api.jarDomains.value).toEqual(["api.example.test", "other.example.test"]);

    api.removeCookieFromJar("api.example.test", sid.id);
    expect(api.activeJar.value["api.example.test"].some(cookie => cookie.id === sid.id)).toBe(false);
    api.removeCookieFromJar("api.example.test", "missing");
    api.clearJarDomain("other.example.test");
    expect(api.jarDomains.value).toEqual(["api.example.test"]);
    expect(api.activeCookieCount.value).toBe(1);
    api.clearAllCookies();
    expect(api.jarDomains.value).toEqual([]);
  });

  it("warns when a cookie has no usable domain", async () => {
    const { api } = await workspace();
    api.saveCookieToJar({ ...createEmptyCookie(), name: "orphan", domain: "" });
    expect(toasts.value.at(-1)?.message).toBe("Set a domain before saving the cookie.");
    expect(api.jarDomains.value).toEqual([]);
  });

  it("imports and exports cookie jars with validation", async () => {
    const { api } = await workspace();
    api.newRequest();
    api.activeRequest.value!.url = "https://fallback.example/path";
    api.importJar(JSON.stringify([
      { ...createEmptyCookie(), name: "a", value: "1", domain: "one.example" },
      { ...createEmptyCookie(), name: "b", value: "2", domain: "" },
    ]));
    expect(api.jarDomains.value).toEqual(["fallback.example", "one.example"]);
    const exported = api.exportJar();
    expect(exported).toContain('"name": "a"');
    expect(JSON.parse(exported)).toHaveLength(2);

    api.importJar('{"not":"an array"}');
    expect(toasts.value.at(-1)?.message).toBe("Invalid cookie JSON.");
    api.importJar("{broken");
    expect(toasts.value.at(-1)?.message).toBe("Invalid cookie JSON.");
  });

  it("merges Set-Cookie headers, removes expired cookies and respects settings", async () => {
    const { api } = await workspace();
    api.newRequest();
    api.activeRequest.value!.url = "https://example.test/api";
    api.settings.value.autoManageCookies = false;
    await api.sendActive();
    expect(api.jarDomains.value).toEqual([]);
    api.settings.value.autoManageCookies = true;

    ipc.mockImplementation(async name => {
      if (name !== "http_send_request") return null as never;
      return {
        ...result,
        headers: [
          { name: "Set-Cookie", value: "fresh=1; Path=/api" },
          { name: "Set-Cookie", value: "expired=1; Max-Age=0" },
          { name: "Set-Cookie", value: "not-a-cookie" },
        ],
      } as never;
    });
    await api.sendActive();
    expect(api.activeJar.value["example.test"].map(cookie => cookie.name)).toEqual(["fresh"]);

    api.activeRequest.value!.headers = [keyValue("Cookie", "manual=1")];
    await api.sendActive();
    expect(ipc).toHaveBeenLastCalledWith("http_send_request", { payload: expect.objectContaining({
      headers: [{ name: "Cookie", value: "manual=1" }],
    }) });
  });

  it("skips jar cookies that are disabled, expired, insecure or path-mismatched", async () => {
    const { api } = await workspace();
    api.newRequest();
    api.activeRequest.value!.url = "http://example.test/public";
    ipc.mockImplementation(async name => (name === "http_send_request" ? result : null) as never);
    const base = { ...createEmptyCookie("example.test"), path: "/" };
    api.upsertJarCookie("example.test", { ...base, id: "secure", name: "secure", value: "1", secure: true });
    api.upsertJarCookie("example.test", { ...base, id: "disabled", name: "disabled", value: "1", enabled: false });
    api.upsertJarCookie("example.test", { ...base, id: "expired", name: "expired", value: "1", expires: Date.now() - 1 });
    api.upsertJarCookie("example.test", { ...base, id: "path", name: "path", value: "1", path: "/api" });
    api.upsertJarCookie("example.test", { ...base, id: "ok", name: "ok", value: "1", path: "/public" });

    await api.sendActive();
    expect(ipc).toHaveBeenLastCalledWith("http_send_request", { payload: expect.objectContaining({
      headers: expect.arrayContaining([{ name: "Cookie", value: "ok=1" }]),
    }) });
    const payload = ipc.mock.calls.at(-1)![1] as { payload: { headers: { name: string; value: string }[] } };
    const cookieHeader = payload.payload.headers.find(header => header.name === "Cookie")!;
    expect(cookieHeader.value).not.toContain("secure");
    expect(cookieHeader.value).not.toContain("disabled");
    expect(cookieHeader.value).not.toContain("expired");
    expect(cookieHeader.value).not.toContain("path=");

    expect(api.curlForActive()).toContain("ok=1");
  });
});

describe("useHttpClient header documents, inheritance and sharing", () => {
  it("creates, renames and deletes header documents and detaches them from requests", async () => {
    const { api } = await workspace();
    const first = api.createHeaderDocument();
    expect(first.name).toBe("Header set");
    expect(api.createHeaderDocument().name).toBe("Header set 2");
    const named = api.createHeaderDocument("Auth");
    expect(named.name).toBe("Auth");
    api.renameHeaderDocument(first.id, "Renamed");
    api.renameHeaderDocument(first.id, "  ");
    api.renameHeaderDocument("missing", "x");
    expect(first.name).toBe("Renamed");

    const request = api.newRequest();
    request.headerDocumentIds = [first.id];
    api.deleteHeaderDocument(first.id);
    expect(api.headerDocuments.value.some(item => item.id === first.id)).toBe(false);
    expect(request.headerDocumentIds).toEqual([]);
    api.deleteHeaderDocument("missing");
  });

  it("exposes inherited headers from the collection chain and header sets", async () => {
    const { api } = await workspace();
    const parent = api.createCollection();
    parent.headers = [keyValue("X-Parent", "one"), keyValue("X-Disabled", "no", false)];
    const child = api.createCollection(parent.id);
    child.headers = [keyValue("X-Child", "two")];
    const document = api.createHeaderDocument("Shared");
    document.headers = [keyValue("X-Doc", "three")];
    const request = api.newRequest(child.id);
    request.headerDocumentIds = [document.id, "missing"];

    expect(api.collectionHeadersFor(request).map(item => item.key)).toEqual(["X-Parent", "X-Disabled", "X-Child"]);
    expect(api.headerDocumentHeadersFor(request).map(item => item.key)).toEqual(["X-Doc"]);
    expect(api.inheritedHeadersFor(request).map(item => item.key)).toEqual(["X-Parent", "X-Child", "X-Doc"]);
    expect(api.inheritedHeadersFor(null)).toEqual([]);
    expect(api.collectionHeadersFor(null)).toEqual([]);
  });

  it("builds and imports request, collection, workspace and header bundles", async () => {
    const { api } = await workspace();
    const collection = api.createCollection();
    const child = api.createCollection(collection.id);
    const document = api.createHeaderDocument("Shared");
    document.headers = [keyValue("X-Doc", "value")];
    const request = api.newRequest(child.id);
    request.headerDocumentIds = [document.id];

    expect(api.bundleForRequest(request.id)?.requests).toHaveLength(1);
    expect(api.bundleForRequest("missing")).toBeNull();
    expect(api.bundleForCollection(collection.id)?.collections).toHaveLength(2);
    expect(api.bundleForCollection("missing")).toBeNull();
    expect(api.bundleForWorkspace().requests).toHaveLength(1);
    expect(api.bundleForHeaderDocuments().headerDocuments).toHaveLength(1);

    const saved = JSON.parse(serializeExportBundle(api.bundleForCollection(collection.id)!)) as HttpExportBundle;
    const imported = api.importBundle(saved, { scope: "global", targetCollectionId: null });
    expect(imported).toEqual({ collections: 2, requests: 1, headerDocuments: 1 });
    expect(api.requests.value.filter(item => item.scope === "global")).toHaveLength(1);
    expect(api.requests.value.find(item => item.scope === "global")?.collectionId).toBeNull();
  });

  it("imports a curation bundle under an explicit target collection and uniquifies names", async () => {
    const { api } = await workspace();
    const target = api.createCollection();
    api.newRequest(target.id);
    const bundle = api.bundleForCollection(target.id)!;
    const result = api.importBundle(bundle, { targetCollectionId: target.id, repoPath: "/work/first" });
    expect(result.requests).toBe(1);
    const names = api.requestsForCollection(target.id).map(item => item.name);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });
});

describe("useHttpClient commands and clipboard", () => {
  it("builds and copies cURL commands", async () => {
    const { api } = await workspace();
    expect(api.curlForActive()).toBe("");
    api.newRequest();
    const active = api.activeRequest.value!;
    active.method = "POST";
    active.url = "https://example.test/api";
    active.headers = [keyValue("Content-Type", "application/json")];
    active.body = { ...active.body, mode: "json", raw: '{"a":1}' };

    expect(api.curlForActive()).toContain("curl");
    expect(api.curlForActive(false)).not.toContain("Cookie");

    const writeText = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText } });
    await api.copyAsCurl();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("https://example.test/api"));
    expect(toasts.value.at(-1)?.message).toBe("cURL copied to clipboard.");
  });

  it("falls back to a textarea when the clipboard API is unavailable", async () => {
    const { api } = await workspace();
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: undefined });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
    await api.copyText("payload", "Copied.");
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(toasts.value.at(-1)?.message).toBe("Copied.");

    Object.defineProperty(globalThis.navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn(async () => { throw new Error("blocked"); }) },
    });
    await api.copyText("payload", "Ignored.");
    expect(toasts.value.at(-1)?.message).toBe("Could not copy to clipboard.");
  });

  it("returns early when there is nothing to copy", async () => {
    const { api } = await workspace();
    const clipboard = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText: clipboard } });
    await api.copyAsCurl();
    expect(clipboard).not.toHaveBeenCalled();
  });
});

describe("useHttpClient persistence hydration", () => {
  it("loads stored settings, requests, history and tabs on mount", async () => {
    localStorage.setItem(HTTP_SETTINGS_KEY, JSON.stringify({ timeoutMs: 4321 }));
    localStorage.setItem(HTTP_REQUESTS_KEY, JSON.stringify([
      { id: "old", name: "Old request", url: "https://example.test", scope: "global", method: "patch" },
    ]));
    localStorage.setItem(HTTP_HISTORY_KEY, JSON.stringify([{
      id: "h1",
      method: "GET",
      url: "https://example.test",
      status: 200,
      request: { method: "GET", url: "https://example.test" },
    }]));
    // hydrate only fills keys the local store does not already contain.
    localStorage.removeItem(HTTP_ENVIRONMENTS_KEY);
    ipc.mockImplementation(async name => (name === "read_app_state" ? JSON.stringify({
      [HTTP_ENVIRONMENTS_KEY]: JSON.stringify([{ id: "env", name: "Stage", variables: [] }]),
    }) : null) as never);

    const { api } = await workspace();
    expect(api.settings.value.timeoutMs).toBe(4321);
    expect(api.visibleRequests.value[0]).toMatchObject({ name: "Old request", method: "PATCH", headers: [], params: [] });
    expect(api.history.value).toHaveLength(1);
    expect(api.activeEnvironment.value?.name).toBe("Stage");
    api.openRequest("old");
    expect(api.activeRequest.value?.id).toBe("old");
    api.deleteRequest("old");
    expect(api.activeRequest.value).toBeNull();
  });

  it("restores repository scoped tabs from storage", async () => {
    const request = {
      id: "stored",
      name: "Stored",
      method: "GET",
      url: "https://example.test",
      scope: "repo",
      repoPath: "/work/tabs",
    };
    localStorage.setItem(HTTP_REQUESTS_KEY, JSON.stringify([request]));
    localStorage.setItem(HTTP_TABS_KEY, JSON.stringify({
      "/work/tabs": { open: ["stored"], active: "stored" },
    }));
    const { api } = await workspace("/work/tabs");
    expect(api.openIds.value).toEqual(["stored"]);
    expect(api.activeId.value).toBe("stored");
  });
});
