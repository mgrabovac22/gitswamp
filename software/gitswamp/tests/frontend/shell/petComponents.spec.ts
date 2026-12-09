import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PetSprite from "@/features/shell/PetSprite.vue";
import PetEditorDialog from "@/features/shell/PetEditorDialog.vue";
import { DEFAULT_PET, petAppearance, savePetAppearance } from "@/features/shell/petPreferences";

enableAutoUnmount(afterEach);

beforeEach(() => {
  document.documentElement.className = "";
  localStorage.clear();
  savePetAppearance({ ...DEFAULT_PET });
  vi.spyOn(HTMLDialogElement.prototype, "showModal").mockImplementation(function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("PetSprite", () => {
  it("renders the base sprite with the selected tint", () => {
    const wrapper = mount(PetSprite, {
      props: { appearance: { ...DEFAULT_PET, color: "river" } },
    });
    expect(wrapper.find("svg.pet-sprite").exists()).toBe(true);
    expect(wrapper.attributes("style")).toContain("#389b9b");
    expect(wrapper.find(".pet-sprite--walking").exists()).toBe(false);
  });

  it("renders every hat and accessory variant", () => {
    for (const hat of ["top", "crown", "beanie", "party", "explorer"] as const) {
      const wrapper = mount(PetSprite, { props: { appearance: { ...DEFAULT_PET, hat } } });
      expect(wrapper.html()).toContain("<path");
      wrapper.unmount();
    }
    for (const accessory of ["bandana", "bow"] as const) {
      const wrapper = mount(PetSprite, { props: { appearance: { ...DEFAULT_PET, accessory } } });
      expect(wrapper.html()).toContain("<path");
      wrapper.unmount();
    }
  });

  it("animates only when walking outside of reduced motion", async () => {
    const walking = mount(PetSprite, {
      props: { appearance: DEFAULT_PET, walking: true, outing: true, schedule: [] },
    });
    expect(walking.find(".pet-sprite--walking").exists()).toBe(true);
    walking.unmount();

    document.documentElement.classList.add("reduced-motion");
    const reduced = mount(PetSprite, {
      props: { appearance: DEFAULT_PET, walking: true },
    });
    await Promise.resolve();
    expect(reduced.find(".pet-sprite--walking").exists()).toBe(false);
  });

  it("tracks reduced motion class changes when not on an outing", async () => {
    const wrapper = mount(PetSprite, {
      props: { appearance: DEFAULT_PET, walking: true },
    });
    await Promise.resolve();
    expect(wrapper.find(".pet-sprite--walking").exists()).toBe(true);

    document.documentElement.classList.add("reduced-motion");
    await Promise.resolve();
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".pet-sprite--walking").exists()).toBe(false);
  });
});

describe("PetEditorDialog", () => {
  beforeEach(() => {
    document.documentElement.classList.add("reduced-motion");
  });

  it("opens the dialog and renders the current appearance", () => {
    const wrapper = mount(PetEditorDialog, { attachTo: document.body });
    expect(document.querySelector("dialog.pet-editor")?.hasAttribute("open")).toBe(true);
    expect(wrapper.find("h2").text()).toBe("Edit pet");
    expect((wrapper.find('input[name="pet-name"]').element as HTMLInputElement).value).toBe(DEFAULT_PET.name);
  });

  it("saves edited appearance and closes", async () => {
    const wrapper = mount(PetEditorDialog, { attachTo: document.body });
    await wrapper.find('input[name="pet-name"]').setValue("Croc");
    await wrapper.findAll("select")[1]!.setValue("crown");
    await wrapper.findAll("select")[2]!.setValue("bow");
    await wrapper.findAll('input[type="radio"]')[2]!.setValue(true);
    await wrapper.find('input[type="checkbox"]').setValue(false);
    await wrapper.find("form").trigger("submit");

    expect(wrapper.emitted("close")).toHaveLength(1);
    expect(petAppearance.value).toMatchObject({ name: "Croc", hat: "crown", accessory: "bow", color: "copper", tricks: false });
  });

  it("cancels and responds to the native cancel event", async () => {
    const wrapper = mount(PetEditorDialog, { attachTo: document.body });
    await wrapper.findAll("button").find(button => button.text().includes("Cancel"))!.trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);

    await wrapper.find("dialog").trigger("cancel");
    expect(wrapper.emitted("close")).toHaveLength(2);
  });

  it("previews a trick and clears it afterwards", async () => {
    vi.useFakeTimers();
    const wrapper = mount(PetEditorDialog, { attachTo: document.body });
    const select = wrapper.findAll("select")[0]!;
    expect((select.element as HTMLSelectElement).disabled).toBe(false);

    await wrapper.findAll("button").find(button => button.text().includes("Preview motion"))!.trigger("click");
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".pet-editor__sprite--trick").exists()).toBe(true);

    vi.advanceTimersByTime(2500);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".pet-editor__sprite--trick").exists()).toBe(false);
  });

  it("disables trick selection when tricks are off", async () => {
    savePetAppearance({ ...DEFAULT_PET, tricks: false });
    const wrapper = mount(PetEditorDialog, { attachTo: document.body });
    const trickSelect = wrapper.findAll("select")[0]!;
    expect((trickSelect.element as HTMLSelectElement).disabled).toBe(true);
  });
});
