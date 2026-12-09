import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import ToastContainer from "@/shared/ui/ToastContainer.vue";
import { useToast } from "@/shared/notifications/useToast";

enableAutoUnmount(afterEach);

const toast = useToast();

afterEach(() => {
  for (const item of [...toast.toasts.value]) toast.remove(item.id);
});

async function mountToast() {
  const wrapper = mount(ToastContainer, { attachTo: document.body });
  await wrapper.vm.$nextTick();
  return wrapper;
}

describe("ToastContainer", () => {
  it("renders messages, details and progress", async () => {
    toast.infoDetail("Saved", "A longer detail", 0);
    toast.progress("Uploading", 42, "Halfway");
    const wrapper = await mountToast();

    const text = document.body.textContent ?? "";
    expect(text).toContain("Saved");
    expect(text).toContain("A longer detail");
    expect(text).toContain("Uploading");
    expect(text).toContain("42%");
    expect(text).toContain("Halfway");
    wrapper.unmount();
  });

  it("renders the loading animation instead of an icon", async () => {
    toast.loading("Working");
    const wrapper = await mountToast();
    expect(document.body.querySelector(".toast-loader-logo")).not.toBeNull();
    expect(document.body.querySelector(".toast-loader-wave")?.textContent?.replace(/\s/g, "")).toBe("Loading");
    wrapper.unmount();
  });

  it("runs action handlers and removes the toast", async () => {
    let clicked = 0;
    toast.action("info", "Choose", [
      { label: "Accept", style: "success", onClick: () => { clicked += 1; } },
      { label: "Reject", style: "danger", onClick: () => { clicked += 10; } },
      { label: "Neutral", onClick: () => { clicked += 100; } },
      { label: "Primary", style: "primary", onClick: () => { clicked += 1000; } },
      { label: "Warn", style: "warning", onClick: () => { clicked += 10000; } },
    ], 0);
    const wrapper = await mountToast();

    const buttons = [...document.body.querySelectorAll("button")];
    const accept = buttons.find(button => button.textContent?.includes("Accept"))!;
    accept.click();
    await wrapper.vm.$nextTick();

    expect(clicked).toBe(1);
    expect(toast.toasts.value).toHaveLength(0);
    wrapper.unmount();
  });

  it("removes a toast with its close button", async () => {
    toast.success("Dismiss me", 0);
    const wrapper = await mountToast();
    const close = document.body.querySelector<HTMLButtonElement>("button.p-0\\.5");
    expect(close).not.toBeNull();
    close!.click();
    await wrapper.vm.$nextTick();
    expect(toast.toasts.value).toHaveLength(0);
    wrapper.unmount();
  });
});
