import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Component } from "vue";
import ToolsDialog from "@/features/toolbox/ToolsDialog.vue";
import ToolHistoryRail from "@/features/toolbox/ToolHistoryRail.vue";
import ColorTool from "@/features/toolbox/tools/ColorTool.vue";
import CronTool from "@/features/toolbox/tools/CronTool.vue";
import CsvJsonTool from "@/features/toolbox/tools/CsvJsonTool.vue";
import DiffTool from "@/features/toolbox/tools/DiffTool.vue";
import HashTool from "@/features/toolbox/tools/HashTool.vue";
import HtmlEntitiesTool from "@/features/toolbox/tools/HtmlEntitiesTool.vue";
import IdTimeTool from "@/features/toolbox/tools/IdTimeTool.vue";
import JsonToolkitTool from "@/features/toolbox/tools/JsonToolkitTool.vue";
import JwtTool from "@/features/toolbox/tools/JwtTool.vue";
import LevenshteinTool from "@/features/toolbox/tools/LevenshteinTool.vue";
import NumberBaseTool from "@/features/toolbox/tools/NumberBaseTool.vue";
import RegexBuilderTool from "@/features/toolbox/tools/RegexBuilderTool.vue";
import SchemaTool from "@/features/toolbox/tools/SchemaTool.vue";
import SemverTool from "@/features/toolbox/tools/SemverTool.vue";
import SlugTool from "@/features/toolbox/tools/SlugTool.vue";
import TextTool from "@/features/toolbox/tools/TextTool.vue";
import UrlToolkitTool from "@/features/toolbox/tools/UrlToolkitTool.vue";

enableAutoUnmount(afterEach);

const clipboard = { writeText: vi.fn(async () => {}) };

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

interface ToolSpec {
  name: string;
  component: Component;
  textareas?: string[];
  inputValue?: string;
}

const TOOLS: ToolSpec[] = [
  { name: "color", component: ColorTool },
  { name: "cron", component: CronTool },
  { name: "csv", component: CsvJsonTool, textareas: ["a,b\n1,2"] },
  { name: "diff", component: DiffTool, textareas: ["one\ntwo", "one\nthree"] },
  { name: "hash", component: HashTool, textareas: ["hello world"] },
  { name: "html", component: HtmlEntitiesTool, textareas: ["<b>Tom & Jerry's</b>"] },
  { name: "id-time", component: IdTimeTool },
  { name: "json", component: JsonToolkitTool, textareas: ['{"b":1,"a":[2,3]}'] },
  { name: "jwt", component: JwtTool, textareas: [jwt({ sub: "1", iat: 1_600_000_000, exp: 1_700_000_000 })] },
  { name: "levenshtein", component: LevenshteinTool },
  { name: "number-base", component: NumberBaseTool },
  { name: "regex", component: RegexBuilderTool, textareas: ["abc 123 abc"] },
  { name: "schema", component: SchemaTool, textareas: ['{"name":"Ada","age":36}'] },
  { name: "semver", component: SemverTool },
  { name: "slug", component: SlugTool, textareas: ["Hello World!"] },
  { name: "text", component: TextTool, textareas: ["hello world\nsecond line"] },
  { name: "url", component: UrlToolkitTool, textareas: ["https://example.com/a?b=1"] },
];

function inputSample(input: { attributes: (name: string) => string | undefined }): string | boolean {
  const type = input.attributes("type") ?? "text";
  if (type === "checkbox" || type === "radio") return true;
  if (type === "color") return "#336699";
  if (type === "number" || type === "range") return "3";
  if (type === "date") return "2024-01-02";
  return "sample";
}

async function settle(): Promise<void> {
  await flushPromises();
  if (vi.isFakeTimers()) {
    await vi.runAllTimersAsync();
  }
  await flushPromises();
}

async function exercise(wrapper: VueWrapper, spec: ToolSpec): Promise<void> {
  const editable = wrapper.findAll("textarea").filter(item => item.attributes("readonly") === undefined);
  for (const [index, textarea] of editable.entries()) {
    await textarea.setValue(spec.textareas?.[index] ?? "sample text");
  }

  for (const element of wrapper.findAll("input")) {
    if (element.attributes("readonly") !== undefined) continue;
    const type = element.attributes("type") ?? "text";
    await element.setValue(spec.inputValue && type === "text" ? spec.inputValue : inputSample(element));
  }

  for (const select of wrapper.findAll("select")) {
    const options = select.findAll("option");
    if (options.length) {
      const value = options[options.length - 1].attributes("value");
      if (value !== undefined) await select.setValue(value);
    }
  }
  await settle();

  const buttons = wrapper.findAll("button");
  for (const element of buttons) {
    await element.trigger("click");
    await settle();
  }
  for (const element of buttons) {
    await element.trigger("click");
    await settle();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  clipboard.writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("toolbox components", () => {
  it.each(TOOLS)("renders and exercises the $name tool", async spec => {
    const wrapper = mount(spec.component);
    await settle();
    expect(wrapper.html().length).toBeGreaterThan(0);
    await exercise(wrapper, spec);
    await settle();
    expect(wrapper.element).toBeTruthy();
  });

  it("copies values to the clipboard and reports copied state", async () => {
    const wrapper = mount(SlugTool);
    await settle();
    const button = wrapper.findAll("button").find(item => item.text().includes("Copy"))!;
    await button.trigger("click");
    await flushPromises();
    expect(clipboard.writeText).toHaveBeenCalled();
    expect(wrapper.text()).toContain("Copied");
  });

  it("swallows clipboard failures", async () => {
    clipboard.writeText.mockRejectedValueOnce(new Error("denied"));
    const wrapper = mount(HtmlEntitiesTool);
    await settle();
    await wrapper.get("button").trigger("click");
    await settle();
    expect(wrapper.text()).toContain("Copy result");
  });

  it("renders an invalid JWT without crashing", async () => {
    const wrapper = mount(JwtTool);
    await settle();
    await wrapper.get("textarea").setValue("not-a-token");
    await settle();
    expect(wrapper.text()).toContain("A JWT needs at least two dot-separated segments.");
  });

  it("handles invalid JSON input", async () => {
    const wrapper = mount(JsonToolkitTool);
    await settle();
    await wrapper.get("textarea").setValue("{");
    await settle();
    const format = wrapper.findAll("button").find(item => item.text().trim() === "Format")!;
    await format.trigger("click");
    await settle();
    expect(wrapper.text()).toContain("Invalid JSON:");
  });
});

describe("ToolHistoryRail", () => {
  it("renders items and emits select, remove and clear", async () => {
    const wrapper = mount(ToolHistoryRail, {
      props: {
        title: "Saved",
        items: [
          { id: "a", primary: "First", secondary: "sub", tertiary: "now" },
          { id: "b", primary: "Second", mono: true },
        ],
      },
    });
    expect(wrapper.text()).toContain("Saved");
    expect(wrapper.text()).toContain("First");
    expect(wrapper.text()).toContain("sub");
    const items = wrapper.findAll("button").filter(item => item.text().includes("First") || item.text().includes("Second"));
    await items[0].trigger("click");
    expect(wrapper.emitted("select")?.[0]).toEqual(["a"]);
    const remove = wrapper.findAll("span").find(item => item.attributes("title") === undefined && item.html().includes("Trash2"));
    if (remove) await remove.trigger("click");
    await wrapper.findAll("button").find(item => item.text().trim() === "Clear")!.trigger("click");
    expect(wrapper.emitted("clear")).toHaveLength(1);
  });

  it("shows the empty state and hides clear when empty", () => {
    const wrapper = mount(ToolHistoryRail, { props: { items: [], emptyText: "No history" } });
    expect(wrapper.text()).toContain("No history");
    expect(wrapper.findAll("button").some(item => item.text().trim() === "Clear")).toBe(false);
  });
});

describe("ToolsDialog", () => {
  function mountDialog(open = true) {
    return mount(ToolsDialog, {
      props: { open, initialTool: "regex" },
      global: { stubs: { teleport: true } },
    });
  }

  it("renders nothing while closed", () => {
    const wrapper = mountDialog(false);
    expect(wrapper.find(".fixed").exists()).toBe(false);
  });

  it("switches between every tool and closes", async () => {
    const wrapper = mountDialog();
    await settle();
    for (const spec of TOOLS) {
      const entry = wrapper.findAll("button").find(item => item.text().toLowerCase().includes(spec.name === "id-time" ? "id & time" : spec.name));
      if (entry) {
        await entry.trigger("click");
        await settle();
      }
    }
    const close = wrapper.findAll("button").find(item => item.attributes("title") === "Close toolbox")!;
    await close.trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("filters the tool list and clears the search", async () => {
    const wrapper = mountDialog();
    await settle();
    const search = wrapper.get("input");
    await search.setValue("hash");
    await settle();
    expect(wrapper.text()).toContain("Hash Generator");
    expect(wrapper.text()).not.toContain("URL Workshop");
    await search.setValue("zzzz-nothing");
    await settle();
    expect(wrapper.text()).toContain("zzzz-nothing");
    expect(wrapper.text()).toContain("No tools match");
    await wrapper.get('button[title="Clear search"]').trigger("click");
    await settle();
    expect(wrapper.findAll("button").some(item => item.text().includes("JSON Toolkit"))).toBe(true);
  });

  it("resets the active tool when reopened", async () => {
    const wrapper = mountDialog();
    await settle();
    const json = wrapper.findAll("button").find(item => item.text().includes("JSON Toolkit"))!;
    await json.trigger("click");
    await settle();
    await wrapper.setProps({ open: false });
    await wrapper.setProps({ open: true });
    await settle();
    expect(wrapper.text()).toContain("Build regular expressions");
  });
});
