import { enableAutoUnmount, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import BranchCombobox from "@/features/repository/remote/BranchCombobox.vue";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

enableAutoUnmount(afterEach);
beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

function mountPicker(overrides: Partial<{ label: string; modelValue: string; branches: string[]; excluded: string; preferred: string[]; recommendation: { branch: string; reason: string } | null }> = {}) {
  return mount(BranchCombobox, {
    props: {
      label: "Base",
      modelValue: "",
      branches: ["main", "dev", "topic", "feature/x"],
      excluded: "dev",
      preferred: ["topic"],
      ...overrides,
    },
  });
}

async function open(wrapper: VueWrapper) {
  await wrapper.get("button.trigger").trigger("click");
  await nextTick();
}

function optionTexts(wrapper: VueWrapper) {
  return wrapper.findAll(".option").map(option => option.find(".name").text());
}

describe("Branch combobox", () => {
  it("renders a closed trigger with the label, selected branch and accessible state", () => {
    const wrapper = mountPicker({ modelValue: "main" });
    const trigger = wrapper.get("button.trigger");
    expect(trigger.attributes("aria-label")).toBe("Base: main");
    expect(trigger.attributes("aria-expanded")).toBe("false");
    expect(trigger.attributes("aria-controls")).toBeUndefined();
    expect(trigger.text()).toContain("Base:");
    expect(trigger.text()).toContain("main");
    expect(wrapper.find(".dropdown").exists()).toBe(false);
  });

  it("falls back to Select branch when no value is set", () => {
    const wrapper = mountPicker();
    expect(wrapper.get("button.trigger").attributes("aria-label")).toBe("Base: Select branch");
    expect(wrapper.get("button.trigger").text()).toContain("Select branch");
  });

  it("opens the listbox, pins preferred branches first and excludes the compare branch", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    const trigger = wrapper.get("button.trigger");
    expect(trigger.attributes("aria-expanded")).toBe("true");
    expect(trigger.attributes("aria-controls")).toBeDefined();
    expect(wrapper.get('[role="listbox"]').attributes("aria-label")).toBe("Base branches");
    expect(optionTexts(wrapper)).toEqual(["topic", "main", "feature/x"]);
    expect(optionTexts(wrapper)).not.toContain("dev");
    expect(wrapper.get('[role="combobox"]').attributes("aria-label")).toBe("Search base branches");
  });

  it("marks the current value selected and shows the recommendation reason", async () => {
    const wrapper = mountPicker({ modelValue: "topic", recommendation: { branch: "topic", reason: "Current branch" } });
    await open(wrapper);
    const selected = wrapper.findAll(".option").find(option => option.text().includes("topic"))!;
    expect(selected.attributes("aria-selected")).toBe("true");
    expect(selected.text()).toContain("Current branch");
    expect(wrapper.findAll(".option").filter(option => option.attributes("aria-selected") === "true")).toHaveLength(1);
  });

  it("filters rows case-insensitively and resets to an empty-state message", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    await wrapper.get('[role="combobox"]').setValue("FEATURE");
    expect(optionTexts(wrapper)).toEqual(["feature/x"]);
    expect(wrapper.findAll(".option")[0].classes()).toContain("active");
    await wrapper.get('[role="combobox"]').setValue("missing");
    expect(wrapper.findAll(".option")).toHaveLength(0);
    expect(wrapper.get('[role="status"]').text()).toBe("No matching branches");
  });

  it("shows a distinct status when no branches are available", async () => {
    const wrapper = mountPicker({ branches: [] });
    await open(wrapper);
    expect(wrapper.findAll(".option")).toHaveLength(0);
    expect(wrapper.get('[role="status"]').text()).toBe("No branches available");
  });

  it("emits the chosen branch and closes the dropdown", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    const target = wrapper.findAll(".option").find(option => option.text().includes("feature/x"))!;
    await target.trigger("click");
    expect(wrapper.emitted("update:modelValue")).toEqual([["feature/x"]]);
    expect(wrapper.find(".dropdown").exists()).toBe(false);
    expect(wrapper.emitted("update:modelValue")).toHaveLength(1);
  });

  it("navigates options with arrow keys and chooses with Enter", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    const input = wrapper.get('[role="combobox"]');
    await input.trigger("keydown", { key: "ArrowDown" });
    await input.trigger("keydown", { key: "ArrowDown" });
    expect(wrapper.findAll(".option")[2].classes()).toContain("active");
    await input.trigger("keydown", { key: "ArrowUp" });
    expect(wrapper.findAll(".option")[1].classes()).toContain("active");
    await input.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("update:modelValue")).toEqual([["main"]]);
    expect(wrapper.find(".dropdown").exists()).toBe(false);
  });

  it("clamps keyboard navigation at both ends instead of wrapping", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    const input = wrapper.get('[role="combobox"]');
    await input.trigger("keydown", { key: "ArrowUp" });
    expect(wrapper.findAll(".option")[0].classes()).toContain("active");
    await input.trigger("keydown", { key: "ArrowDown" });
    await input.trigger("keydown", { key: "ArrowDown" });
    await input.trigger("keydown", { key: "ArrowDown" });
    const options = wrapper.findAll(".option");
    expect(options[options.length - 1].classes()).toContain("active");
  });

  it("opens from the trigger with the down arrow and closes with Escape", async () => {
    const wrapper = mountPicker();
    const trigger = wrapper.get("button.trigger");
    await trigger.trigger("keydown", { key: "ArrowDown" });
    await nextTick();
    expect(wrapper.find(".dropdown").exists()).toBe(true);
    await trigger.trigger("keydown", { key: "ArrowDown" });
    expect(wrapper.findAll(".option")[1].classes()).toContain("active");
    await wrapper.get(".branch-picker").trigger("keydown", { key: "Escape" });
    await nextTick();
    expect(wrapper.find(".dropdown").exists()).toBe(false);
    expect(wrapper.get("button.trigger").attributes("aria-expanded")).toBe("false");
  });

  it("closes when focus moves outside of the picker", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    expect(wrapper.find(".dropdown").exists()).toBe(true);
    await wrapper.get(".branch-picker").trigger("focusout", { relatedTarget: document.body });
    await nextTick();
    expect(wrapper.find(".dropdown").exists()).toBe(false);
  });

  it("keeps the dropdown open when focus moves inside the picker", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    const input = wrapper.get('[role="combobox"]');
    await wrapper.get(".branch-picker").trigger("focusout", { relatedTarget: input.element });
    await nextTick();
    expect(wrapper.find(".dropdown").exists()).toBe(true);
  });

  it("pages large branch lists with Show more branches", async () => {
    const branches = ["main", ...Array.from({ length: 59 }, (_, index) => `topic${String(index).padStart(2, "0")}`)];
    const wrapper = mountPicker({ branches, preferred: ["main"] });
    await open(wrapper);
    expect(wrapper.findAll(".option")).toHaveLength(50);
    const more = wrapper.get("button.more");
    expect(more.text()).toBe("Show more branches");
    await more.trigger("click");
    await nextTick();
    expect(wrapper.findAll(".option")).toHaveLength(60);
    expect(wrapper.find("button.more").exists()).toBe(false);
  });

  it("resets the visible limit when the search query changes", async () => {
    const branches = ["main", ...Array.from({ length: 59 }, (_, index) => `topic${String(index).padStart(2, "0")}`)];
    const wrapper = mountPicker({ branches, preferred: ["main"] });
    await open(wrapper);
    await wrapper.get("button.more").trigger("click");
    await nextTick();
    expect(wrapper.findAll(".option")).toHaveLength(60);
    await wrapper.get('[role="combobox"]').setValue("topic");
    expect(wrapper.findAll(".option")).toHaveLength(50);
    expect(wrapper.find("button.more").exists()).toBe(true);
  });

  it("updates the active row when the pointer moves over an option", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    const options = wrapper.findAll(".option");
    await options[2].trigger("pointermove");
    expect(wrapper.findAll(".option")[2].classes()).toContain("active");
    await options[0].trigger("pointermove");
    expect(wrapper.findAll(".option")[0].classes()).toContain("active");
  });

  it("toggles closed when the trigger is pressed again", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    await wrapper.get("button.trigger").trigger("click");
    await nextTick();
    expect(wrapper.find(".dropdown").exists()).toBe(false);
  });

  it("reopens with a clean query after a previous search", async () => {
    const wrapper = mountPicker();
    await open(wrapper);
    await wrapper.get('[role="combobox"]').setValue("main");
    expect(wrapper.findAll(".option")).toHaveLength(1);
    await wrapper.get("button.trigger").trigger("click");
    await nextTick();
    await wrapper.get("button.trigger").trigger("click");
    await nextTick();
    expect((wrapper.get('[role="combobox"]').element as HTMLInputElement).value).toBe("");
    expect(wrapper.findAll(".option")).toHaveLength(3);
  });
});
