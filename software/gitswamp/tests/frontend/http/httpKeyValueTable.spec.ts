import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import HttpKeyValueTable from "@/features/repository/http-client/components/HttpKeyValueTable.vue";
import { emptyKeyValue } from "@/features/repository/http-client/httpClient.utils";
import type { HttpKeyValue } from "@/features/repository/http-client/httpClient.types";

function row(key: string, value: string, extra: Partial<HttpKeyValue> = {}): HttpKeyValue {
  return { ...emptyKeyValue(), key, value, ...extra };
}

function mountTable(props: Record<string, unknown> = {}) {
  return mount(HttpKeyValueTable, {
    props: { modelValue: [], ...props },
  });
}

function lastUpdate(wrapper: ReturnType<typeof mountTable>): HttpKeyValue[] {
  const events = wrapper.emitted("update:modelValue") as unknown[][] | undefined;
  return events![events!.length - 1]![0] as HttpKeyValue[];
}

afterEach(() => {
  vi.useRealTimers();
});

describe("HttpKeyValueTable", () => {
  it("renders existing rows with placeholders and description column", async () => {
    const wrapper = mountTable({
      modelValue: [row("Content-Type", "application/json", { description: "type" }), row("X-Off", "no", { enabled: false })],
      showDescription: true,
      keyPlaceholder: "Header",
      valuePlaceholder: "Body",
      descriptionPlaceholder: "Why",
    });
    expect(wrapper.findAll("input[placeholder='Header']")).toHaveLength(3);
    expect(wrapper.find("input[placeholder='Why']").exists()).toBe(true);
    const headerValues = wrapper
      .findAll("input[placeholder='Header']")
      .map((input) => (input.element as HTMLInputElement).value);
    expect(headerValues).toEqual(["Content-Type", "X-Off", ""]);
    // Disabled row gets the dimming class.
    expect(wrapper.findAll(".opacity-45")).toHaveLength(1);
  });

  it("toggles a row's enabled flag", async () => {
    const wrapper = mountTable({ modelValue: [row("A", "1")] });
    await wrapper.find("[role='checkbox']").trigger("click");
    expect(lastUpdate(wrapper)[0]).toMatchObject({ key: "A", value: "1", enabled: false });
  });

  it("updates key, value and description in place", async () => {
    const wrapper = mountTable({
      modelValue: [row("A", "1")],
      showDescription: true,
    });
    const inputs = wrapper.findAll("input[type='text']");
    await inputs[0]!.setValue("B");
    expect(lastUpdate(wrapper)[0]!.key).toBe("B");
    await inputs[1]!.setValue("2");
    expect(lastUpdate(wrapper)[0]!.value).toBe("2");
    await inputs[2]!.setValue("note");
    expect(lastUpdate(wrapper)[0]!.description).toBe("note");
  });

  it("removes a row", async () => {
    const wrapper = mountTable({ modelValue: [row("A", "1"), row("B", "2")] });
    await wrapper.find("button[title='Delete row']").trigger("click");
    expect(lastUpdate(wrapper).map((item) => item.key)).toEqual(["B"]);
  });

  it("commits the draft row on Enter and clears it", async () => {
    const wrapper = mountTable({ modelValue: [] });
    const draftInputs = wrapper.findAll("input[type='text']");
    await draftInputs[0]!.setValue("X-Test");
    await draftInputs[1]!.setValue("yes");
    await draftInputs[0]!.trigger("keydown", { key: "Enter" });
    const emitted = lastUpdate(wrapper);
    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({ key: "X-Test", value: "yes", enabled: true });
    // Value is cleared from the draft.
    expect((wrapper.findAll("input[type='text']")[0]!.element as HTMLInputElement).value).toBe("");
  });

  it("ignores an empty draft commit", async () => {
    const wrapper = mountTable({ modelValue: [] });
    await wrapper.findAll("input[type='text']")[0]!.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  });

  it("commits on blur after the timeout when focus left the draft", async () => {
    vi.useFakeTimers();
    const wrapper = mountTable({ modelValue: [] });
    const draftInputs = wrapper.findAll("input[type='text']");
    await draftInputs[0]!.setValue("Blurred");
    await draftInputs[0]!.trigger("blur");
    await vi.runAllTimersAsync();
    expect(lastUpdate(wrapper)[0]).toMatchObject({ key: "Blurred" });
  });

  it("does not treat a non-Enter key as a commit", async () => {
    const wrapper = mountTable({ modelValue: [] });
    const draftInputs = wrapper.findAll("input[type='text']");
    await draftInputs[0]!.setValue("Kept");
    await draftInputs[0]!.trigger("keydown", { key: "a" });
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  });

  it("converts to bulk mode, prefills text and applies Key: Value lines", async () => {
    const wrapper = mountTable({ modelValue: [row("A", "1"), row("B", "2")], allowBulk: true });
    const bulkButton = wrapper.findAll("button").find((button) => button.text().includes("Bulk edit"));
    await bulkButton!.trigger("click");
    expect(wrapper.text()).toContain("Bulk edit (Key: Value per line)");
    const textarea = wrapper.find("textarea");
    expect((textarea.element as HTMLTextAreaElement).value).toBe("A: 1\nB: 2");

    await textarea.setValue("C: 3\n\nPlainKey\nD:with:colon\n: emptyKey");
    const applyButton = wrapper.findAll("button").find((button) => button.text().includes("Apply table"));
    await applyButton!.trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeTruthy();
    expect(lastUpdate(wrapper)).toHaveLength(4);
    expect(lastUpdate(wrapper)[0]).toMatchObject({ key: "C", value: "3" });
    expect(lastUpdate(wrapper)[1]).toMatchObject({ key: "PlainKey", value: "" });
    expect(lastUpdate(wrapper)[2]).toMatchObject({ key: "D", value: "with:colon" });
    expect(lastUpdate(wrapper)[3]).toMatchObject({ key: "", value: "emptyKey" });
    expect(wrapper.find("textarea").exists()).toBe(false);
  });

  it("flags duplicate header names case-insensitively and ignores blank keys", () => {
    const wrapper = mountTable({
      modelValue: [row("Accept", "a"), row("accept", "b"), row("", "x"), row("Other", "c")],
    });
    expect(wrapper.text()).toContain("Duplicate header names detected");
  });

  it("does not flag unique keys", () => {
    const wrapper = mountTable({ modelValue: [row("a", "1"), row("b", "2")] });
    expect(wrapper.text()).not.toContain("Duplicate header names detected");
  });

  it("shows the empty message only when there are no rows and no draft", async () => {
    const wrapper = mountTable({ modelValue: [], emptyMessage: "Nothing here yet" });
    expect(wrapper.text()).toContain("Nothing here yet");
    await wrapper.findAll("input[type='text']")[0]!.setValue("typing");
    expect(wrapper.text()).not.toContain("Nothing here yet");
  });

  it("renders suggestion datalists", () => {
    const wrapper = mountTable({
      modelValue: [],
      keySuggestions: ["Authorization", "Content-Type"],
      valueSuggestions: ["application/json"],
    });
    const options = wrapper.findAll("datalist option");
    expect(options.map((option) => option.attributes("value"))).toEqual([
      "Authorization",
      "Content-Type",
      "application/json",
    ]);
  });
});
