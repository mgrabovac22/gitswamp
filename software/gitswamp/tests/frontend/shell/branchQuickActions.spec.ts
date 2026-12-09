import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import BranchQuickActions from "@/view/shell/BranchQuickActions.vue";

enableAutoUnmount(afterEach);

function mountActions(props: Record<string, unknown> = {}) {
  return mount(BranchQuickActions, {
    attachTo: document.body,
    props: { loading: false, ghostActive: false, ...props },
  });
}

function popover(wrapper: ReturnType<typeof mountActions>) {
  return wrapper.find(".branch-actions-popover");
}

describe("BranchQuickActions", () => {
  it("opens the menu and emits the main branch action", async () => {
    const wrapper = mountActions();
    expect(popover(wrapper).exists()).toBe(false);

    await wrapper.find('button[title="Branch actions"]').trigger("click");
    expect(popover(wrapper).exists()).toBe(true);
    expect(popover(wrapper).text()).toContain("Create a branch");
    expect(popover(wrapper).text()).toContain("Branching workflow");

    const buttons = popover(wrapper).findAll("button");
    await buttons[0]!.trigger("click");
    expect(wrapper.emitted("branch")).toHaveLength(1);
    expect(popover(wrapper).exists()).toBe(false);
  });

  it("emits workflow and uses the custom label", async () => {
    const wrapper = mountActions({ workflowLabel: "Git flow" });
    await wrapper.find('button[title="Branch actions"]').trigger("click");
    expect(popover(wrapper).text()).toContain("Git flow");
    await popover(wrapper).findAll("button")[1]!.trigger("click");
    expect(wrapper.emitted("workflow")).toHaveLength(1);
  });

  it("offers ghost creation when no ghost branch is active", async () => {
    const wrapper = mountActions();
    await wrapper.find('button[title="Branch actions"]').trigger("click");
    const labels = popover(wrapper).findAll("button").map(button => button.text());
    expect(labels).toContain("Create a ghost branch");

    await popover(wrapper).findAll("button")[2]!.trigger("click");
    expect(wrapper.emitted("ghost")).toHaveLength(1);
  });

  it("offers materialize and discard when a ghost branch is active", async () => {
    const wrapper = mountActions({ ghostActive: true });
    expect(wrapper.text()).toContain("Ghost");
    await wrapper.find('button[title="Branch actions"]').trigger("click");
    const labels = popover(wrapper).findAll("button").map(button => button.text());
    expect(labels).toContain("Materialize ghost branch");
    expect(labels).toContain("Discard ghost branch");

    const buttons = popover(wrapper).findAll("button");
    await buttons[2]!.trigger("click");
    expect(wrapper.emitted("materialize")).toHaveLength(1);

    await wrapper.find('button[title="Branch actions"]').trigger("click");
    await popover(wrapper).findAll("button")[3]!.trigger("click");
    expect(wrapper.emitted("discard")).toHaveLength(1);
  });

  it("disables both triggers while loading", () => {
    const wrapper = mountActions({ loading: true });
    const buttons = wrapper.findAll("button");
    expect(buttons[0]!.attributes("disabled")).toBeDefined();
    expect(buttons[1]!.attributes("disabled")).toBeDefined();
  });

  it("closes the menu on outside clicks and escape", async () => {
    const wrapper = mountActions();
    await wrapper.find('button[title="Branch actions"]').trigger("click");
    expect(popover(wrapper).exists()).toBe(true);

    document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(popover(wrapper).exists()).toBe(false);

    await wrapper.find('button[title="Branch actions"]').trigger("click");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wrapper.vm.$nextTick();
    expect(popover(wrapper).exists()).toBe(false);
  });

  it("ignores pointer events that are not attached to a node", async () => {
    const wrapper = mountActions();
    await wrapper.find('button[title="Branch actions"]').trigger("click");
    document.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(popover(wrapper).exists()).toBe(false);
  });
});
