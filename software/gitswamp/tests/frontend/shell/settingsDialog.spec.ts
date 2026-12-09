import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsDialog from "@/view/shell/SettingsDialog.vue";

enableAutoUnmount(afterEach);

type SettingsDialogWrapper = ReturnType<typeof mountDialog>;

function mountDialog(token: string | null = null, gitPath?: string) {
  return mount(SettingsDialog, { props: { token, gitPath } });
}

function buttonByText(wrapper: SettingsDialogWrapper, text: string) {
  const match = wrapper.findAll("button").find(item => item.text().trim() === text);
  if (!match) throw new Error(`Cannot find button: ${text}`);
  return match;
}

function toggleByLabel(wrapper: SettingsDialogWrapper, label: string) {
  const row = wrapper.findAll("div.flex.items-center.justify-between").find(item =>
    item.find(".text-xs.font-medium").exists() && item.find(".text-xs.font-medium").text() === label,
  );
  if (!row) throw new Error(`Cannot find setting row: ${label}`);
  const toggle = row.findAll("button").at(-1);
  if (!toggle) throw new Error(`Cannot find toggle for: ${label}`);
  return toggle;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-app-theme");
  document.documentElement.style.removeProperty("--font-size");
});

describe("SettingsDialog authentication", () => {
  it("prefills the token and toggles its visibility", async () => {
    const wrapper = await mountDialog("ghp_existing");
    const input = wrapper.get("input[placeholder='ghp_xxxxxxxxxxxxxxxxxxxx']");
    expect((input.element as HTMLInputElement).value).toBe("ghp_existing");
    expect(input.attributes("type")).toBe("password");

    const eye = wrapper.findAll("button").find(item => item.find("svg").exists() && item.text() === "");
    expect(eye).toBeTruthy();
    // The visibility button is the only empty-labelled button inside the token field.
    const field = wrapper.get("div.relative.flex-1");
    await field.get("button").trigger("click");
    expect((input.element as HTMLInputElement).type).toBe("text");
    await field.get("button").trigger("click");
    expect((input.element as HTMLInputElement).type).toBe("password");
  });

  it("disables save for an empty token and emits a trimmed token", async () => {
    vi.useFakeTimers();
    try {
      const wrapper = await await mountDialog();
      const save = buttonByText(wrapper, "Save Token");
      expect(save.attributes("disabled")).toBeDefined();

      await wrapper.get("input[placeholder='ghp_xxxxxxxxxxxxxxxxxxxx']").setValue("   ghp_new   ");
      const enabledSave = buttonByText(wrapper, "Save Token");
      expect(enabledSave.attributes("disabled")).toBeUndefined();
      await enabledSave.trigger("click");

      expect(wrapper.emitted("save")).toEqual([["ghp_new"]]);
      expect(wrapper.text()).toContain("Saved!");
      vi.advanceTimersByTime(2000);
      await wrapper.vm.$nextTick();
      expect(wrapper.text()).toContain("Save Token");
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the input and deletes the token", async () => {
    const wrapper = await mountDialog("ghp_existing");
    await wrapper.get("input[placeholder='ghp_xxxxxxxxxxxxxxxxxxxx']").setValue("ghp_existing");
    const deleteButton = wrapper.findAll("button").find(item => item.find("svg").exists() && item.text() === "");
    // Delete is the second icon-only button in the action row; use the row itself.
    const row = wrapper.findAll("div.flex.items-center.gap-2").find(item => item.text().includes("Save Token"));
    const buttons = row?.findAll("button") ?? [];
    expect(buttons.length).toBe(2);
    await buttons[1].trigger("click");
    expect(wrapper.emitted("delete")).toHaveLength(1);
    expect((wrapper.get("input[placeholder='ghp_xxxxxxxxxxxxxxxxxxxx']").element as HTMLInputElement).value).toBe("");
    expect(deleteButton).toBeTruthy();
  });

  it("shows the configured or missing token indicator and git path", async () => {
    const configured = await mountDialog("token", "/usr/bin/git");
    expect(configured.text()).toContain("Token configured");
    expect(configured.text()).toContain("/usr/bin/git");

    const missing = await mountDialog(null);
    expect(missing.text()).toContain("No token configured");
    expect(missing.text()).toContain("Detecting...");
  });

  it("emits close from the close button and the backdrop", async () => {
    const wrapper = await await mountDialog();
    await wrapper.get("button[title='Close settings']").trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);

    await wrapper.get(".fixed.inset-0").trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(2);
  });
});

describe("SettingsDialog appearance", () => {
  it("toggles the theme mode and switches the default palette", async () => {
    const wrapper = await await mountDialog();
    const themeRow = wrapper.findAll("div.flex.items-center.justify-between").find(item =>
      item.text().includes("Dark or light mode"),
    );
    const themeToggle = themeRow?.get("button");
    expect(themeToggle).toBeTruthy();

    await themeToggle!.trigger("click");
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(localStorage.getItem("gitswamp-theme-mode")).toBe("light");
    expect(localStorage.getItem("gitswamp-theme-palette")).toBe("default-light");

    await themeToggle!.trigger("click");
    expect(document.documentElement.classList.contains("light")).toBe(false);
    expect(localStorage.getItem("gitswamp-theme-mode")).toBe("dark");
  });

  it("applies a palette preset and switches mode to match it", async () => {
    const wrapper = await await mountDialog();
    const select = wrapper.get("select");
    const options = select.findAll("option");
    const lightOption = options.find(option => option.text().includes("(Light)"));
    expect(lightOption).toBeTruthy();

    await select.setValue(lightOption!.attributes("value"));
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(localStorage.getItem("gitswamp-theme-palette")).toBe(lightOption!.attributes("value"));
  });

  it("changes font size and applies the matching CSS variable", async () => {
    const wrapper = await await mountDialog();
    await buttonByText(wrapper, "small").trigger("click");
    expect(localStorage.getItem("gitswamp-font-size")).toBe("small");
    expect(document.documentElement.style.getPropertyValue("--font-size")).toBe("14px");

    await buttonByText(wrapper, "large").trigger("click");
    expect(localStorage.getItem("gitswamp-font-size")).toBe("large");
    expect(document.documentElement.style.getPropertyValue("--font-size")).toBe("18px");
  });

  it("restores every persisted appearance preference on mount", async () => {
    localStorage.setItem("gitswamp-font-size", "large");
    localStorage.setItem("gitswamp-compact-mode", "true");
    localStorage.setItem("gitswamp-dummy-mode", "true");
    localStorage.setItem("gitswamp-show-avatars", "false");
    localStorage.setItem("gitswamp-restore-session", "false");
    localStorage.setItem("gitswamp-reduced-motion", "true");
    localStorage.setItem("gitswamp-wrap-diff-lines", "true");
    localStorage.setItem("gitswamp-show-diff-line-numbers", "false");
    localStorage.setItem("gitswamp-notify-gitkeep", "false");

    await mountDialog();

    expect(localStorage.getItem("gitswamp-font-size")).toBe("large");
    expect(document.documentElement.style.getPropertyValue("--font-size")).toBe("18px");
    for (const className of ["compact", "dummy-mode", "hide-avatars", "reduced-motion", "diff-wrap-lines", "hide-diff-line-numbers"]) {
      expect(document.documentElement.classList.contains(className)).toBe(true);
    }
  });

  it("defaults notify-gitkeep to true when the key is missing", async () => {
    await mountDialog();
    expect(localStorage.getItem("gitswamp-notify-gitkeep")).toBe("true");
  });

  it.each([
    ["Compact Mode", "compact", "gitswamp-compact-mode"],
    ["Dummy Mode", "dummy-mode", "gitswamp-dummy-mode"],
    ["Reduced Motion", "reduced-motion", "gitswamp-reduced-motion"],
    ["Wrap Long Diff Lines", "diff-wrap-lines", "gitswamp-wrap-diff-lines"],
  ])("toggles %s and persists the class", async (label, className, storageKey) => {
    const wrapper = await await mountDialog();
    await toggleByLabel(wrapper, label).trigger("click");
    expect(document.documentElement.classList.contains(className)).toBe(true);
    expect(localStorage.getItem(storageKey)).toBe("true");

    await toggleByLabel(wrapper, label).trigger("click");
    expect(document.documentElement.classList.contains(className)).toBe(false);
    expect(localStorage.getItem(storageKey)).toBe("false");
  });

  it("toggles the reverse-persisted preferences", async () => {
    const wrapper = await await mountDialog();

    await toggleByLabel(wrapper, "Show Avatars").trigger("click");
    expect(document.documentElement.classList.contains("hide-avatars")).toBe(true);
    expect(localStorage.getItem("gitswamp-show-avatars")).toBe("false");

    await toggleByLabel(wrapper, "Restore Session on Start").trigger("click");
    expect(localStorage.getItem("gitswamp-restore-session")).toBe("false");

    await toggleByLabel(wrapper, "Show Diff Line Numbers").trigger("click");
    expect(document.documentElement.classList.contains("hide-diff-line-numbers")).toBe(true);
    expect(localStorage.getItem("gitswamp-show-diff-line-numbers")).toBe("false");

    await toggleByLabel(wrapper, "Notify for .gitkeep Need").trigger("click");
    expect(localStorage.getItem("gitswamp-notify-gitkeep")).toBe("false");
  });

  it("toggles the smart gitignore wizard and the secret detector", async () => {
    const wrapper = await await mountDialog();
    await toggleByLabel(wrapper, "Smart .gitignore Wizard").trigger("click");
    expect(localStorage.getItem("gitswamp-smart-gitignore-wizard-enabled")).toBe("false");

    const secret = wrapper.get("#secret-detection");
    const before = (secret.element as HTMLInputElement).checked;
    await secret.setValue(!before);
    expect((wrapper.get("#secret-detection").element as HTMLInputElement).checked).toBe(!before);
  });

  it("toggles the commit analyzer", async () => {
    const wrapper = await await mountDialog();
    await toggleByLabel(wrapper, "Commit Analyzer").trigger("click");
    const stored = localStorage.getItem("gitswamp-commit-analyzer-settings");
    expect(stored).toBeTruthy();
    expect(JSON.parse(stored!)).toMatchObject({ enabled: false });
  });
});
