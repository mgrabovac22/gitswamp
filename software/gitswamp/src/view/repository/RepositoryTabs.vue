<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref } from "vue";
import { Folder, GitBranch, Plus, X, Home, Menu, Info } from "lucide-vue-next";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isEditableTarget } from "@/shared/dom/keyboardTargets";
import { EXTRA_VIEW_SHORTCUTS, type AppHelpSection } from "@/features/shell/keyboardShortcuts";
import type { RepoInfo } from "@/types";
import type { RepositoryTab } from "@/features/repository/tabs/repositoryTabs.types";
import type { ToolId } from "@/features/toolbox/toolboxStorage";
import { APP_VERSION } from "@/constants/app";

const AppHelpDialog = defineAsyncComponent(() => import("@/view/shell/AppHelpDialog.vue"));
const ToolsDialog = defineAsyncComponent(() => import("@/features/toolbox/ToolsDialog.vue"));

type MenuSection = "file" | "edit" | "view" | "tools" | "options" | "help";
type HistoryViewMode = "graph" | "galaxy" | "city" | "productivity" | "time-machine" | "conflict-heatmap" | "burnout" | "fast-scripts" | "http-client" | "branch-workspace" | "lfs";

interface MenuAction {
  id: string;
  label: string;
  description?: string;
  shortcut?: string;
  disabled?: boolean;
  run: () => void;
}

const props = defineProps<{
  tabs: RepositoryTab[];
  activeTabId: string;
  canReopenClosedTab?: boolean;
  workspaceViewOpen?: boolean;
}>();

const emit = defineEmits<{
  selectTab: [id: string];
  reorderTabs: [payload: { id: string; toIndex: number }];
  closeTab: [id: string];
  closeWorkspaceView: [];
  newTab: [];
  reopenClosedTab: [];
  openRepository: [];
  toggleTerminal: [];
  openSettings: [];
  openIntegrations: [];
  openGitIntegration: [];
  openAdvanced: [];
  openOrganisations: [];
  refreshRepository: [];
  openInVsCode: [];
  openInExplorer: [];
  createGist: [];
  requestPatch: [request: { kind: "import" | "export" }];
  setHistoryView: [mode: HistoryViewMode];
  openLogs: [];
}>();

const tabsScroll = ref<HTMLElement | null>(null);
const menuRoot = ref<HTMLElement | null>(null);
const menuButton = ref<HTMLElement | null>(null);
const menuPanel = ref<HTMLElement | null>(null);
const menuOpen = ref(false);
const showHelpPanel = ref(false);
const helpPanelSection = ref<AppHelpSection>("shortcuts");
const showToolsPanel = ref(false);
const toolsPanelTool = ref<ToolId>("regex");
const showAboutPanel = ref(false);
const activeSection = ref<MenuSection>("file");
const menuPanelStyle = ref<Record<string, string>>({});
const sectionLabels: { id: MenuSection; label: string }[] = [
  { id: "file", label: "File" },
  { id: "edit", label: "Edit" },
  { id: "view", label: "View" },
  { id: "tools", label: "Tools" },
  { id: "options", label: "Options" },
  { id: "help", label: "Help" },
];

const activeTab = computed(() => props.tabs.find((tab) => tab.id === props.activeTabId) ?? null);
const hasActiveRepo = computed(() => !!activeTab.value?.repo);
const activeRepoPath = computed(() => activeTab.value?.repo?.path ?? "");
const canCloseActiveTab = computed(() => props.tabs.length > 1 || !!activeTab.value?.repo);

function canCloseTab(tab: { id: string; repo: RepoInfo | null; label: string }): boolean {
  return props.tabs.length > 1 || !!tab.repo;
}

function closeTabWithMiddleClick(tab: { id: string; repo: RepoInfo | null; label: string }) {
  if (!canCloseTab(tab)) {
    return;
  }
  emit("closeTab", tab.id);
}

interface TabDragState {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  clientX: number;
  clientY: number;
  active: boolean;
  toIndex: number;
  indicatorLeft: number;
}

const TAB_DRAG_THRESHOLD = 4;
const TAB_EDGE_ZONE = 40;
const TAB_EDGE_STEP = 12;

const tabDrag = ref<TabDragState | null>(null);
const suppressClickId = ref<string | null>(null);
let edgeScrollFrame = 0;
let previousUserSelect = "";
let previousCursor = "";

function tabElements(): HTMLElement[] {
  return Array.from(tabsScroll.value?.querySelectorAll<HTMLElement>("[data-tab-id]") ?? []);
}

function updateDropTarget(clientX: number) {
  const state = tabDrag.value;
  const container = tabsScroll.value;
  if (!state || !container) return;

  const containerRect = container.getBoundingClientRect();
  const rects = tabElements()
    .filter(element => element.dataset.tabId !== state.id)
    .map(element => element.getBoundingClientRect());

  let index = rects.findIndex(rect => clientX < rect.left + rect.width / 2);
  if (index < 0) index = rects.length;

  const target = rects[index];
  const indicatorX = target ? target.left : (rects[rects.length - 1]?.right ?? containerRect.left);
  state.toIndex = index;
  state.indicatorLeft = Math.max(0, indicatorX - containerRect.left + container.scrollLeft - 1);
}

function scheduleEdgeScroll() {
  if (edgeScrollFrame) return;
  const step = () => {
    edgeScrollFrame = 0;
    const state = tabDrag.value;
    const container = tabsScroll.value;
    if (!state?.active || !container) return;

    const rect = container.getBoundingClientRect();
    let delta = 0;
    if (state.clientX < rect.left + TAB_EDGE_ZONE) delta = -TAB_EDGE_STEP;
    else if (state.clientX > rect.right - TAB_EDGE_ZONE) delta = TAB_EDGE_STEP;

    if (delta && container.scrollWidth > container.clientWidth) {
      const before = container.scrollLeft;
      container.scrollLeft = Math.max(0, Math.min(container.scrollWidth - container.clientWidth, before + delta));
      if (container.scrollLeft !== before) updateDropTarget(state.clientX);
    }
    edgeScrollFrame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(step) : 0;
  };
  edgeScrollFrame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(step) : 0;
}

function onTabPointerDown(event: PointerEvent, tab: RepositoryTab) {
  if (event.button !== 0 || tabDrag.value || props.tabs.length < 2) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest("[data-tab-close]")) return;

  suppressClickId.value = null;
  tabDrag.value = {
    id: tab.id,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    clientX: event.clientX,
    clientY: event.clientY,
    active: false,
    toIndex: -1,
    indicatorLeft: 0,
  };
  window.addEventListener("pointermove", onTabPointerMove);
  window.addEventListener("pointerup", onTabPointerUp);
  window.addEventListener("pointercancel", onTabPointerCancel);
}

function onTabPointerMove(event: PointerEvent) {
  const state = tabDrag.value;
  if (!state || event.pointerId !== state.pointerId) return;

  state.clientX = event.clientX;
  state.clientY = event.clientY;

  if (!state.active) {
    if (Math.hypot(event.clientX - state.startX, event.clientY - state.startY) < TAB_DRAG_THRESHOLD) return;
    state.active = true;
    previousUserSelect = document.body.style.userSelect;
    previousCursor = document.body.style.cursor;
    document.body.style.userSelect = "none";
    document.body.style.cursor = "grabbing";
    if (props.activeTabId !== state.id) emit("selectTab", state.id);
    scheduleEdgeScroll();
  }

  event.preventDefault();
  updateDropTarget(event.clientX);
}

function finishTabDrag() {
  window.removeEventListener("pointermove", onTabPointerMove);
  window.removeEventListener("pointerup", onTabPointerUp);
  window.removeEventListener("pointercancel", onTabPointerCancel);
  if (edgeScrollFrame && typeof cancelAnimationFrame === "function") cancelAnimationFrame(edgeScrollFrame);
  edgeScrollFrame = 0;
  document.body.style.userSelect = previousUserSelect;
  document.body.style.cursor = previousCursor;
  tabDrag.value = null;
}

function onTabPointerUp(event: PointerEvent) {
  const state = tabDrag.value;
  if (!state || event.pointerId !== state.pointerId) return;

  const { id, active, toIndex } = state;
  finishTabDrag();
  if (active && toIndex >= 0) {
    suppressClickId.value = id;
    emit("reorderTabs", { id, toIndex });
  }
}

function onTabPointerCancel(event: PointerEvent) {
  const state = tabDrag.value;
  if (!state || event.pointerId !== state.pointerId) return;
  suppressClickId.value = state.id;
  finishTabDrag();
}

function onTabClick(tab: RepositoryTab) {
  if (suppressClickId.value === tab.id) {
    suppressClickId.value = null;
    return;
  }
  emit("selectTab", tab.id);
}

function tabDragStyle(id: string) {
  const state = tabDrag.value;
  if (!state?.active || state.id !== id) return undefined;
  return { transform: `translateX(${state.clientX - state.startX}px)` };
}

function moveTabWithKeyboard(tab: RepositoryTab, direction: -1 | 1) {
  const from = props.tabs.findIndex(item => item.id === tab.id);
  const toIndex = from + direction;
  if (from < 0 || toIndex < 0 || toIndex >= props.tabs.length) return;
  emit("reorderTabs", { id: tab.id, toIndex });
}

function toggleMenu() {
  menuOpen.value = !menuOpen.value;
  if (menuOpen.value) {
    activeSection.value = "file";
    updateMenuPosition();
  }
}

function closeMenu() {
  menuOpen.value = false;
}

function updateMenuPosition() {
  if (!menuButton.value) return;
  const rect = menuButton.value.getBoundingClientRect();
  menuPanelStyle.value = {
    left: `${Math.max(8, rect.left)}px`,
    top: `${Math.max(8, rect.bottom + 6)}px`,
  };
}

function openHelpPanel(section: AppHelpSection = "shortcuts") {
  helpPanelSection.value = section;
  showHelpPanel.value = true;
  closeMenu();
}

function openToolsPanel(tool: ToolId = "regex") {
  toolsPanelTool.value = tool;
  showToolsPanel.value = true;
  closeMenu();
}

function openAboutPanel() {
  showAboutPanel.value = true;
  closeMenu();
}

function openProjectGuide() {
  openUrl("https://github.com/mgrabovac22/gitswamp/blob/main/documentation/DOCUMENTATION_31_USER_GUIDE.md").catch(() => {});
}

function openIssueTracker() {
  openUrl("https://github.com/mgrabovac22/gitswamp/issues").catch(() => {});
}

function copyActiveRepoPath() {
  if (!activeRepoPath.value) return;
  navigator.clipboard.writeText(activeRepoPath.value).catch(() => {});
}

const menuActions = computed<Record<MenuSection, MenuAction[]>>(() => ({
  file: [
    {
      id: "new-tab",
      label: "New Tab",
      description: "Open another workspace tab in GitSwamp.",
      shortcut: "Ctrl+T",
      run: () => emit("newTab"),
    },
    {
      id: "open-repo",
      label: "Open Repository",
      description: "Select a local repository folder and load it.",
      shortcut: "Ctrl+O",
      run: () => emit("openRepository"),
    },
    {
      id: "close-tab",
      label: props.workspaceViewOpen ? "Close Branch Workspace" : "Close Current Tab",
      description: props.workspaceViewOpen ? "Return to the repository graph." : "Close the active tab and keep other repositories open.",
      shortcut: "Ctrl+W",
      disabled: !canCloseActiveTab.value,
      run: () => props.workspaceViewOpen ? emit("closeWorkspaceView") : emit("closeTab", props.activeTabId),
    },
    {
      id: "reopen-closed-tab",
      label: "Reopen Closed Tab",
      description: "Restore the most recently closed workspace tab.",
      shortcut: "Ctrl+Shift+T",
      disabled: !props.canReopenClosedTab,
      run: () => emit("reopenClosedTab"),
    },
    {
      id: "create-gist",
      label: "Create a Gist",
      description: "Create and upload a shareable gist from current context.",
      shortcut: "Ctrl+Shift+G",
      disabled: !hasActiveRepo.value,
      run: () => emit("createGist"),
    },
    { id: "import-patch", label: "Import Patch…", disabled: !hasActiveRepo.value || props.workspaceViewOpen, run: () => emit("requestPatch", { kind: "import" }) },
    { id: "export-patch", label: "Export Patch…", disabled: !hasActiveRepo.value || props.workspaceViewOpen, run: () => emit("requestPatch", { kind: "export" }) },
  ],
  edit: [
    {
      id: "copy-path",
      label: "Copy Repository Path",
      description: "Copy the full active repository path to clipboard.",
      shortcut: "Ctrl+Shift+C",
      disabled: !hasActiveRepo.value || props.workspaceViewOpen,
      run: copyActiveRepoPath,
    },
    {
      id: "refresh-repo",
      label: "Refresh Repository",
      description: "Reload status, branches and commits from git.",
      shortcut: "Ctrl+Shift+R",
      disabled: !hasActiveRepo.value || props.workspaceViewOpen,
      run: () => emit("refreshRepository"),
    },
    {
      id: "open-vscode",
      label: "Open in VS Code",
      description: "Open the current repository in Visual Studio Code.",
      shortcut: "Ctrl+Shift+O",
      disabled: !hasActiveRepo.value || props.workspaceViewOpen,
      run: () => emit("openInVsCode"),
    },
  ],
  view: [
    {
      id: "toggle-terminal",
      label: "Toggle Terminal",
      description: "Show or hide the integrated terminal panel.",
      shortcut: "Ctrl+`",
      disabled: props.workspaceViewOpen,
      run: () => emit("toggleTerminal"),
    },
    {
      id: "view-graph",
      label: "Visualise Commit History",
      description: "Open the commit graph timeline view.",
      shortcut: "Alt+1",
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "graph"),
    },
    {
      id: "view-productivity",
      label: "Productivity Arena",
      description: "Show commit activity and productivity analytics.",
      shortcut: "Alt+2",
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "productivity"),
    },
    {
      id: "view-conflict-heatmap",
      label: "Usual Conflict Suspects",
      description: "Highlight merge hotspots and risky conflict areas.",
      shortcut: "Alt+3",
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "conflict-heatmap"),
    },
    {
      id: "view-time-machine",
      label: "Time Machine",
      description: "Navigate history frames and inspect repository state.",
      shortcut: "Alt+4",
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "time-machine"),
    },
    {
      id: "view-fast-scripts",
      label: "Fast Scripts",
      description: "Save and run terminal, Python and custom commands with a single click.",
      shortcut: "Alt+5",
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "fast-scripts"),
    },
    {
      id: "view-http-client",
      label: "API Pulse",
      description: "Compose and send HTTP requests with collections, environments and a cookie jar.",
      shortcut: "Alt+6",
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "http-client"),
    },
    {
      id: "view-galaxy",
      label: "Galaxy View",
      description: "Explore commits and branches as an interactive canvas galaxy.",
      shortcut: "Alt+7",
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "galaxy"),
    },
    {
      id: "view-city",
      label: "Repository City",
      description: "Navigate folders, file hotspots and branch activity as a city.",
      shortcut: "Alt+8",
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "city"),
    },
    {
      id: "view-burnout",
      label: "Burnout Analytics",
      description: "Show contributor focus, after-hours rhythm and hot-file ownership pressure.",
      shortcut: "Alt+9",
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "burnout"),
    },
    {
      id: "open-explorer",
      label: "Open in Folder Explorer",
      description: "Open the current repository path in system explorer.",
      shortcut: "Alt+O",
      disabled: !hasActiveRepo.value,
      run: () => emit("openInExplorer"),
    },
    {
      id: "view-branch-workspace",
      label: "Branch Workspace",
      description: "Work on branches side by side",
      shortcut: EXTRA_VIEW_SHORTCUTS["branch-workspace"].keys,
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "branch-workspace"),
    },
    {
      id: "view-lfs",
      label: "Git LFS Manager",
      description: "Manage large files and Git LFS tracking rules.",
      shortcut: EXTRA_VIEW_SHORTCUTS.lfs.keys,
      disabled: !hasActiveRepo.value,
      run: () => emit("setHistoryView", "lfs"),
    },
  ],
  tools: [
    {
      id: "tool-regex",
      label: "Regex Builder",
      description: "Build regular expressions from simple steps, rank them and test live.",
      run: () => openToolsPanel("regex"),
    },
    {
      id: "tool-json",
      label: "JSON Toolkit",
      description: "Format, minify, sort, validate and query JSON documents.",
      run: () => openToolsPanel("json"),
    },
    {
      id: "tool-schema",
      label: "JSON to TypeScript",
      description: "Turn a JSON sample into ready-to-use TypeScript interfaces.",
      run: () => openToolsPanel("schema"),
    },
    {
      id: "tool-url",
      label: "URL Workshop",
      description: "Inspect URLs, edit query parameters and encode or decode text.",
      run: () => openToolsPanel("url"),
    },
    {
      id: "tool-text",
      label: "Text Toolkit",
      description: "Change case, sort or dedupe lines and count characters.",
      run: () => openToolsPanel("text"),
    },
    {
      id: "tool-diff",
      label: "Diff Checker",
      description: "Compare two blocks of text line by line.",
      run: () => openToolsPanel("diff"),
    },
    {
      id: "tool-hash",
      label: "Hash Generator",
      description: "Compute MD5, SHA-1, SHA-256, SHA-384 and SHA-512.",
      run: () => openToolsPanel("hash"),
    },
    {
      id: "tool-jwt",
      label: "JWT Decoder",
      description: "Inspect a token's header, payload and expiry.",
      run: () => openToolsPanel("jwt"),
    },
    {
      id: "tool-cron",
      label: "Cron Builder",
      description: "Build and explain cron schedules with next run times.",
      run: () => openToolsPanel("cron"),
    },
    {
      id: "tool-ids",
      label: "ID & Time",
      description: "Generate UUIDs and tokens and convert between timestamps.",
      run: () => openToolsPanel("ids"),
    },
    {
      id: "tool-color",
      label: "Color Converter",
      description: "Convert between hex, RGB and HSL and check contrast ratios.",
      run: () => openToolsPanel("color"),
    },
    {
      id: "tool-base",
      label: "Number Base",
      description: "Convert numbers between binary, octal, decimal and hex.",
      run: () => openToolsPanel("base"),
    },
    {
      id: "tool-csv",
      label: "CSV / JSON",
      description: "Convert CSV to JSON and JSON back to CSV.",
      run: () => openToolsPanel("csv"),
    },
    {
      id: "tool-slug",
      label: "Slugifier",
      description: "Turn titles and filenames into clean URL slugs.",
      run: () => openToolsPanel("slug"),
    },
    {
      id: "tool-html",
      label: "HTML Entities",
      description: "Escape and unescape HTML special characters.",
      run: () => openToolsPanel("html"),
    },
    {
      id: "tool-similar",
      label: "String Similarity",
      description: "Measure edit distance and similarity between two strings.",
      run: () => openToolsPanel("similar"),
    },
  ],
  options: [
    {
      id: "open-integrations",
      label: "Integrations",
      description: "Manage GitHub, GitLab, Bitbucket and Azure connections.",
      shortcut: "Ctrl+Shift+I",
      run: () => emit("openIntegrations"),
    },
    {
      id: "open-git-integration",
      label: "Git Integration",
      description: "Check Git installation and configure background auto-fetch.",
      shortcut: "Ctrl+Shift+K",
      run: () => emit("openGitIntegration"),
    },
    {
      id: "open-preferences",
      label: "Options",
      description: "Configure appearance, behavior and application options.",
      shortcut: "Ctrl+,",
      run: () => emit("openSettings"),
    },
    {
      id: "open-advanced",
      label: "Advanced",
      description: "Configure graph behavior and advanced toggles.",
      run: () => emit("openAdvanced"),
    },
    {
      id: "open-organisations",
      label: "Organisations",
      description: "Manage organisation repositories and batch clone selections.",
      shortcut: "Ctrl+Shift+Y",
      run: () => emit("openOrganisations"),
    },
  ],
  help: [
    {
      id: "help-shortcuts",
      label: "Keyboard Shortcuts",
      description: "Browse and filter every available keyboard shortcut.",
      shortcut: "F1",
      run: () => openHelpPanel("shortcuts"),
    },
    {
      id: "help-overview",
      label: "Feature Guide",
      description: "Open a concise guide to the main GitSwamp workflows.",
      run: () => openHelpPanel("overview"),
    },
    {
      id: "help-rpg-roles",
      label: "Git RPG Roles",
      description: "Browse role shields and the commit patterns behind them.",
      run: () => openHelpPanel("roles"),
    },
    {
      id: "help-http-client",
      label: "API Pulse Guide",
      description: "Collections, runs, simulated tests and variable extractors explained.",
      run: () => openHelpPanel("http-client"),
    },
    {
      id: "help-about",
      label: "About GitSwamp",
      description: "Project summary, creator and technology stack.",
      run: openAboutPanel,
    },
    {
      id: "help-logs",
      label: "Logs",
      description: "Show or hide the app, user and error log panel.",
      shortcut: "Ctrl+Shift+L",
      run: () => emit("openLogs"),
    },
    {
      id: "help-guide",
      label: "Open Online Guide",
      description: "Open the project wiki in your browser.",
      run: openProjectGuide,
    },
    {
      id: "help-issues",
      label: "Report Issue",
      description: "Open issue tracker to report bugs or requests.",
      run: openIssueTracker,
    },
  ],
}));

function executeAction(action: MenuAction) {
  if (action.disabled) return;
  action.run();
  closeMenu();
}

function onDocumentPointerDown(event: MouseEvent) {
  const target = event.target as Node | null;
  if (!menuRoot.value || !target) return;
  const clickedMenuRoot = menuRoot.value.contains(target);
  const clickedMenuPanel = !!menuPanel.value?.contains(target);
  if (!clickedMenuRoot && !clickedMenuPanel) {
    closeMenu();
  }
}

function onWindowReposition() {
  if (!menuOpen.value) return;
  updateMenuPosition();
}

function onGlobalKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && tabDrag.value) {
    suppressClickId.value = tabDrag.value.id;
    finishTabDrag();
    return;
  }

  if (event.key === "F1" && !isEditableTarget(event.target)) {
    event.preventDefault();
    openHelpPanel("shortcuts");
    return;
  }

  if (event.key === "Escape") {
    closeMenu();
    showHelpPanel.value = false;
    showAboutPanel.value = false;
  }
}

onMounted(() => {
  document.addEventListener("mousedown", onDocumentPointerDown);
  document.addEventListener("keydown", onGlobalKeyDown);
  window.addEventListener("resize", onWindowReposition);
  window.addEventListener("scroll", onWindowReposition, true);
});

onUnmounted(() => {
  if (tabDrag.value) finishTabDrag();
  document.removeEventListener("mousedown", onDocumentPointerDown);
  document.removeEventListener("keydown", onGlobalKeyDown);
  window.removeEventListener("resize", onWindowReposition);
  window.removeEventListener("scroll", onWindowReposition, true);
});
</script>

<template>
  <div class="tabs-strip relative z-[12] h-10 bg-[var(--background)] flex items-end px-1 border-b border-[var(--border)] gap-px flex-shrink-0 [app-region:no-drag]">
    <div ref="menuRoot" class="relative flex-shrink-0">
      <button
        ref="menuButton"
        type="button"
        class="h-9 w-9 flex items-center justify-center rounded-t-md text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)] transition-all [app-region:no-drag] pointer-events-auto"
        title="Menu"
        @click.stop="toggleMenu"
      >
        <Menu :class="['w-3.5 h-3.5 transition-transform duration-300 ease-out', menuOpen && 'rotate-90']" />
      </button>
    </div>

    <div ref="tabsScroll" class="tabs-scroll relative flex items-end gap-px overflow-x-auto overflow-y-hidden flex-1 min-w-0 [app-region:no-drag]">
      <div
        v-if="tabDrag?.active && tabDrag.toIndex >= 0"
        class="tab-drop-indicator pointer-events-none absolute bottom-0 h-7 w-0.5 rounded-full bg-[var(--primary)] z-30"
        :style="{ left: `${tabDrag.indicatorLeft}px` }"
      />
      <button
        v-for="tab in tabs"
        :key="tab.id"
        :data-tab-id="tab.id"
        :aria-current="activeTabId === tab.id ? 'page' : undefined"
        :style="tabDragStyle(tab.id)"
        title="Drag to reorder tabs (Alt + Left/Right)"
        @pointerdown="onTabPointerDown($event, tab)"
        @click="onTabClick(tab)"
        @mousedown.middle.prevent.stop="closeTabWithMiddleClick(tab)"
        @keydown.alt.left.prevent.stop="moveTabWithKeyboard(tab, -1)"
        @keydown.alt.right.prevent.stop="moveTabWithKeyboard(tab, 1)"
        :class="[
          'h-9 px-3 rounded-t-md flex items-center gap-2 text-xs font-medium transition-colors relative group min-w-0 max-w-48 flex-shrink-0',
          activeTabId === tab.id
            ? 'bg-[var(--card)] text-[var(--foreground)] border-t border-x border-[var(--border)]'
            : 'bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]',
          tabDrag?.active && tabDrag.id === tab.id && 'tab-dragging',
        ]"
      >
        <Home v-if="!tab.repo" class="w-3 h-3 text-[var(--primary)] flex-shrink-0" />
        <GitBranch v-else-if="tab.worktree" class="w-3 h-3 text-[var(--primary)] flex-shrink-0" />
        <Folder v-else class="w-3 h-3 text-[var(--primary)] flex-shrink-0" />
        <span class="truncate">{{ tab.label }}</span>
        <button
          v-if="tab.repo || tabs.length > 1"
          data-tab-close
          :title="tab.worktree ? `Close ${tab.label} worktree tab` : `Close ${tab.label} tab`"
          @click.stop="emit('closeTab', tab.id)"
          class="ml-1 p-0.5 rounded hover:bg-[#ef4444]/20 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0"
        >
          <X class="w-3 h-3" />
        </button>
      </button>

      <button
        @click="emit('newTab')"
        class="h-9 w-8 flex items-center justify-center rounded-t-md text-[var(--muted-foreground)] hover:text-[var(--primary)] hover:bg-[var(--secondary)] transition-colors flex-shrink-0"
        title="New Tab"
      >
        <Plus class="w-3.5 h-3.5" />
      </button>
    </div>
  </div>

  <Teleport to="body">
    <div
      v-if="menuOpen"
      ref="menuPanel"
      class="fixed z-[7200] w-[450px] bg-[var(--popover)] border border-[var(--border)] rounded-xl shadow-2xl overflow-hidden [app-region:no-drag]"
      :style="menuPanelStyle"
      @click.stop
    >
      <div class="flex min-h-[240px]">
        <div class="w-[110px] border-r border-[var(--border)] bg-[var(--secondary)]/45 p-1.5">
          <button
            v-for="section in sectionLabels"
            :key="section.id"
            class="w-full text-left px-2 py-1.5 rounded text-[11px] transition-colors"
            :class="activeSection === section.id
              ? 'bg-[var(--primary)]/15 text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
            @mouseenter="activeSection = section.id"
            @focus="activeSection = section.id"
            @click="activeSection = section.id"
          >
            {{ section.label }}
          </button>
        </div>

        <div class="flex-1 p-2">
          <button
            v-for="action in menuActions[activeSection]"
            :key="action.id"
            class="menu-action-btn w-full text-left px-2.5 py-2 rounded transition-colors mb-1 last:mb-0"
            :class="action.disabled
              ? 'opacity-45 cursor-not-allowed text-[var(--muted-foreground)]'
              : 'hover:bg-[var(--primary)]/12 text-[var(--foreground)]'"
            :disabled="action.disabled"
            @click="executeAction(action)"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="text-[11px] font-medium">{{ action.label }}</span>
              <span v-if="action.shortcut" class="text-[9px] text-[var(--muted-foreground)]">{{ action.shortcut }}</span>
            </div>
            <div v-if="action.description" class="menu-action-desc text-[10px] text-[var(--muted-foreground)] mt-0.5 pr-8">
              {{ action.description }}
            </div>
          </button>
        </div>
      </div>
    </div>
  </Teleport>

  <AppHelpDialog
    :open="showHelpPanel"
    :initial-section="helpPanelSection"
    @close="showHelpPanel = false"
  />

  <ToolsDialog
    :open="showToolsPanel"
    :initial-tool="toolsPanelTool"
    @close="showToolsPanel = false"
  />

  <Teleport to="body">
    <div
      v-if="showAboutPanel"
      class="fixed inset-0 z-[7120] flex items-center justify-center bg-black/55 backdrop-blur-sm"
      @click.self="showAboutPanel = false"
    >
      <div class="w-[560px] max-w-[95vw] max-h-[88vh] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--card)] shadow-2xl">
        <div class="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
          <div class="flex items-center gap-2">
            <Info class="w-4 h-4 text-[var(--primary)]" />
            <h3 class="text-sm font-semibold text-[var(--foreground)]">About GitSwamp</h3>
          </div>
          <button
            class="p-1 rounded hover:bg-[var(--secondary)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
            @click="showAboutPanel = false"
          >
            <X class="w-3.5 h-3.5" />
          </button>
        </div>

        <div class="px-4 py-4 space-y-4">
          <section class="space-y-1">
            <h4 class="text-xs font-semibold text-[var(--foreground)] uppercase tracking-wide">Summary</h4>
            <p class="text-[11px] text-[var(--muted-foreground)] leading-5">
              GitSwamp is a desktop Git client focused on visual history, branch operations, conflict workflows,
              and practical everyday repository actions.
            </p>
          </section>

          <section class="space-y-2">
            <h4 class="text-xs font-semibold text-[var(--foreground)] uppercase tracking-wide">Project Info</h4>
            <div class="grid grid-cols-[140px_1fr] gap-y-1 gap-x-2 text-[11px]">
              <span class="text-[var(--muted-foreground)]">Version</span>
              <span class="text-[var(--foreground)]">{{ APP_VERSION }}</span>
              <span class="text-[var(--muted-foreground)]">Creator</span>
              <span class="text-[var(--foreground)]">Marin Grabovac</span>
              <span class="text-[var(--muted-foreground)]">Interface</span>
              <span class="text-[var(--foreground)]">Vue 3 + TypeScript + Tailwind</span>
              <span class="text-[var(--muted-foreground)]">Desktop Runtime</span>
              <span class="text-[var(--foreground)]">Tauri 2</span>
              <span class="text-[var(--muted-foreground)]">Backend Engine</span>
              <span class="text-[var(--foreground)]">Rust (Git services + Tauri commands)</span>
            </div>
          </section>

          <section class="space-y-2">
            <h4 class="text-xs font-semibold text-[var(--foreground)] uppercase tracking-wide">Highlights</h4>
            <ul class="space-y-1 text-[11px] text-[var(--muted-foreground)]">
              <li>Commit graph and search navigation</li>
              <li>Diff viewer with inline change emphasis</li>
              <li>Branch, stash, tag and remote workflows</li>
              <li>Integrated terminal and context actions</li>
            </ul>
          </section>

          <div class="flex items-center gap-2 pt-1">
            <button
              class="px-2.5 py-1 text-[11px] rounded border border-[var(--diff-border)] bg-[var(--secondary)] hover:opacity-85 text-[var(--foreground)] transition-colors"
              @click="openProjectGuide"
            >
              Open Guide
            </button>
            <button
              class="px-2.5 py-1 text-[11px] rounded border border-[var(--diff-border)] bg-[var(--secondary)] hover:opacity-85 text-[var(--foreground)] transition-colors"
              @click="openIssueTracker"
            >
              Issue Tracker
            </button>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tabs-scroll {
  scrollbar-width: none;
}

.tabs-scroll > button[data-tab-id] {
  touch-action: none;
}

.tab-dragging {
  z-index: 20;
  cursor: grabbing;
  opacity: 0.95;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.45);
  transition: none;
}

.tabs-scroll::-webkit-scrollbar {
  width: 0;
  height: 0;
}

.menu-action-desc {
  display: none;
  line-height: 1.25;
}

:global(html.dummy-mode .menu-action-desc) {
  display: block;
}

</style>
