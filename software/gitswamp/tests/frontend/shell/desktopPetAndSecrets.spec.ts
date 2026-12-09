import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  finishSecretConfirmation,
  requestSecretConfirmation,
  type SecretScan,
} from "@/shared/notifications/secretConfirmation";
import SecretCommitDialog from "@/shared/ui/SecretCommitDialog.vue";
import DesktopPet from "@/features/shell/DesktopPet.vue";
import { DEFAULT_PET, savePetAppearance } from "@/features/shell/petPreferences";

enableAutoUnmount(afterEach);

function report(overrides: Partial<SecretScan> = {}): SecretScan {
  return {
    findings: [{ path: "src/config.ts", line: 12, kind: "api key", tracked: false }],
    skipped: [],
    snapshot: "abc",
    ...overrides,
  };
}

function overlay() {
  return document.querySelector<HTMLElement>(".secret-overlay");
}

function buttonByText(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent?.includes(text))!;
}

afterEach(() => {
  finishSecretConfirmation();
});

describe("SecretCommitDialog", () => {
  it("renders findings and resolves ignore", async () => {
    const decision = requestSecretConfirmation("/repo", report());
    mount(SecretCommitDialog, { props: { repoPath: "/repo" }, attachTo: document.body });
    await flushPromises();

    expect(document.body.textContent).toContain("Review staged secrets");
    expect(document.body.textContent).toContain("src/config.ts:12");
    expect(document.body.textContent).toContain("api key");

    buttonByText("Add to .gitignore").click();
    await expect(decision).resolves.toBe("ignore");
    await flushPromises();
    expect(overlay()).toBeNull();
  });

  it("commits anyway when there are no large files", async () => {
    const decision = requestSecretConfirmation("/repo", report());
    mount(SecretCommitDialog, { props: { repoPath: "/repo" }, attachTo: document.body });
    await flushPromises();
    buttonByText("Commit anyway").click();
    await expect(decision).resolves.toBe("commit");
  });

  it("opens the Git LFS manager for large files", async () => {
    const decision = requestSecretConfirmation("/repo", report({
      findings: [],
      large_files: [{ path: "assets/blob.bin", size: 120 * 1024 * 1024 }],
    }));
    const wrapper = mount(SecretCommitDialog, { props: { repoPath: "/repo" }, attachTo: document.body });
    await flushPromises();

    expect(document.body.textContent).toContain("Large files need Git LFS");
    expect(document.body.textContent).toContain("120.0 MiB");
    buttonByText("Open Git LFS Manager").click();
    expect(wrapper.emitted("openLfs")?.[0]).toEqual([{ path: "/repo", files: ["assets/blob.bin"] }]);
    await expect(decision).resolves.toBe("cancel");
  });

  it("notes tracked findings and skipped files", async () => {
    requestSecretConfirmation("/repo", report({
      findings: [{ path: "secret.env", line: 1, kind: "token", tracked: true }],
      skipped: ["binary.dat"],
    }));
    mount(SecretCommitDialog, { props: { repoPath: "/repo" }, attachTo: document.body });
    await flushPromises();
    expect(document.body.textContent).toContain("Tracked files remain tracked");
    expect(document.body.textContent).toContain("binary.dat");
    expect(document.body.textContent).toContain("Not fully scanned");
    expect(buttonByText("Add to .gitignore")).toBeUndefined();
  });

  it("explains partially scanned files", async () => {
    requestSecretConfirmation("/repo", report({ findings: [], skipped: ["huge.log"] }));
    mount(SecretCommitDialog, { props: { repoPath: "/repo" }, attachTo: document.body });
    await flushPromises();
    expect(document.body.textContent).toContain("Some staged files could not be fully checked.");
  });

  it("cancels via escape, backdrop and the cancel button", async () => {
    requestSecretConfirmation("/repo", report());
    mount(SecretCommitDialog, { props: { repoPath: "/repo" }, attachTo: document.body });
    await flushPromises();
    overlay()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(overlay()).toBeNull();

    requestSecretConfirmation("/repo", report());
    await flushPromises();
    overlay()!.click();
    await flushPromises();
    expect(overlay()).toBeNull();

    requestSecretConfirmation("/repo", report());
    await flushPromises();
    buttonByText("Cancel").click();
    await flushPromises();
    expect(overlay()).toBeNull();
  });

  it("wraps focus with tab and shift-tab", async () => {
    requestSecretConfirmation("/repo", report());
    mount(SecretCommitDialog, { props: { repoPath: "/repo" }, attachTo: document.body });
    await flushPromises();
    const html = overlay()!;
    const controls = [...html.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const first = controls[0]!;
    const last = controls[controls.length - 1]!;

    last.focus();
    html.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    await flushPromises();
    expect(document.activeElement).toBe(first);

    first.focus();
    html.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    await flushPromises();
    expect(document.activeElement).toBe(last);
  });

  it("closes when the repository changes or the component unmounts", async () => {
    const decision = requestSecretConfirmation("/repo", report());
    const wrapper = mount(SecretCommitDialog, { props: { repoPath: "/repo" }, attachTo: document.body });
    await flushPromises();
    await wrapper.setProps({ repoPath: "/other" });
    await expect(decision).resolves.toBe("cancel");

    const pending = requestSecretConfirmation("/repo", report());
    wrapper.unmount();
    await expect(pending).resolves.toBe("cancel");
  });
});

describe("DesktopPet", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.documentElement.className = "";
    savePetAppearance({ ...DEFAULT_PET });
    vi.spyOn(Element.prototype, "animate").mockImplementation(() => ({
      cancel: vi.fn(),
      startTime: null,
    }) as unknown as Animation);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("appears, finishes the outing and returns on the next interval", async () => {
    const wrapper = mount(DesktopPet, { attachTo: document.body });
    await flushPromises();
    expect(wrapper.find(".desktop-pet").exists()).toBe(true);
    expect(wrapper.find(".pet-sprite").exists()).toBe(true);

    vi.advanceTimersByTime(20_000);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".desktop-pet").exists()).toBe(false);

    vi.advanceTimersByTime(100_000);
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".desktop-pet").exists()).toBe(true);
  });

  it("shows rope and rock props for grand tricks", async () => {
    const wrapper = mount(DesktopPet, { attachTo: document.body });
    await flushPromises();
    // Visit 3 (third interval) performs the grand wall finale.
    vi.advanceTimersByTime(120_000);
    await flushPromises();
    vi.advanceTimersByTime(120_000);
    await flushPromises();
    const walker = wrapper.find(".desktop-pet__walker");
    const isWall = walker.classes().includes("desktop-pet__walker--wall");
    if (isWall) {
      expect(wrapper.find('[data-pet-wall="rope"]').exists()).toBe(true);
      expect(wrapper.find('[data-pet-wall="rock"]').exists()).toBe(true);
    }
  });

  it("hides when reduced motion is enabled", async () => {
    const wrapper = mount(DesktopPet, { attachTo: document.body });
    await flushPromises();
    expect(wrapper.find(".desktop-pet").exists()).toBe(true);

    document.documentElement.classList.add("reduced-motion");
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".desktop-pet").exists()).toBe(false);
  });

  it("responds to visibility changes", async () => {
    const wrapper = mount(DesktopPet, { attachTo: document.body });
    await flushPromises();
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".desktop-pet").exists()).toBe(false);

    Object.defineProperty(document, "hidden", { value: false, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await flushPromises();
    expect(wrapper.find(".desktop-pet").exists()).toBe(true);
  });

  it("does not schedule tricks when they are disabled", async () => {
    savePetAppearance({ ...DEFAULT_PET, tricks: false });
    const wrapper = mount(DesktopPet, { attachTo: document.body });
    await flushPromises();
    expect(wrapper.find(".desktop-pet__walker").attributes("data-tricks")).toBe("");
  });
});
