import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import AppInput from "@/shared/ui/AppInput.vue";
import SecretFindingBadge from "@/shared/ui/SecretFindingBadge.vue";
import { isEditableTarget } from "@/shared/dom/keyboardTargets";
import { handleRepositoryTabShortcut, type RepositoryTabShortcutHandlers } from "@/features/repository/tabs/repositoryTabShortcuts";
import { usePreviewEscape } from "@/features/repository/usePreviewEscape";

const confirmMocks = vi.hoisted(() => ({
  call: vi.fn(),
  enabled: vi.fn(() => true),
  confirm: vi.fn(),
}));

vi.mock("@/domain/git/composables/gitCall", () => ({ callTauri: confirmMocks.call }));
vi.mock("@/shared/config/secretDetectorPreferences", () => ({ secretDetectorEnabled: () => confirmMocks.enabled() }));
vi.mock("@/shared/notifications/secretConfirmation", () => ({ requestSecretConfirmation: (...args: unknown[]) => confirmMocks.confirm(...args) }));

import { checkCommitSecrets } from "@/domain/git/composables/secretCommitGuard";

enableAutoUnmount(afterEach);

beforeEach(() => {
  confirmMocks.call.mockReset();
  confirmMocks.confirm.mockReset();
  confirmMocks.enabled.mockReset();
  confirmMocks.enabled.mockReturnValue(true);
});

describe("AppInput", () => {
  it("renders attributes and emits input changes", async () => {
    const wrapper = mount(AppInput, {
      props: { modelValue: "hello", type: "email", placeholder: "you@example.com", class: "custom-class" },
    });
    const input = wrapper.get("input");
    expect(input.attributes("type")).toBe("email");
    expect(input.attributes("placeholder")).toBe("you@example.com");
    expect(input.classes()).toContain("custom-class");
    expect((input.element as HTMLInputElement).value).toBe("hello");
    await input.setValue("next");
    expect(wrapper.emitted("update:modelValue")?.[0]).toEqual(["next"]);
  });

  it("defaults to a text input", () => {
    const wrapper = mount(AppInput);
    expect(wrapper.get("input").attributes("type")).toBe("text");
  });
});

describe("isEditableTarget", () => {
  it("recognises editable elements", () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(document.createElement("div"))).toBe(false);
    for (const tag of ["input", "textarea", "select", "option"]) {
      expect(isEditableTarget(document.createElement(tag))).toBe(true);
    }
    const editable = document.createElement("div");
    Object.defineProperty(editable, "isContentEditable", { value: true });
    expect(isEditableTarget(editable)).toBe(true);
  });
});

describe("handleRepositoryTabShortcut", () => {
  function handlers(): RepositoryTabShortcutHandlers & { events: string[] } {
    const events: string[] = [];
    return {
      events,
      newTab: () => events.push("new"),
      closeActiveTab: () => events.push("close"),
      reopenClosedTab: () => events.push("reopen"),
      selectAdjacentTab: direction => events.push(`select:${direction}`),
      canCloseActiveTab: () => true,
      canReopenClosedTab: () => true,
    };
  }

  function key(key: string, options: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean } = {}) {
    const preventDefault = vi.fn();
    const event = {
      key,
      ctrlKey: options.ctrl ?? true,
      metaKey: options.meta ?? false,
      shiftKey: options.shift ?? false,
      altKey: options.alt ?? false,
      preventDefault,
    } as unknown as KeyboardEvent;
    return { event, preventDefault };
  }

  it("ignores unmodified and alt combinations", () => {
    const target = handlers();
    const plain = key("t", { ctrl: false });
    expect(handleRepositoryTabShortcut(plain.event, target)).toBe(false);
    const alt = key("t", { alt: true });
    expect(handleRepositoryTabShortcut(alt.event, target)).toBe(false);
    expect(target.events).toEqual([]);
  });

  it("handles tab cycling with and without shift", () => {
    const target = handlers();
    expect(handleRepositoryTabShortcut(key("Tab").event, target)).toBe(true);
    expect(handleRepositoryTabShortcut(key("Tab", { shift: true }).event, target)).toBe(true);
    expect(handleRepositoryTabShortcut(key("TAB", { meta: true, ctrl: false }).event, target)).toBe(true);
    expect(target.events).toEqual(["select:1", "select:-1", "select:1"]);
  });

  it("creates, closes and reopens tabs", () => {
    const target = handlers();
    expect(handleRepositoryTabShortcut(key("t").event, target)).toBe(true);
    expect(handleRepositoryTabShortcut(key("W").event, target)).toBe(true);
    expect(handleRepositoryTabShortcut(key("T", { shift: true }).event, target)).toBe(true);
    expect(target.events).toEqual(["new", "close", "reopen"]);
  });

  it("respects close/reopen guards and returns false for other keys", () => {
    const target = handlers();
    target.canCloseActiveTab = () => false;
    target.canReopenClosedTab = () => false;
    expect(handleRepositoryTabShortcut(key("w").event, target)).toBe(true);
    expect(handleRepositoryTabShortcut(key("t", { shift: true }).event, target)).toBe(true);
    expect(handleRepositoryTabShortcut(key("x").event, target)).toBe(false);
    expect(target.events).toEqual([]);
  });
});

describe("usePreviewEscape", () => {
  it("closes on Escape while mounted and stops after unmount", () => {
    const close = vi.fn();
    const Host = defineComponent({
      setup() {
        usePreviewEscape(close);
        return () => h("div");
      },
    });
    const wrapper = mount(Host);
    globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(close).not.toHaveBeenCalled();
    globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(close).toHaveBeenCalledOnce();
    wrapper.unmount();
    globalThis.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("SecretFindingBadge", () => {
  const rect = (overrides: Partial<DOMRect> = {}): DOMRect => ({
    x: 10, y: 10, left: 10, top: 10, right: 90, bottom: 40, width: 80, height: 30,
    toJSON: () => ({}), ...overrides,
  } as DOMRect);

  function mountBadge(findings: string[]) {
    return mount(SecretFindingBadge, { props: { findings }, global: { stubs: { teleport: true } } });
  }

  it("shows a tooltip on hover with up to three findings and a remainder", async () => {
    const wrapper = mountBadge(["AWS key", "GitHub token", "Private key", "Password"]);
    const anchor = wrapper.get('[role="img"]');
    (anchor.element as HTMLElement).getBoundingClientRect = () => rect();
    await anchor.trigger("pointerenter");
    expect(anchor.attributes("aria-describedby")).toBeTruthy();
    const tooltip = wrapper.get('[role="tooltip"]');
    expect(tooltip.text()).toContain("AWS key");
    expect(tooltip.text()).toContain("Private key");
    expect(tooltip.text()).toContain("+1 more");
    await anchor.trigger("pointerleave");
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
  });

  it("shows on focus and hides on blur and Escape", async () => {
    const wrapper = mountBadge(["key"]);
    const anchor = wrapper.get('[role="img"]');
    (anchor.element as HTMLElement).getBoundingClientRect = () => rect();
    await anchor.trigger("focus");
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
    await anchor.trigger("keydown", { key: "Escape" });
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
    await anchor.trigger("focus");
    await anchor.trigger("blur");
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
  });

  it("places the tooltip above when there is space and clamps horizontally", async () => {
    const wrapper = mountBadge(["key"]);
    const anchor = wrapper.get('[role="img"]');
    (anchor.element as HTMLElement).getBoundingClientRect = () => rect({ top: 400, bottom: 430, left: 900, right: 980 });
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 500 });
    await anchor.trigger("pointerenter");
    const style = wrapper.get('[role="tooltip"]').attributes("style") ?? "";
    expect(style).toContain("translateY(-100%)");
  });
});

describe("checkCommitSecrets", () => {
  const scan = (overrides: Record<string, unknown> = {}) => ({
    findings: [], skipped: [], large_files: [], snapshot: "snap", ...overrides,
  });

  it("returns the approval when nothing needs confirmation", async () => {
    confirmMocks.call.mockResolvedValueOnce(scan());
    const result = await checkCommitSecrets("/repo", () => true, vi.fn());
    expect(confirmMocks.call).toHaveBeenCalledWith("scan_secrets", { path: "/repo", staged: true, includeSecrets: true });
    expect(result).toEqual({ secretCheck: true, secretApproval: "snap" });
    expect(confirmMocks.confirm).not.toHaveBeenCalled();
  });

  it("returns null when the repository changed during the scan", async () => {
    confirmMocks.call.mockResolvedValueOnce(scan({ findings: [{ path: "a", tracked: false }] }));
    await expect(checkCommitSecrets("/repo", () => false, vi.fn())).resolves.toBeNull();
    expect(confirmMocks.confirm).not.toHaveBeenCalled();
  });

  it("returns null when the user cancels", async () => {
    confirmMocks.call.mockResolvedValueOnce(scan({ findings: [{ path: "a", tracked: false }] }));
    confirmMocks.confirm.mockResolvedValueOnce("cancel");
    await expect(checkCommitSecrets("/repo", () => true, vi.fn())).resolves.toBeNull();
  });

  it("returns null if the repository changes while confirming", async () => {
    let current = true;
    confirmMocks.call.mockResolvedValueOnce(scan({ findings: [{ path: "a", tracked: false }] }));
    confirmMocks.confirm.mockImplementationOnce(async () => {
      current = false;
      return "commit";
    });
    await expect(checkCommitSecrets("/repo", () => current, vi.fn())).resolves.toBeNull();
  });

  it("ignores untracked secret files when asked", async () => {
    let current = true;
    const refresh = vi.fn(async () => {});
    confirmMocks.call
      .mockResolvedValueOnce(scan({ findings: [{ path: "a", tracked: false }, { path: "a", tracked: false }, { path: "b", tracked: true }] }))
      .mockResolvedValueOnce(undefined);
    confirmMocks.confirm.mockResolvedValueOnce("ignore");
    await expect(checkCommitSecrets("/repo", () => current, refresh)).resolves.toBeNull();
    expect(confirmMocks.call).toHaveBeenLastCalledWith("ignore_secret_files", { path: "/repo", paths: ["a"], snapshot: "snap" });
    expect(refresh).toHaveBeenCalledOnce();
    current = false;
    confirmMocks.call.mockReset();
    confirmMocks.call
      .mockResolvedValueOnce(scan({ findings: [{ path: "a", tracked: false }] }))
      .mockResolvedValueOnce(undefined);
    confirmMocks.confirm.mockResolvedValueOnce("ignore");
    await expect(checkCommitSecrets("/repo", () => false, refresh)).resolves.toBeNull();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("returns null when large files are present but accepted", async () => {
    confirmMocks.call.mockResolvedValueOnce(scan({ large_files: [{ path: "big.bin" }] }));
    confirmMocks.confirm.mockResolvedValueOnce("commit");
    await expect(checkCommitSecrets("/repo", () => true, vi.fn())).resolves.toBeNull();
  });

  it("uses the disabled detector flag in the scan and result", async () => {
    confirmMocks.enabled.mockReturnValue(false);
    confirmMocks.call.mockResolvedValueOnce(scan({ skipped: [{ path: "x" }] }));
    confirmMocks.confirm.mockResolvedValueOnce("commit");
    await expect(checkCommitSecrets("/repo", () => true, vi.fn())).resolves.toEqual({ secretCheck: false, secretApproval: "snap" });
    expect(confirmMocks.call).toHaveBeenCalledWith("scan_secrets", { path: "/repo", staged: true, includeSecrets: false });
  });

  it("wraps unexpected scan confirmations", async () => {
    confirmMocks.call.mockResolvedValueOnce(scan({ skipped: [{ path: "x" }] }));
    confirmMocks.confirm.mockResolvedValueOnce("commit");
    await expect(checkCommitSecrets("/repo", () => true, vi.fn())).resolves.toEqual({ secretCheck: true, secretApproval: "snap" });
    await flushPromises();
  });
});
