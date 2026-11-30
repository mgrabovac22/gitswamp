import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useHttpClient, type HttpClientController } from "@/features/repository/http-client/useHttpClient";
import HttpClientPanel from "@/features/repository/http-client/components/HttpClientPanel.vue";
import HttpRequestEditor from "@/features/repository/http-client/components/HttpRequestEditor.vue";
import HttpResponseViewer from "@/features/repository/http-client/components/HttpResponseViewer.vue";
import HttpCookieManager from "@/features/repository/http-client/components/HttpCookieManager.vue";
import HttpSimulationView from "@/features/repository/http-client/components/HttpSimulationView.vue";
import { createEmptyCookie, createEmptyExtractor, keyValue } from "@/features/repository/http-client/httpClient.utils";
import { HTTP_ENVIRONMENTS_KEY, HTTP_REQUESTS_KEY, HTTP_SETTINGS_KEY } from "@/features/repository/http-client/httpClientStorage";
import type { HttpResponseData } from "@/features/repository/http-client/httpClient.types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const ipc = vi.mocked(invoke);
const mounted: VueWrapper[] = [];
const result: HttpResponseData = {
  status: 200, statusText: "OK", headers: [{ name: "Set-Cookie", value: "session=sample; Path=/api; Secure" }],
  body: '{"version":"2"}', bodyBase64: null, isBinary: false, sizeBytes: 15, durationMs: 18, finalUrl: "https://example.test/api",
};

async function workspace() {
  const path = ref("/work/first");
  let api!: HttpClientController;
  const wrapper = mount(defineComponent({
    setup() {
      api = useHttpClient(() => path.value);
      return () => h("div");
    },
  }));
  mounted.push(wrapper);
  await flushPromises();
  return { api, path, wrapper };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  localStorage.setItem(HTTP_ENVIRONMENTS_KEY, "[]");
  ipc.mockReset();
  ipc.mockImplementation(async name => (name === "http_send_request" ? result : null) as never);
});
afterEach(async () => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount();
  await vi.runOnlyPendingTimersAsync();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("API Pulse workspace", () => {
  it("creates, reorders, duplicates and deletes a nested collection without deleting unrelated requests", async () => {
    const { api } = await workspace();
    const parent = api.createCollection();
    api.renameCollection(parent.id, "Endpoints");
    const child = api.createCollection(parent.id);
    const a = api.newRequest(child.id, "POST");
    const b = api.newRequest(child.id);
    const loose = api.newRequest();
    api.renameRequest(b.id, "List items");
    api.reorderRequestInCollection(b.id, -1);
    expect(api.requestsForCollection(child.id).map(item => item.id)).toEqual([b.id, a.id]);
    api.duplicateRequest(b.id);
    expect(api.activeRequest.value).toMatchObject({ name: "List items copy", collectionId: child.id });
    api.deleteCollection(parent.id);
    expect(api.visibleCollections.value).toEqual([]);
    expect(api.visibleRequests.value.map(item => item.id)).toEqual([loose.id]);
    expect(api.openRequests.value.map(item => item.id)).toEqual([loose.id]);
  });

  it("keeps requests and tabs scoped to the selected repository", async () => {
    const { api, path } = await workspace();
    const first = api.newRequest();
    expect(first.repoPath).toBe("/work/first");
    path.value = "/work/second";
    await nextTick();
    expect(api.visibleRequests.value).toEqual([]);
    expect(api.activeRequest.value).toBeNull();
    const second = api.newRequest();
    path.value = "/work/first";
    await nextTick();
    expect(api.visibleRequests.value.map(item => item.id)).toEqual([first.id]);
    expect(api.visibleRequests.value.some(item => item.id === second.id)).toBe(false);
  });

  it("round-trips a collection with linked headers into a new scope", async () => {
    const { api } = await workspace();
    const parent = api.createCollection();
    const child = api.createCollection(parent.id);
    const header = api.createHeaderDocument("Shared");
    const request = api.newRequest(child.id);
    api.activeRequest.value!.headerDocumentIds = [header.id];
    const bundle = api.bundleForCollection(parent.id)!;
    expect(bundle.requests.map(item => item.id)).toEqual([request.id]);
    expect(bundle.headerDocuments.map(item => item.id)).toEqual([header.id]);
    const imported = api.importBundle(bundle, { scope: "global" });
    expect(imported).toEqual({ collections: 2, requests: 1, headerDocuments: 1 });
    const global = api.requests.value.find(item => item.scope === "global")!;
    expect(global.id).not.toBe(request.id);
    expect(global.headerDocumentIds[0]).not.toBe(header.id);
    expect(api.headerDocuments.value.find(item => item.id === global.headerDocumentIds[0])?.name).toContain("Shared");
    api.deleteHeaderDocument(global.headerDocumentIds[0]);
    expect(global.headerDocumentIds).toEqual([]);
  });

  it("imports a positional cURL address and includes headers in the generated command", async () => {
    const { api } = await workspace();
    api.importCurl("curl -X POST https://example.test/api -H 'X-Env: test' -d 'hello world'");
    expect(api.activeRequest.value).toMatchObject({ url: "https://example.test/api", method: "POST", body: { raw: "hello world" } });
    expect(api.curlForActive()).toContain("X-Env: test");
    expect(api.curlForActive()).toContain("hello world");
    api.importCurl("curl");
    expect(api.requests.value).toHaveLength(1);
  });

  it("sends resolved variables, stores response cookies and exposes extracted values", async () => {
    const { api } = await workspace();
    api.newRequest();
    const active = api.activeRequest.value!;
    api.setSessionVariable("host", "example.test");
    active.url = "https://{{host}}/api";
    active.extractors = [
      { ...createEmptyExtractor(), variable: "version", source: "json", expression: "$.version" },
      { ...createEmptyExtractor(), variable: "status", source: "status", scope: "environment" },
    ];
    active.headers = [keyValue("X-Client", "GitSwamp")];
    await api.sendActive();
    expect(ipc).toHaveBeenCalledWith("http_send_request", { payload: expect.objectContaining({
      method: "GET", url: "https://example.test/api", headers: [{ name: "X-Client", value: "GitSwamp" }],
    }) });
    expect(api.lastExtracted.value).toEqual({ version: "2", status: "200" });
    expect(api.sessionVariables.value.version).toBe("2");
    expect(api.environmentVariables.value.status).toBe("200");
    expect(api.history.value[0]).toMatchObject({ status: 200, requestId: active.id });
    await api.sendActive();
    expect(ipc).toHaveBeenLastCalledWith("http_send_request", { payload: expect.objectContaining({
      headers: expect.arrayContaining([{ name: "Cookie", value: "session=sample" }]),
    }) });
    api.clearResponse();
    api.clearHistory();
    expect(api.response.value).toBeNull();
    expect(api.history.value).toEqual([]);
  });

  it("does not append failed requests to history and releases the busy state", async () => {
    ipc.mockImplementation(async name => {
      if (name === "http_send_request") throw new Error("Request timed out");
      return null as never;
    });
    const { api } = await workspace();
    api.newRequest();
    api.activeRequest.value!.url = "https://example.test/api";
    await api.sendActive();
    expect(api.loading.value).toBe(false);
    expect(api.responseError.value).toBe("Request timed out");
    expect(api.history.value).toEqual([]);
  });

  it("sends runner steps in order, records failures, and can clear a completed run", async () => {
    const { api } = await workspace();
    ipc.mockImplementation(async (_name, args) => {
      const { payload: { url } } = args as { payload: { url: string } };
      if (url.endsWith("/fail")) throw new Error("offline");
      return { ...result, finalUrl: url } as never;
    });
    const collection = api.createCollection();
    for (const url of ["https://example.test/api", "https://example.test/fail", "https://example.test/final"]) {
      api.newRequest(collection.id);
      api.activeRequest.value!.url = url;
    }
    api.runCollection(collection.id);
    await vi.waitFor(() => expect(api.runActive.value).toBe(false));
    expect(api.runSteps.value.map(step => step.status)).toEqual(["passed", "failed", "passed"]);
    expect(api.runSteps.value[1].error).toBe("offline");
    expect(api.runSteps.value[2].url).toBe("https://example.test/final");
    api.clearRun();
    expect(api.runSteps.value).toEqual([]);
  });

  it("probes the endpoint once per selected simulation and applies custom limits", async () => {
    const { api } = await workspace();
    api.newRequest();
    api.activeRequest.value!.url = "https://example.test/api";
    api.updateSimulationConfig("stress", { ...api.simulationConfigFor("stress"), thresholdMs: 1, iterations: 20 });
    await api.runSimulations(["stress", "load"]);
    expect(ipc.mock.calls.filter(([name]) => name === "http_send_request")).toHaveLength(2);
    expect(api.simulationResults.value.find(item => item.kind === "stress"))
      .toMatchObject({ requests: 20, failed: 1, ok: false });
    api.clearSimulationResults();
    expect(api.simulationResults.value).toEqual([]);
  });

  it("maintains independent cookie jars for environments", async () => {
    const { api } = await workspace();
    const initial = api.activeEnvironmentId.value;
    api.saveCookieToJar({ ...createEmptyCookie("example.test"), name: "a", value: "first" });
    const second = api.addEnvironment();
    api.selectEnvironment(second.id);
    expect(api.activeCookieCount.value).toBe(0);
    api.saveCookieToJar({ ...createEmptyCookie("example.test"), name: "b", value: "second" });
    expect(api.exportJar()).toContain("second");
    expect(api.exportJar()).not.toContain("first");
    api.clearJarDomain("example.test");
    expect(api.activeCookieCount.value).toBe(0);
    api.selectEnvironment(initial);
    expect(api.activeCookieCount.value).toBe(1);
    api.deleteEnvironment(second.id);
    expect(api.environments.value.some(environment => environment.id === second.id)).toBe(false);
  });

  it("hydrates only missing settings from disk and normalizes an imported request", async () => {
    localStorage.setItem(HTTP_SETTINGS_KEY, '{"timeoutMs":4321}');
    ipc.mockImplementation(async name => (name === "read_app_state" ? JSON.stringify({
      [HTTP_REQUESTS_KEY]: JSON.stringify([{ id: "old", name: "Old request", url: "https://example.test", scope: "global", method: "patch" }]),
      [HTTP_SETTINGS_KEY]: '{"timeoutMs":5000}',
    }) : null) as never);
    const { api } = await workspace();
    expect(api.settings.value.timeoutMs).toBe(4321);
    expect(api.visibleRequests.value[0]).toMatchObject({ name: "Old request", method: "PATCH", headers: [], params: [] });
    api.openRequest("old");
    expect(api.activeRequest.value?.id).toBe("old");
    api.deleteRequest("old");
    expect(api.activeRequest.value).toBeNull();
  });

  it("edits a request in the real panel and shows the returned body, headers and cookies", async () => {
    const wrapper = mount(HttpClientPanel, { props: { repoPath: "/work/ui" }, global: { stubs: { teleport: true } } });
    mounted.push(wrapper);
    await flushPromises();
    await wrapper.get('[title="New request"]').trigger("click");
    const editor = wrapper.getComponent(HttpRequestEditor);
    const button = (label: string) => editor.findAll("button").find(item => item.text().trim() === label)!;
    await editor.get('input[placeholder^="https://"]').setValue(result.finalUrl);
    await editor.get("select").setValue("POST");
    await button("Body").trigger("click");
    await button("JSON").trigger("click");
    await editor.get("textarea").setValue('{"ready":true}');
    await button("Send").trigger("click");
    await flushPromises();
    expect(ipc).toHaveBeenCalledWith("http_send_request", { payload: expect.objectContaining({
      method: "POST", url: result.finalUrl, body: '{"ready":true}',
    }) });
    const response = wrapper.getComponent(HttpResponseViewer);
    expect(response.text()).toContain("200");
    expect(response.text()).toContain("version");
    await response.findAll("button").find(item => /^headers/i.test(item.text()))!.trigger("click");
    expect(response.text()).toContain("Set-Cookie");
    await response.findAll("button").find(item => /^cookies/i.test(item.text()))!.trigger("click");
    expect(response.text()).toContain("session");
    await editor.get('[title="Open Cookie Manager"]').trigger("click");
    expect(wrapper.getComponent(HttpCookieManager).text()).toContain("session");
  });

  it("navigates from the request workspace to its simulation surface", async () => {
    const wrapper = mount(HttpClientPanel, { props: { repoPath: "/work/sim-ui" }, global: { stubs: { teleport: true } } });
    mounted.push(wrapper);
    await flushPromises();
    const control = wrapper.findAll("button").find(item => /simulat/i.test(item.attributes("title") ?? ""))!;
    await control.trigger("click");
    expect(wrapper.findComponent(HttpSimulationView).exists()).toBe(true);
    expect(ipc.mock.calls.filter(([name]) => name === "http_send_request")).toHaveLength(0);
  });
});
