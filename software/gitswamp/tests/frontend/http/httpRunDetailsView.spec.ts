import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { ref } from "vue";
import HttpRunDetailsView from "@/features/repository/http-client/components/HttpRunDetailsView.vue";
import type { HttpClientController } from "@/features/repository/http-client/useHttpClient";
import type { HttpRunStep } from "@/features/repository/http-client/httpClient.types";

function step(overrides: Partial<HttpRunStep> = {}): HttpRunStep {
  return {
    requestId: "req-1",
    collectionId: null,
    name: "List users",
    method: "GET",
    status: "passed",
    httpStatus: 200,
    durationMs: 120,
    sizeBytes: 2048,
    iterations: 1,
    error: null,
    extracted: {},
    tests: [],
    responseHeaders: [],
    responseBody: "",
    url: "https://api.test/users",
    at: 1000,
    ...overrides,
  };
}

function makeController(steps: HttpRunStep[], overrides: Record<string, unknown> = {}) {
  const runSteps = ref(steps);
  const runActive = ref(false);
  const runCursor = ref(-1);
  const collections = ref([{ id: "c1", name: "Smoke suite" }]);
  const stopRun = vi.fn(() => {
    runActive.value = false;
  });
  const clearRun = vi.fn(() => {
    runSteps.value = [];
  });
  const controller = { runSteps, runActive, runCursor, collections, stopRun, clearRun, ...overrides };
  return { controller: controller as unknown as HttpClientController, runSteps, runActive, runCursor, stopRun, clearRun };
}

function mountView(controller: HttpClientController, collectionId?: string | null) {
  return mount(HttpRunDetailsView, { props: { controller, collectionId } });
}

function buttonByText(wrapper: ReturnType<typeof mountView>, text: string) {
  return wrapper.findAll("button").find((button) => button.text().includes(text));
}

describe("HttpRunDetailsView", () => {
  it("shows the empty state and a clear action without steps", async () => {
    const { controller, clearRun } = makeController([]);
    const wrapper = mountView(controller);
    expect(wrapper.text()).toContain("No run yet. Start a run from a collection or the Run all button.");
    expect(wrapper.text()).toContain("Select a request to inspect its result.");
    await buttonByText(wrapper, "Clear")!.trigger("click");
    expect(clearRun).toHaveBeenCalledOnce();
    expect(wrapper.emitted("back")).toHaveLength(1);
  });

  it("renders run statistics for the supplied steps", () => {
    const { controller } = makeController([
      step({ requestId: "a", durationMs: 100, httpStatus: 200 }),
      step({ requestId: "b", status: "failed", httpStatus: 500, durationMs: 300 }),
      step({ requestId: "c", status: "skipped", httpStatus: 0, durationMs: 0 }),
    ]);
    const wrapper = mountView(controller);
    expect(wrapper.text()).toContain("Run details");
    expect(wrapper.text()).toContain("3 request(s)");
    expect(wrapper.text()).toContain("requests");
    expect(wrapper.text()).toContain("passed");
    expect(wrapper.text()).toContain("failed");
    expect(wrapper.text()).toContain("400 ms");
  });

  it("filters steps and names the collection", () => {
    const { controller } = makeController([
      step({ requestId: "a", collectionId: "c1", name: "In suite" }),
      step({ requestId: "b", collectionId: "other", name: "Outside" }),
    ]);
    const wrapper = mountView(controller, "c1");
    expect(wrapper.text()).toContain("Smoke suite");
    expect(wrapper.text()).toContain("In suite");
    expect(wrapper.text()).not.toContain("Outside");
    expect(wrapper.text()).toContain("1 request(s)");
  });

  it("omits the collection badge for an unknown collection id", () => {
    const { controller } = makeController([step({ collectionId: "c1" })]);
    const wrapper = mountView(controller, "missing");
    expect(wrapper.text()).not.toContain("Smoke suite");
    // Unknown collection filters everything out.
    expect(wrapper.text()).toContain("No run yet.");
  });

  it("stops an active run", async () => {
    const { controller, runActive, stopRun } = makeController([step()]);
    runActive.value = true;
    const wrapper = mountView(controller);
    await buttonByText(wrapper, "Stop")!.trigger("click");
    expect(stopRun).toHaveBeenCalledOnce();
    expect(runActive.value).toBe(false);
  });

  it("switches detail tabs and shows overview metadata", async () => {
    const { controller, runCursor } = makeController([
      step({
        status: "failed",
        httpStatus: 404,
        error: "boom",
        sizeBytes: 0,
        iterations: 3,
        extracted: { token: "abc" },
        tests: [
          { name: "status is 200", passed: false, message: "got 404" },
          { name: "body exists", passed: true, message: "" },
        ],
        responseHeaders: [{ name: "content-type", value: "application/json" }],
        responseBody: '{"ok":true}',
      }),
    ]);
    runCursor.value = 0;
    const wrapper = mountView(controller);
    expect(wrapper.text()).toContain("boom");
    expect(wrapper.text()).toContain("token = abc");
    expect(wrapper.text()).toContain("404");
    expect(wrapper.text()).toContain("3");
    expect(wrapper.html()).toContain("ring-2");

    await buttonByText(wrapper, "Assertions")!.trigger("click");
    expect(wrapper.text()).toContain("1 of 2 passed");
    expect(wrapper.text()).toContain("status is 200");
    expect(wrapper.text()).toContain("got 404");

    await buttonByText(wrapper, "Headers")!.trigger("click");
    expect(wrapper.text()).toContain("content-type");
    expect(wrapper.text()).toContain("application/json");

    await buttonByText(wrapper, "Body")!.trigger("click");
    expect(wrapper.find("pre").text()).toContain('"ok": true');
  });

  it("reports empty assertions, headers and an empty body", async () => {
    const { controller } = makeController([step({ status: "passed", responseBody: "   " })]);
    const wrapper = mountView(controller);
    await buttonByText(wrapper, "Assertions")!.trigger("click");
    expect(wrapper.text()).toContain("This request has no assertions.");
    await buttonByText(wrapper, "Headers")!.trigger("click");
    expect(wrapper.text()).toContain("No response headers captured.");
    await buttonByText(wrapper, "Body")!.trigger("click");
    expect(wrapper.find("pre").text()).toBe("(empty body)");
  });

  it("leaves non-JSON bodies as-is and caps very long bodies", async () => {
    const { controller } = makeController([step({ responseBody: "plain text body" })]);
    const wrapper = mountView(controller);
    await buttonByText(wrapper, "Body")!.trigger("click");
    expect(wrapper.find("pre").text()).toBe("plain text body");

    const long = "x".repeat(9000);
    const { controller: longController } = makeController([step({ responseBody: long })]);
    const longWrapper = mountView(longController);
    await buttonByText(longWrapper, "Body")!.trigger("click");
    expect(longWrapper.find("pre").text()).toHaveLength(8000);
  });

  it("clamps the selection when steps shrink and resets when empty", async () => {
    const { controller, runSteps } = makeController([
      step({ requestId: "a", name: "First" }),
      step({ requestId: "b", name: "Second" }),
    ]);
    const wrapper = mountView(controller);
    const second = wrapper.findAll("button").find((button) => button.text().includes("Second"));
    await second!.trigger("click");
    expect(wrapper.find("pre").exists()).toBe(false);

    runSteps.value = [step({ requestId: "a", name: "First" })];
    await wrapper.vm.$nextTick();
    // Selection clamps back to the only remaining step.
    expect(wrapper.text()).toContain("First");

    runSteps.value = [];
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("No run yet.");
  });

  it("renders a running icon and falls back to Clock for unknown status", () => {
    const { controller } = makeController([
      step({ requestId: "a", status: "running" }),
      step({ requestId: "b", status: "mystery" as never }),
    ]);
    const wrapper = mountView(controller);
    expect(wrapper.html()).toContain("animate-spin");
  });
});
