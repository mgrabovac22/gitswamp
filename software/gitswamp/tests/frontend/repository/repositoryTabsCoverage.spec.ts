import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RepositoryTabs from "@/view/repository/RepositoryTabs.vue";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { RepoInfo } from "@/types";
import type { RepositoryTab } from "@/features/repository/tabs/repositoryTabs.types";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@/constants/app", () => ({ APP_VERSION: "1.2.3" }));

const openUrlMock = vi.mocked(openUrl);

const repo = (name: string): RepoInfo => ({
  path: `/repos/${name}`,
  name,
  current_branch: "main",
  head_sha: "abc",
  is_clean: true,
  remotes: [],
  operation: null,
});

const tabs: RepositoryTab[] = [
  { id: "landing", label: "Home", path: "", repo: null },
  { id: "one", label: "one", path: "/repos/one", repo: repo("one") },
  { id: "two", label: "two", path: "/repos/two", repo: repo("two") },
];

function mountTabs(overrides: Record<string, unknown> = {}) {
  return mount(RepositoryTabs, {
    props: {
      tabs: tabs.map((t) => ({ ...t })),
      activeTabId: "one",
      canReopenClosedTab: true,
      workspaceViewOpen: false,
      ...overrides,
    },
    global: {
      stubs: {
        teleport: true,
        AppHelpDialog: {
          props: ["open", "initialSection"],
          emits: ["close"],
          template: `<div v-if="open" class="help-dialog-stub" :data-section="initialSection"><button class="close-help" @click="$emit('close')">close</button></div>`,
        },
        ToolsDialog: {
          props: ["open", "initialTool"],
          emits: ["close"],
          template: `<div v-if="open" class="tools-dialog-stub" :data-tool="initialTool"><button class="close-tools" @click="$emit('close')">close</button></div>`,
        },
      },
    },
  });
}

function menuAction(wrapper: ReturnType<typeof mountTabs>, label: string) {
  const btn = wrapper
    .findAll("button.menu-action-btn")
    .find((b) => b.get("span").text().replace(/…$/, "") === label);
  if (!btn) throw new Error(`Menu action not found: ${label}`);
  return btn;
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  openUrlMock.mockReset().mockResolvedValue(undefined as never);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

describe("RepositoryTabs coverage", () => {
  it("emits selectTab, closeTab (button and middle click) and newTab", async () => {
    const wrapper = mountTabs();

    const tabButtons = wrapper.findAll("[data-tab-id]");
    expect(tabButtons).toHaveLength(3);

    await tabButtons[2]!.trigger("click");
    expect(wrapper.emitted("selectTab")?.some((e) => e[0] === "two")).toBe(true);

    expect(wrapper.findAll("[data-tab-close]")).toHaveLength(3);
    await wrapper.get("[data-tab-id='one'] [data-tab-close]").trigger("click");
    expect(wrapper.emitted("closeTab")).toEqual([["one"]]);

    // middle click close
    await tabButtons[2]!.trigger("mousedown", { button: 1 });
    expect(wrapper.emitted("closeTab")?.some((e) => e[0] === "two")).toBe(true);

    const newTabBtn = wrapper.findAll("button").find((b) => b.attributes("title") === "New Tab");
    await newTabBtn!.trigger("click");
    expect(wrapper.emitted("newTab")).toHaveLength(1);
  });

  it("does not emit close for landing-only scenario", async () => {
    const wrapper = mountTabs({
      tabs: [{ id: "landing", label: "Home", path: "", repo: null }],
      activeTabId: "landing",
      canReopenClosedTab: false,
    });

    const landing = wrapper.get("[data-tab-id='landing']");
    await landing.trigger("mousedown", { button: 1 });
    expect(wrapper.emitted("closeTab")).toBeUndefined();
  });

  it("opens menu and runs file actions", async () => {
    const wrapper = mountTabs();
    const menuBtn = wrapper.find("button[title='Menu']");
    await menuBtn.trigger("click");
    // menu panel rendered via teleport stub (rendered in place due to stub true)
    expect(wrapper.text()).toContain("File");

    await menuAction(wrapper, "New Tab").trigger("click");
    expect(wrapper.emitted("newTab")).toHaveLength(1);

    await menuBtn.trigger("click");
    await menuAction(wrapper, "Open Repository").trigger("click");
    expect(wrapper.emitted("openRepository")).toHaveLength(1);

    await menuBtn.trigger("click");
    await menuAction(wrapper, "Close Current Tab").trigger("click");
    expect(wrapper.emitted("closeTab")).toEqual([["one"]]);

    await menuBtn.trigger("click");
    await menuAction(wrapper, "Reopen Closed Tab").trigger("click");
    expect(wrapper.emitted("reopenClosedTab")).toHaveLength(1);

    await menuBtn.trigger("click");
    await menuAction(wrapper, "Create a Gist").trigger("click");
    expect(wrapper.emitted("createGist")).toHaveLength(1);

    await menuBtn.trigger("click");
    await menuAction(wrapper, "Import Patch").trigger("click");
    expect(wrapper.emitted("requestPatch")?.[0]).toEqual([{ kind: "import" }]);

    await menuBtn.trigger("click");
    await menuAction(wrapper, "Export Patch").trigger("click");
    expect(wrapper.emitted("requestPatch")?.[1]).toEqual([{ kind: "export" }]);
  });

  it("runs edit actions including copy path and refresh/open in vscode", async () => {
    const wrapper = mountTabs();
    const menuBtn = wrapper.find("button[title='Menu']");
    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Edit")!.trigger("click");

    await menuAction(wrapper, "Copy Repository Path").trigger("click");
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("/repos/one");

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Edit")!.trigger("click");
    await menuAction(wrapper, "Refresh Repository").trigger("click");
    expect(wrapper.emitted("refreshRepository")).toHaveLength(1);

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Edit")!.trigger("click");
    await menuAction(wrapper, "Open in VS Code").trigger("click");
    expect(wrapper.emitted("openInVsCode")).toHaveLength(1);
  });

  it("runs view/options/help actions and opens dialogs", async () => {
    const wrapper = mountTabs();
    const menuBtn = wrapper.find("button[title='Menu']");

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "View")!.trigger("click");
    await menuAction(wrapper, "Toggle Terminal").trigger("click");
    expect(wrapper.emitted("toggleTerminal")).toHaveLength(1);

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "View")!.trigger("click");
    await menuAction(wrapper, "Visualise Commit History").trigger("click");
    expect(wrapper.emitted("setHistoryView")?.[0]).toEqual(["graph"]);

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "View")!.trigger("click");
    await menuAction(wrapper, "Open in Folder Explorer").trigger("click");
    expect(wrapper.emitted("openInExplorer")).toHaveLength(1);

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Options")!.trigger("click");
    await menuAction(wrapper, "Integrations").trigger("click");
    expect(wrapper.emitted("openIntegrations")).toHaveLength(1);

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Options")!.trigger("click");
    await menuAction(wrapper, "Git Integration").trigger("click");
    expect(wrapper.emitted("openGitIntegration")).toHaveLength(1);

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Options")!.trigger("click");
    await menuAction(wrapper, "Options").trigger("click");
    expect(wrapper.emitted("openSettings")).toHaveLength(1);

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Options")!.trigger("click");
    await menuAction(wrapper, "Advanced").trigger("click");
    expect(wrapper.emitted("openAdvanced")).toHaveLength(1);

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Options")!.trigger("click");
    await menuAction(wrapper, "Organisations").trigger("click");
    expect(wrapper.emitted("openOrganisations")).toHaveLength(1);

    // help -> keyboard shortcuts opens help dialog
    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Help")!.trigger("click");
    await menuAction(wrapper, "Keyboard Shortcuts").trigger("click");
    expect(wrapper.find(".help-dialog-stub").exists()).toBe(true);
    expect(wrapper.find(".help-dialog-stub").attributes("data-section")).toBe("shortcuts");
    await wrapper.find(".close-help").trigger("click");
    expect(wrapper.find(".help-dialog-stub").exists()).toBe(false);

    // help -> logs
    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Help")!.trigger("click");
    await menuAction(wrapper, "Logs").trigger("click");
    expect(wrapper.emitted("openLogs")).toHaveLength(1);
  });

  it("opens tools dialog and about panel and external help links", async () => {
    const wrapper = mountTabs();
    const menuBtn = wrapper.find("button[title='Menu']");

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Tools")!.trigger("click");
    await menuAction(wrapper, "Regex Builder").trigger("click");
    expect(wrapper.find(".tools-dialog-stub").exists()).toBe(true);
    expect(wrapper.find(".tools-dialog-stub").attributes("data-tool")).toBe("regex");
    await wrapper.find(".close-tools").trigger("click");
    expect(wrapper.find(".tools-dialog-stub").exists()).toBe(false);

    await menuBtn.trigger("click");
    await wrapper.findAll("button").find((b) => b.text() === "Help")!.trigger("click");
    await menuAction(wrapper, "About GitSwamp").trigger("click");
    expect(wrapper.text()).toContain("About GitSwamp");
    expect(wrapper.text()).toContain("Marin Grabovac");
    expect(wrapper.text()).toContain("1.2.3");

    const guideBtn = wrapper.findAll("button").find((b) => b.text() === "Open Guide");
    await guideBtn!.trigger("click");
    expect(openUrlMock).toHaveBeenCalled();

    const issueBtn = wrapper.findAll("button").find((b) => b.text() === "Issue Tracker");
    await issueBtn!.trigger("click");
    expect(openUrlMock).toHaveBeenCalledTimes(2);

    // close about via escape
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
  });

  it("supports keyboard reorder (Alt+Arrow) and workspace view close label", async () => {
    const wrapper = mountTabs({ workspaceViewOpen: true, activeTabId: "one" });

    const tab = wrapper.get("[data-tab-id='one']");
    tab.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    tab.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true }));
    await flushPromises();
    expect(wrapper.emitted("reorderTabs")).toEqual([[{ id: "one", toIndex: 2 }], [{ id: "one", toIndex: 0 }]]);

    // The last tab cannot move further right.
    wrapper.get("[data-tab-id='two']").element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true }));
    expect(wrapper.emitted("reorderTabs")).toHaveLength(2);

    const menuBtn = wrapper.find("button[title='Menu']");
    await menuBtn.trigger("click");
    expect(wrapper.text()).toContain("Close Branch Workspace");
    await menuAction(wrapper, "Close Branch Workspace").trigger("click");
    expect(wrapper.emitted("closeWorkspaceView")).toHaveLength(1);
  });
});
