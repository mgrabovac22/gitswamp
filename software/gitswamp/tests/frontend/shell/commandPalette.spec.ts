import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import CommandPalette from "@/view/shell/CommandPalette.vue";

type PaletteTone = "default" | "success" | "warning" | "danger";

enableAutoUnmount(afterEach);

function actions() {
  return [
    { id: "stage", label: "Stage all", description: "Stage every change", keywords: ["add", "index"], run: vi.fn() },
    { id: "checkout", label: "Checkout main", shortcut: "Ctrl+B", run: vi.fn() },
    { id: "danger", label: "Delete branch", tone: "danger" as PaletteTone, run: vi.fn() },
    { id: "success", label: "Push branch", tone: "success" as PaletteTone, run: vi.fn() },
    { id: "warning", label: "Reset hard", tone: "warning" as PaletteTone, run: vi.fn() },
    { id: "disabled", label: "Disabled action", disabled: true, run: vi.fn() },
  ];
}

function mountPalette(visible = true) {
  const list = actions();
  const wrapper = mount(CommandPalette, {
    attachTo: document.body,
    props: { visible, actions: list },
    global: { stubs: { teleport: true } },
  });
  return { wrapper, list };
}

function paletteRoot(wrapper: ReturnType<typeof mountPalette>["wrapper"]) {
  return wrapper.find(".fixed.inset-0");
}

function actionButtons(wrapper: ReturnType<typeof mountPalette>["wrapper"]) {
  return wrapper.find(".overflow-y-auto").findAll("button");
}

describe("CommandPalette", () => {
  it("renders nothing while hidden", () => {
    const { wrapper } = mountPalette(false);
    expect(paletteRoot(wrapper).exists()).toBe(false);
  });

  it("renders actions and hides disabled ones", () => {
    const { wrapper } = mountPalette();
    expect(wrapper.text()).toContain("Command Palette");
    expect(wrapper.text()).toContain("Stage all");
    expect(wrapper.text()).not.toContain("Disabled action");
  });

  it("focuses the search input when opened", async () => {
    const { wrapper } = mountPalette(false);
    await wrapper.setProps({ visible: true });
    await wrapper.vm.$nextTick();
    expect(document.activeElement).toBe(wrapper.find("input").element);
  });

  it("filters by label, keywords and shortcut", async () => {
    const { wrapper } = mountPalette();
    const input = wrapper.find("input");
    await input.setValue("index");
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("Stage all");
    expect(wrapper.text()).not.toContain("Checkout main");

    await input.setValue("ctrl");
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("Checkout main");

    await input.setValue("nothing-here");
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("No matching actions.");
  });

  it("runs clicked actions and closes", async () => {
    const { wrapper, list } = mountPalette();
    const buttons = actionButtons(wrapper);
    await buttons[0]!.trigger("click");
    await Promise.resolve();
    expect(list[0]!.run).toHaveBeenCalledTimes(1);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("supports keyboard navigation, enter and escape", async () => {
    const { wrapper, list } = mountPalette();
    const input = wrapper.find("input");
    await input.trigger("keydown", { key: "ArrowDown" });
    await input.trigger("keydown", { key: "Enter" });
    await Promise.resolve();
    expect(list[1]!.run).toHaveBeenCalledTimes(1);

    await input.trigger("keydown", { key: "Escape" });
    expect(wrapper.emitted("close")).toHaveLength(2);
  });

  it("clamps navigation at the ends", async () => {
    const { wrapper, list } = mountPalette();
    const input = wrapper.find("input");
    await input.trigger("keydown", { key: "ArrowUp" });
    await input.trigger("keydown", { key: "Enter" });
    await Promise.resolve();
    expect(list[0]!.run).toHaveBeenCalledTimes(1);

    for (let index = 0; index < 20; index += 1) {
      await input.trigger("keydown", { key: "ArrowDown" });
    }
    await input.setValue("");
    await wrapper.vm.$nextTick();
    const buttons = actionButtons(wrapper);
    expect(buttons.length).toBe(list.filter(action => !action.disabled).length);
  });

  it("closes from the close button and backdrop", async () => {
    const { wrapper } = mountPalette();
    await wrapper.find('button[title="Close command palette"]').trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);

    await paletteRoot(wrapper).trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(2);
  });

  it("selects actions on mouseenter", async () => {
    const { wrapper, list } = mountPalette();
    const buttons = actionButtons(wrapper);
    await buttons[2]!.trigger("mouseenter");
    await wrapper.find("input").trigger("keydown", { key: "Enter" });
    await Promise.resolve();
    expect(list[2]!.run).toHaveBeenCalledTimes(1);
  });

  it("applies tone classes", () => {
    const { wrapper } = mountPalette();
    expect(wrapper.html()).toContain("text-[#10b981]");
    expect(wrapper.html()).toContain("text-[#f59e0b]");
    expect(wrapper.html()).toContain("text-[#ef4444]");
    expect(wrapper.html()).toContain("text-[var(--primary)]");
  });
});
