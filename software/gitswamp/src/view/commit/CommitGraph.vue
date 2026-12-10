<script setup lang="ts">
import { computed, nextTick, ref, onMounted, onUnmounted, watch } from "vue";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, ChevronRight, Columns3, FileDiff, GitBranchPlus, ListRestart, PencilLine, RotateCcw } from "lucide-vue-next";
import { amendActions, type AmendAction, type PatchRequest } from "@/features/repository/historyEdits";
import type { CommitInfo, StashInfo, TagInfo } from "@/types";
import {
  AUTHOR_COL,
  BRANCH_COL,
  BRANCH_COL_MAX,
  GRAPH_COLORS,
  GRAPH_VIEWPORT_EXPANDED_MAX_WIDTH,
  GRAPH_VIEWPORT_MAX_WIDTH,
  NODE_RADIUS,
  SHA_COL,
} from "./graph/graph.constants";
import {
  avatarSvg as buildAvatarSvg,
  isMergeCommit,
  mergeDotSvg as buildMergeDotSvg,
  providerIconSvg,
} from "./graph/graph.utils";
import { useCommitGraphLayout, type DisplayRef, type MergedRef } from "./graph/useCommitGraphLayout";
import { useCompactRowHeight } from "./graph/useCompactRowHeight";
import { useThemeMode } from "./graph/useThemeMode";
import { useGithubAvatars } from "@/app/preferences/useGithubAvatars";
import { githubAvatarUrl } from "@/shared/config/githubAvatarPreferences";

const { rowHeight } = useCompactRowHeight();
const { svgBgOuter, svgBgInner } = useThemeMode();
const githubAvatarsEnabled = useGithubAvatars();

const props = defineProps<{
  workflowLabel?: string;
  repoPath: string;
  commits: CommitInfo[];
  selected: CommitInfo | null;
  selectedShas?: string[];
  searchQuery?: string;
  searchResults?: CommitInfo[] | null;
  hasWorkingChanges: boolean;
  hasConflicts?: boolean;
  currentBranch: string;
  headSha?: string | null;
  hasMore?: boolean;
  stashes?: StashInfo[];
  tags?: TagInfo[];
  openPullRequestBranches?: string[];
  remoteProvider?: 'github' | 'gitlab' | 'bitbucket' | 'azure' | 'unknown';
  commitWaveLoading?: boolean;
  amendModeActive?: boolean;
}>();

type CommitSelectPayload = {
  commit: CommitInfo | null;
  additive: boolean;
};

const emit = defineEmits<{
  branchWorkflow: [];
  select: [payload: CommitSelectPayload];
  search: [query: string];
  clearSearch: [];
  selectWorkingChanges: [];
  selectConflicts: [];
  loadMore: [];
  checkout: [sha: string];
  createBranchAt: [sha: string];
  openBranchWorkspace: [branchRef: string];
  cherryPick: [sha: string];
  revert: [sha: string];
  resetSoft: [sha: string];
  resetMixed: [sha: string];
  resetHard: [sha: string];
  copySha: [sha: string];
  createTagAt: [sha: string];
  createAnnotatedTagAt: [sha: string];
  checkoutBranch: [name: string];
  checkoutRemoteBranch: [name: string];
  pull: [];
  push: [];
  setUpstream: [branch: string, remoteBranch: string];
  editCommitMessage: [sha: string];
  renameBranch: [oldName: string];
  deleteBranch: [name: string];
  deleteRemoteBranch: [name: string];
  deleteBranchAndRemote: [name: string];
  copyBranchName: [name: string];
  resetBranchToRemote: [branch: string];
  deleteTag: [name: string];
  stashPop: [index: number];
  stashApply: [index: number];
  stashDrop: [index: number];
  selectStash: [stash: StashInfo];
  requestMerge: [payload: { source: string; sourceRemote: boolean; target: string }];
  requestRebase: [payload: { source: string; sourceRemote: boolean; target: string }];
  requestInteractiveRebase: [sha: string];
  requestInteractiveAmend: [request: { sha: string; action: AmendAction }];
  requestPatch: [request: PatchRequest];
  timeMachineBlame: [sha: string];
  jumpToSearchResult: [sha: string];
  focusHead: [];
  setAmendMode: [enabled: boolean];
}>();

const searchInput = ref("");
const scrollContainer = ref<HTMLElement | null>(null);
const scrollTop = ref(0);
const viewportHeight = ref(600);
const svgPaintVersion = ref(0);
let viewportObserver: ResizeObserver | null = null;
let repaintFrame: number | null = null;
let settleRepaintTimer: ReturnType<typeof setTimeout> | null = null;
let nativeWindowUnlisteners: Array<() => void> = [];
let graphUnmounted = false;
const hoveredRefRow = ref<number | null>(null);
const hoveredStashRow = ref<number | null>(null);
const graphLaneWidth = ref(20);
const graphBranchWidth = ref(BRANCH_COL);
const graphViewportWidthPref = ref(GRAPH_VIEWPORT_MAX_WIDTH);
const graphPanX = ref(0);

const ctxVisible = ref(false);
const ctxX = ref(0);
const ctxY = ref(0);
const ctxCommit = ref<CommitInfo | null>(null);
const ctxResetSub = ref(false);
const ctxAmendSub = ref(false);
const ctxWorkingChanges = ref(false);
const refCtxVisible = ref(false);
const refCtxX = ref(0);
const refCtxY = ref(0);
const refCtxRef = ref<DisplayRef | null>(null);
const refCtxCommitSha = ref<string | null>(null);
const stashCtxVisible = ref(false);
const stashCtxX = ref(0);
const stashCtxY = ref(0);
const stashCtxItem = ref<(StashInfo & { parentIdx: number; lane: number; offsetIdx: number }) | null>(null);
const stashCtxItems = ref<(StashInfo & { parentIdx: number; lane: number; offsetIdx: number })[]>([]);
const dragBranch = ref<{ name: string; remote: boolean } | null>(null);
const dropTargetBranch = ref<string | null>(null);
const showGraphSettings = ref(false);
const isolateCurrentBranch = ref(false);
const isolatedBranchName = ref("");
const pendingSearchSha = ref<string | null>(null);
const searchNavIndex = ref(0);
const searchInputEl = ref<HTMLInputElement | null>(null);
const compactWorkingLabel = ref(globalThis.innerWidth < 1120);
const loadingToEnd = ref(false);

type GraphOptionalColumn = "graph" | "message" | "author" | "authorEmail" | "sha" | "timeAgo" | "date" | "parents" | "refs";

const GRAPH_COLUMN_STORAGE_KEY = "gitswamp-graph-columns";
const GRAPH_ISOLATE_STORAGE_KEY = "gitswamp-graph-isolate-current";
const GRAPH_ISOLATE_BRANCH_STORAGE_KEY = "gitswamp-graph-isolate-branch";
const GRAPH_SCROLL_POSITION_PREFIX = "gitswamp-graph-scroll::";
const GRAPH_LANE_WIDTH_STORAGE_KEY = "gitswamp-graph-lane-width";
const GRAPH_BRANCH_WIDTH_STORAGE_KEY = "gitswamp-graph-branch-width";
const GRAPH_VIEWPORT_WIDTH_STORAGE_KEY = "gitswamp-graph-viewport-width";
const TIME_AGO_COL = 88;
const DATE_COL = 136;
const EMAIL_COL = 180;
const PARENTS_COL = 72;
const REFS_COL = 64;
const fixedGraphColumns = ["Branch / Tag"] as const;
const optionalGraphColumns: readonly {
  key: GraphOptionalColumn;
  label: string;
  description: string;
}[] = [
  { key: "graph", label: "Graph", description: "Commit nodes, lanes and parent connections" },
  { key: "message", label: "Commit Message", description: "Commit subject line" },
  { key: "author", label: "Author", description: "Author name with avatar marker" },
  { key: "authorEmail", label: "Author Email", description: "Commit author email" },
  { key: "sha", label: "SHA", description: "Short commit hash" },
  { key: "timeAgo", label: "Time", description: "Relative commit time" },
  { key: "date", label: "Date", description: "Absolute local timestamp" },
  { key: "parents", label: "Parents", description: "Parent commit count" },
  { key: "refs", label: "Refs", description: "Branch/tag refs count" },
];
const defaultGraphColumnVisibility: Record<GraphOptionalColumn, boolean> = {
  graph: true,
  message: true,
  author: true,
  authorEmail: false,
  sha: true,
  timeAgo: false,
  date: false,
  parents: false,
  refs: false,
};
const graphColumnVisibility = ref<Record<GraphOptionalColumn, boolean>>({ ...defaultGraphColumnVisibility });

const showGraphColumn = computed(() => graphColumnVisibility.value.graph);
const showMessageColumn = computed(() => graphColumnVisibility.value.message);
const showAuthorColumn = computed(() => graphColumnVisibility.value.author);
const showAuthorEmailColumn = computed(() => graphColumnVisibility.value.authorEmail);
const showShaColumn = computed(() => graphColumnVisibility.value.sha);
const showTimeAgoColumn = computed(() => graphColumnVisibility.value.timeAgo);
const showDateColumn = computed(() => graphColumnVisibility.value.date);
const showParentsColumn = computed(() => graphColumnVisibility.value.parents);
const showRefsColumn = computed(() => graphColumnVisibility.value.refs);
const isSearchActive = computed(() => searchInput.value.trim().length > 0);
const searchResultList = computed(() => props.searchResults ?? []);
const searchResultShas = computed(() => searchResultList.value.map((commit) => commit.sha));
const searchResultCount = computed(() => searchResultShas.value.length);
const searchMatchSet = computed(() => new Set(searchResultShas.value));
const workingChangesBadgeLabel = computed(() => (compactWorkingLabel.value ? "● Working..." : "● Working Changes"));
const selectedShaSet = computed(() => {
  if (props.selectedShas && props.selectedShas.length > 0) {
    return new Set(props.selectedShas);
  }
  if (props.selected?.sha) {
    return new Set([props.selected.sha]);
  }
  return new Set<string>();
});
const hasCommitSelection = computed(() => selectedShaSet.value.size > 0);
const hasMultiCommitSelection = computed(() => selectedShaSet.value.size > 1);

function isCommitSelected(sha: string): boolean {
  return selectedShaSet.value.has(sha);
}

function onCommitClick(event: MouseEvent, commit: CommitInfo) {
  emit("select", {
    commit,
    additive: event.ctrlKey || event.metaKey,
  });
}

function commitRowStyle(idx: number) {
  return {
    top: `${idx * rowHeight.value + wcOffset.value}px`,
    height: `${rowHeight.value}px`,
  };
}

function updateCompactWorkingLabel() {
  compactWorkingLabel.value = globalThis.innerWidth < 1120;
}

let scrollPersistTimer: ReturnType<typeof setTimeout> | null = null;
const pendingRepoScrollTop = ref<number | null>(null);

function graphScrollStorageKey(): string | null {
  const path = (props.repoPath || "").trim();
  if (!path) return null;

  const normalized = path.replace(/\\/g, "/").toLowerCase();
  return GRAPH_SCROLL_POSITION_PREFIX + encodeURIComponent(normalized);
}

function readSavedGraphScrollTop(): number {
  const key = graphScrollStorageKey();
  if (!key) return 0;

  try {
    const raw = localStorage.getItem(key);
    if (!raw) return 0;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return 0;
    return Math.round(parsed);
  } catch {
    return 0;
  }
}

function persistGraphScrollTop(value: number) {
  const key = graphScrollStorageKey();
  if (!key) return;

  try {
    localStorage.setItem(key, String(Math.max(0, Math.round(value))));
  } catch {}
}

function schedulePersistGraphScrollTop(value: number) {
  if (scrollPersistTimer) {
    clearTimeout(scrollPersistTimer);
  }

  scrollPersistTimer = setTimeout(() => {
    persistGraphScrollTop(value);
    scrollPersistTimer = null;
  }, 120);
}

function syncGraphViewport() {
  const el = scrollContainer.value;
  if (!el || el.clientHeight <= 0) return;

  viewportHeight.value = el.clientHeight;
  if (pendingRepoScrollTop.value !== null) {
    const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTop = Math.min(Math.max(0, pendingRepoScrollTop.value), maxScrollTop);
    pendingRepoScrollTop.value = null;
  }
  scrollTop.value = el.scrollTop;
}

function queueRepoScrollRestore() {
  pendingRepoScrollTop.value = readSavedGraphScrollTop();
}

function scheduleGraphRepaint() {
  if (document.hidden || repaintFrame !== null) return;
  repaintFrame = requestAnimationFrame(() => {
    repaintFrame = null;
    if (document.hidden || !scrollContainer.value) return;
    syncGraphViewport();
    if (showGraphColumn.value) svgPaintVersion.value++;
  });
}

/**
 * Restoring a minimised window (WebKitGTK on Linux in particular, issue #25)
 * can paint before the compositor has its backing store back, leaving part of
 * the lanes blank until the next scroll. Repaint immediately and once more
 * after the window has settled.
 */
function scheduleSettledGraphRepaint() {
  scheduleGraphRepaint();
  if (settleRepaintTimer) clearTimeout(settleRepaintTimer);
  settleRepaintTimer = setTimeout(() => {
    settleRepaintTimer = null;
    scheduleGraphRepaint();
  }, 180);
}

/** DOM focus/visibility events are unreliable for minimise/restore in some webviews; also follow the native window. */
async function listenForNativeWindowRepaints() {
  try {
    if (!isTauri()) return;
    const nativeWindow = getCurrentWindow();
    const unlisteners = await Promise.all([
      nativeWindow.onFocusChanged(({ payload: focused }) => {
        if (focused) scheduleSettledGraphRepaint();
      }),
      nativeWindow.onResized(() => scheduleSettledGraphRepaint()),
    ]);
    if (graphUnmounted) unlisteners.forEach(unlisten => unlisten());
    else nativeWindowUnlisteners = unlisteners;
  } catch {
    // Browser preview / tests: no native window to follow.
  }
}

function normalizeBranchName(name: string): string {
  return name.replace(/^origin\//i, "").replace(/^remotes\/[a-z0-9_-]+\//i, "").trim();
}

function hasBranchRef(commit: CommitInfo, branchName: string): boolean {
  const normalized = normalizeBranchName(branchName);
  if (!normalized) return false;

  const remoteRef = "origin/" + normalized;
  return commit.refs.some((ref) => {
    const normalizedRef = normalizeBranchName(ref);
    return ref === normalized || ref === remoteRef || normalizedRef === normalized;
  });
}

function buildChildrenByParent(commits: CommitInfo[]): Map<string, string[]> {
  const childrenByParent = new Map<string, string[]>();
  for (const commit of commits) {
    for (const parentSha of commit.parent_shas) {
      const existing = childrenByParent.get(parentSha);
      if (existing) {
        existing.push(commit.sha);
      } else {
        childrenByParent.set(parentSha, [commit.sha]);
      }
    }
  }
  return childrenByParent;
}

function collectIsolationStarts(commits: CommitInfo[], branchName: string): string[] {
  const starts = commits
    .filter((commit) => hasBranchRef(commit, branchName))
    .map((commit) => commit.sha);
  if (starts.length === 0 && commits.length > 0) {
    starts.push(commits[0].sha);
  }
  return starts;
}

function enqueueIfMissing(sha: string, included: Set<string>, queue: string[]) {
  if (included.has(sha)) return;
  included.add(sha);
  queue.push(sha);
}

function enqueueParents(
  commit: CommitInfo | undefined,
  bySha: Map<string, CommitInfo>,
  included: Set<string>,
  queue: string[],
) {
  if (!commit) return;
  for (const parentSha of commit.parent_shas) {
    if (bySha.has(parentSha)) {
      enqueueIfMissing(parentSha, included, queue);
    }
  }
}

function enqueueChildren(
  sha: string,
  childrenByParent: Map<string, string[]>,
  included: Set<string>,
  queue: string[],
) {
  for (const childSha of childrenByParent.get(sha) ?? []) {
    enqueueIfMissing(childSha, included, queue);
  }
}

function expandConnectedCommits(
  starts: string[],
  bySha: Map<string, CommitInfo>,
  childrenByParent: Map<string, string[]>,
): Set<string> {
  const included = new Set(starts);
  const queue = [...starts];

  while (queue.length > 0) {
    const currentSha = queue.shift();
    if (!currentSha) continue;

    enqueueParents(bySha.get(currentSha), bySha, included, queue);
    enqueueChildren(currentSha, childrenByParent, included, queue);
  }

  return included;
}

function collectIsolatedCommitShas(commits: CommitInfo[], branchName: string): Set<string> {
  const bySha = new Map(commits.map((commit) => [commit.sha, commit]));
  const childrenByParent = buildChildrenByParent(commits);
  const starts = collectIsolationStarts(commits, branchName);
  return expandConnectedCommits(starts, bySha, childrenByParent);
}

const isolationBranchName = computed(() => {
  const selected = normalizeBranchName(isolatedBranchName.value);
  if (selected) return selected;
  return normalizeBranchName(props.currentBranch);
});

const isolatedCommitShas = computed(() => {
  if (!isolateCurrentBranch.value || !isolationBranchName.value) return null;
  return collectIsolatedCommitShas(props.commits, isolationBranchName.value);
});

const activeCommits = computed(() => {
  const isolated = isolatedCommitShas.value;
  if (!isolated) return props.commits;
  return props.commits.filter((commit) => isolated.has(commit.sha));
});

const COMMIT_DATE_CACHE_LIMIT = 1800;
const commitDateCache = new Map<number, string>();

function commitDateLabel(timestamp: number): string {
  const cached = commitDateCache.get(timestamp);
  if (cached) {
    commitDateCache.delete(timestamp);
    commitDateCache.set(timestamp, cached);
    return cached;
  }

  const value = Math.abs(timestamp) < 1000000000000 ? timestamp * 1000 : timestamp;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  const formatted = date.toLocaleString(undefined, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  if (commitDateCache.has(timestamp)) {
    commitDateCache.delete(timestamp);
  }
  commitDateCache.set(timestamp, formatted);
  while (commitDateCache.size > COMMIT_DATE_CACHE_LIMIT) {
    const oldestTimestamp = commitDateCache.keys().next().value;
    if (oldestTimestamp === undefined) break;
    commitDateCache.delete(oldestTimestamp);
  }
  return formatted;
}

function isOptionalColumnEnabled(column: GraphOptionalColumn): boolean {
  return graphColumnVisibility.value[column];
}

function toggleOptionalColumn(column: GraphOptionalColumn) {
  graphColumnVisibility.value[column] = !graphColumnVisibility.value[column];
}

function resetGraphSettings() {
  graphColumnVisibility.value = { ...defaultGraphColumnVisibility };
  isolateCurrentBranch.value = false;
  isolatedBranchName.value = "";
  graphLaneWidth.value = 20;
  graphBranchWidth.value = BRANCH_COL;
  graphViewportWidthPref.value = GRAPH_VIEWPORT_MAX_WIDTH;
}

function isolateSpecificBranch(branchName: string) {
  const normalized = normalizeBranchName(branchName);
  if (!normalized) return;
  isolatedBranchName.value = normalized;
  isolateCurrentBranch.value = true;
}

function exitIsolation() {
  isolateCurrentBranch.value = false;
  isolatedBranchName.value = "";
}

function broadcastIsolationState() {
  globalThis.dispatchEvent(new CustomEvent("gitswamp-graph-isolation-changed", {
    detail: {
      repoPath: props.repoPath,
      active: isolateCurrentBranch.value,
      branch: isolationBranchName.value,
    },
  }));
}

function onExitGraphIsolation(event: Event) {
  const detail = (event as CustomEvent<{ repoPath?: string }>).detail;
  if (detail?.repoPath && detail.repoPath !== props.repoPath) return;
  exitIsolation();
}

function isSearchMatch(sha: string): boolean {
  return searchMatchSet.value.has(sha);
}

const GRAPH_SMOOTH_SCROLL_KEY = "gitswamp-graph-smooth-scroll";

function resolveGraphScrollBehavior(behavior: ScrollBehavior): ScrollBehavior {
  if (behavior !== "auto") {
    return behavior;
  }

  return localStorage.getItem(GRAPH_SMOOTH_SCROLL_KEY) === "true" ? "smooth" : "auto";
}

function scrollToCommitSha(sha: string, behavior: ScrollBehavior = "auto"): boolean {
  const idx = activeCommits.value.findIndex((commit) => commit.sha === sha);
  if (idx < 0 || !scrollContainer.value) return false;
  const top = Math.max(0, idx * rowHeight.value + wcOffset.value - rowHeight.value * 2);
  scrollContainer.value.scrollTo({ top, behavior: resolveGraphScrollBehavior(behavior) });
  return true;
}

async function onFocusHeadCommit(event: Event) {
  const detail = (event as CustomEvent<{ repoPath?: string; sha?: string }>).detail;
  if (!detail?.sha || detail.repoPath !== props.repoPath) return;

  if (isolateCurrentBranch.value && !activeCommits.value.some((commit) => commit.sha === detail.sha)) {
    isolatedBranchName.value = normalizeBranchName(props.currentBranch);
  }

  await nextTick();
  scrollToCommitSha(detail.sha, "smooth");
}

function selectSearchCommit(sha: string, behavior: ScrollBehavior = "auto"): boolean {
  const commit = activeCommits.value.find((item) => item.sha === sha);
  if (!commit) return false;
  emit("select", { commit, additive: false });
  scrollToCommitSha(sha, behavior);
  return true;
}

function focusSearchResultAt(index: number, behavior: ScrollBehavior = "auto") {
  const total = searchResultCount.value;
  if (total === 0) return;
  const normalized = ((index % total) + total) % total;
  searchNavIndex.value = normalized;
  const targetSha = searchResultShas.value[normalized];
  if (!targetSha) return;

  if (selectSearchCommit(targetSha, behavior)) {
    pendingSearchSha.value = null;
    return;
  }

  pendingSearchSha.value = targetSha;
  emit("jumpToSearchResult", targetSha);
}

function navigateSearch(direction: -1 | 1) {
  if (searchResultCount.value === 0) return;
  focusSearchResultAt(searchNavIndex.value + direction);
}

function avatarSvg(name: string, email: string, cx: number, cy: number, r: number, branchColor: string): string {
  return buildAvatarSvg(
    name,
    cx,
    cy,
    r,
    branchColor,
    {
      svgBgOuter: svgBgOuter.value,
      svgBgInner: svgBgInner.value,
      colors: GRAPH_COLORS,
      photoUrl: githubAvatarsEnabled.value ? githubAvatarUrl(email) : null,
    },
  );
}

const mergeConnectorColorsByIndex = computed(() => {
  const colors = new Map<number, { top: string; bottom: string; hasTop: boolean; hasBottom: boolean }>();

  for (const edge of graph.value.edges) {
    const incoming = colors.get(edge.toIndex) || {
      top: graph.value.nodes[edge.toIndex]?.color || edge.color,
      bottom: graph.value.nodes[edge.toIndex]?.color || edge.color,
      hasTop: false,
      hasBottom: false,
    };
    incoming.top = edge.color;
    incoming.hasTop = true;
    colors.set(edge.toIndex, incoming);

    const outgoing = colors.get(edge.fromIndex) || {
      top: graph.value.nodes[edge.fromIndex]?.color || edge.color,
      bottom: graph.value.nodes[edge.fromIndex]?.color || edge.color,
      hasTop: false,
      hasBottom: false,
    };
    outgoing.bottom = edge.color;
    outgoing.hasBottom = true;
    colors.set(edge.fromIndex, outgoing);
  }

  return colors;
});

function mergeDotSvg(cx: number, cy: number, color: string, idx: number): string {
  const connector = mergeConnectorColorsByIndex.value.get(idx);
  return buildMergeDotSvg(
    cx,
    cy,
    color,
    svgBgOuter.value,
    {
      topColor: connector?.top || color,
      bottomColor: connector?.bottom || color,
      showTop: connector?.hasTop ?? false,
      showBottom: connector?.hasBottom ?? true,
    },
  );
}

const layoutProps = {
  get commits() {
    return activeCommits.value;
  },
  get currentBranch() {
    return props.currentBranch;
  },
  get hasWorkingChanges() {
    return props.hasWorkingChanges;
  },
  get hasConflicts() {
    return props.hasConflicts;
  },
  get hasMore() {
    return props.hasMore;
  },
  get stashes() {
    return props.stashes;
  },
  get tags() {
    return props.tags;
  },
};

const {
  graph,
  graphWidth,
  graphViewportWidth,
  graphViewportMinWidth,
  graphViewportMaxWidth,
  graphOverflowWidth,
  wcOffset,
  totalH,
  svgViewport,
  visibleNodes,
  visibleEdges,
  visibleContinuations,
  stashesAtCommit,
  lx,
  ry,
  ep,
  continuationPath,
  wcEdge,
  conflictEdge,
  conflictSpineEdge,
  wcLaneX,
  mergedRefs,
  displayRefs,
  branchRefForLane,
  topDisplayRef,
  extraDisplayRefCount,
} = useCommitGraphLayout(layoutProps, rowHeight, scrollTop, viewportHeight, graphLaneWidth, graphViewportWidthPref);

const graphHasOverflow = computed(() => graphOverflowWidth.value > 0);
const graphCanPanLeft = computed(() => graphPanX.value > 0);
const graphCanPanRight = computed(() => graphPanX.value < graphOverflowWidth.value);
const graphViewportCanResize = computed(() => graphViewportMaxWidth.value > graphViewportMinWidth.value);

type GraphResizeTarget = "graph" | "branch";

function clampResize(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function beginGraphResize(target: GraphResizeTarget, event: PointerEvent) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();

  const startX = event.clientX;
  const startGraphWidth = graphViewportWidth.value;
  const startBranchWidth = graphBranchWidth.value;
  const handle = event.currentTarget as HTMLElement;

  try {
    handle.setPointerCapture(event.pointerId);
  } catch {}

  function onMove(moveEvent: PointerEvent) {
    const delta = moveEvent.clientX - startX;
    if (target === "graph") {
      graphViewportWidthPref.value = clampResize(
        startGraphWidth + delta,
        graphViewportMinWidth.value,
        graphViewportMaxWidth.value,
      );
      return;
    }
    graphBranchWidth.value = clampResize(startBranchWidth + delta, BRANCH_COL, BRANCH_COL_MAX);
  }

  function stopResize() {
    try {
      handle.releasePointerCapture(event.pointerId);
    } catch {}
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", stopResize);
    window.removeEventListener("pointercancel", stopResize);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  }

  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", stopResize);
  window.addEventListener("pointercancel", stopResize);
  document.body.style.cursor = "ew-resize";
  document.body.style.userSelect = "none";
}

function panGraphBy(delta: number) {
  if (graphOverflowWidth.value <= 0) return;
  graphPanX.value = Math.min(graphOverflowWidth.value, Math.max(0, graphPanX.value + delta));
}

function onGraphWheel(event: WheelEvent) {
  if (graphOverflowWidth.value <= 0 || event.ctrlKey) return;
  const delta = event.shiftKey ? (event.deltaY || event.deltaX) : event.deltaX;
  if (!delta) return;
  event.preventDefault();
  event.stopPropagation();
  panGraphBy(delta);
}

watch(graphOverflowWidth, (overflow) => {
  if (overflow <= 0) {
    graphPanX.value = 0;
  } else if (graphPanX.value > overflow) {
    graphPanX.value = overflow;
  }
});

type BranchHint = { branch: DisplayRef; hover: boolean };

// Resolve branch hints and selected badges once per visible range. Hovering is
// handled entirely by CSS so moving the mouse over rows never re-renders the
// graph (and never interferes with commit selection).
const branchUi = computed(() => {
  const hints = new Map<string, BranchHint>();
  const selectedBadges = new Set<string>();
  const selected = selectedShaSet.value;

  for (const item of visibleNodes.value) {
    const commit = item.node.commit;
    const top = topDisplayRef(commit);
    const topIsBranch = top?.kind === "branch";

    if (selected.has(commit.sha)) {
      // A selected commit that already shows a branch badge keeps it; the
      // selection only highlights that badge. Never duplicate the label.
      if (topIsBranch) {
        selectedBadges.add(commit.sha);
        continue;
      }

      const branch = branchRefForLane(item.node.lane);
      if (branch) hints.set(commit.sha, { branch, hover: false });
      continue;
    }

    if (topIsBranch) continue;

    const branch = branchRefForLane(item.node.lane);
    if (branch) hints.set(commit.sha, { branch, hover: true });
  }

  return { hints, selectedBadges };
});

function branchHintFor(commit: CommitInfo): DisplayRef | null {
  return branchUi.value.hints.get(commit.sha)?.branch ?? null;
}

function isHoverBranchHint(commit: CommitInfo): boolean {
  return branchUi.value.hints.get(commit.sha)?.hover === true;
}

function isSelectedBranchBadge(commit: CommitInfo): boolean {
  return branchUi.value.selectedBadges.has(commit.sha);
}

function selectedBranchHintStyle(color: string): Record<string, string> {
  return {
    backgroundColor: color + "28",
    color,
    border: "1.5px solid " + color + "55",
  };
}

let st: ReturnType<typeof setTimeout> | null = null;
function onSearch() {
  if (st) clearTimeout(st);
  st = setTimeout(() => {
    if (searchInput.value.trim()) emit("search", searchInput.value.trim());
    else emit("clearSearch");
  }, 300);
}
function clearSearch() {
  searchInput.value = "";
  searchNavIndex.value = 0;
  pendingSearchSha.value = null;
  emit("clearSearch");
}

function onScroll(e: Event) {
  const el = e.target as HTMLElement;
  if (el.clientHeight <= 0) return;
  syncGraphViewport();
  schedulePersistGraphScrollTop(el.scrollTop);
  if (props.hasMore && el.scrollTop + el.clientHeight >= el.scrollHeight - 200) {
    emit("loadMore");
  }
}

function onRefDblClick(ref: DisplayRef, commit: CommitInfo) {
  if (ref.kind === "tag") {
    emit("checkout", commit.sha);
    return;
  }
  if (ref.local) {
    emit("checkoutBranch", ref.name);
  } else {
    emit("checkoutRemoteBranch", ref.name);
  }
}

const CONTEXT_MENU_BASE_FONT_PX = 11;
const contextMenuScale = ref(1);

/**
 * Context menus are teleported to <body>, so they cannot inherit the commit row
 * font size. Their text follows --commit-message-font-size (set per font-scale
 * class) and their widths grow with the same factor so larger fonts don't wrap.
 */
function readContextMenuScale(): number {
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") return 1;
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--commit-message-font-size");
  const px = Number.parseFloat(raw);
  if (!Number.isFinite(px) || px <= 0) return 1;
  return Math.max(0.8, Math.min(2, px / CONTEXT_MENU_BASE_FONT_PX));
}

function scaledMenuWidth(base: number): number {
  const viewportMax = typeof window === "undefined" ? base : Math.max(160, window.innerWidth - 16);
  return Math.min(viewportMax, Math.round(base * contextMenuScale.value));
}

function onRefContextMenu(event: MouseEvent, ref: DisplayRef, commit: CommitInfo) {
  event.preventDefault();
  event.stopPropagation();
  refCtxRef.value = ref;
  refCtxCommitSha.value = commit.sha;
  contextMenuScale.value = readContextMenuScale();
  const menuWidth = scaledMenuWidth(280);
  const menuHeight = Math.min(480, window.innerHeight - 16);
  let x = event.clientX;
  let y = event.clientY;
  if (x + menuWidth > window.innerWidth) {
    x = window.innerWidth - menuWidth - 8;
  }
  if (y + menuHeight > window.innerHeight) {
    y = window.innerHeight - menuHeight - 8;
  }
  refCtxX.value = Math.max(8, x);
  refCtxY.value = y;
  refCtxVisible.value = true;
  ctxVisible.value = false;
}

function canMergeRefIntoCurrent(ref: DisplayRef): boolean {
  if (ref.kind !== "branch") return false;
  if (ref.local && ref.name === props.currentBranch) return false;
  return true;
}

function canRebaseRefOntoCurrent(ref: DisplayRef): boolean {
  if (ref.kind !== "branch") return false;
  if (!props.currentBranch.trim()) return false;
  if (ref.local && ref.name === props.currentBranch) return false;
  return true;
}

function canRebaseCurrentOntoRef(ref: DisplayRef): boolean {
  if (ref.kind !== "branch") return false;
  if (!props.currentBranch.trim()) return false;
  return ref.name !== props.currentBranch;
}

function onStashContextMenu(event: MouseEvent, stash: StashInfo & { parentIdx: number; lane: number; offsetIdx: number }) {
  event.preventDefault();
  event.stopPropagation();
  stashCtxItem.value = stash;
  stashCtxItems.value = [];
  contextMenuScale.value = readContextMenuScale();
  const menuWidth = scaledMenuWidth(200);
  const menuHeight = Math.round(140 * contextMenuScale.value);
  let x = event.clientX;
  let y = event.clientY;
  if (x + menuWidth > window.innerWidth) {
    x = window.innerWidth - menuWidth - 8;
  }
  if (y + menuHeight > window.innerHeight) {
    y = window.innerHeight - menuHeight - 8;
  }
  stashCtxX.value = x;
  stashCtxY.value = y;
  stashCtxVisible.value = true;
  ctxVisible.value = false;
  refCtxVisible.value = false;
}

function onStashBadgeContextMenu(event: MouseEvent, stashes: (StashInfo & { parentIdx: number; lane: number; offsetIdx: number })[]) {
  event.preventDefault();
  event.stopPropagation();
  if (stashes.length === 1) {
    onStashContextMenu(event, stashes[0]);
    return;
  }
  stashCtxItems.value = stashes;
  stashCtxItem.value = null;
  contextMenuScale.value = readContextMenuScale();
  const menuWidth = scaledMenuWidth(220);
  const menuHeight = Math.round((60 + stashes.length * 72) * contextMenuScale.value);
  let x = event.clientX;
  let y = event.clientY;
  if (x + menuWidth > window.innerWidth) x = window.innerWidth - menuWidth - 8;
  if (y + menuHeight > window.innerHeight) y = Math.max(8, window.innerHeight - menuHeight - 8);
  stashCtxX.value = x;
  stashCtxY.value = y;
  stashCtxVisible.value = true;
  ctxVisible.value = false;
  refCtxVisible.value = false;
}

function closeStashCtx() {
  stashCtxVisible.value = false;
  stashCtxItem.value = null;
  stashCtxItems.value = [];
}

function stashAction(action: "pop" | "apply" | "drop" | "view", item?: StashInfo & { parentIdx: number; lane: number; offsetIdx: number }) {
  const target = item ?? stashCtxItem.value;
  if (!target) return;
  const idx = target.index;
  closeStashCtx();
  if (action === "pop") emit("stashPop", idx);
  if (action === "apply") emit("stashApply", idx);
  if (action === "drop") emit("stashDrop", idx);
  if (action === "view") emit("selectStash", target);
}

function closeRefCtx() {
  refCtxVisible.value = false;
  refCtxRef.value = null;
  refCtxCommitSha.value = null;
}

function checkoutAndIsolateRef(ref: DisplayRef) {
  if (ref.kind !== "branch") return;
  const normalized = normalizeBranchName(ref.name);
  if (!normalized) return;

  if (ref.local) {
    emit("checkoutBranch", normalized);
  } else {
    emit("checkoutRemoteBranch", normalized);
  }
  isolateSpecificBranch(normalized);
}

function refAction(action: string) {
  if (!refCtxRef.value) return;
  const r = refCtxRef.value;
  const commitSha = refCtxCommitSha.value;
  closeRefCtx();
  switch (action) {
    case "checkout-local":
      emit("checkoutBranch", r.name);
      break;
    case "checkout-remote":
      emit("checkoutRemoteBranch", r.name);
      break;
    case "delete-local":
      emit("deleteBranch", r.name);
      break;
    case "rename-branch":
      if (r.kind === "branch" && r.local) emit("renameBranch", r.name);
      break;
    case "branch-here":
      if (commitSha) emit("createBranchAt", commitSha);
      break;
    case "branch-workspace":
      if (r.kind === "branch") emit("openBranchWorkspace", r.local ? `refs/heads/${r.name}` : `refs/remotes/origin/${r.name}`);
      break;
    case "branch-workflow":
      emit("branchWorkflow");
      break;
    case "delete-remote":
      emit("deleteRemoteBranch", r.name);
      break;
    case "delete-both":
      if (r.local && r.remote) emit("deleteBranchAndRemote", r.name);
      break;
    case "set-upstream":
      if (r.local && r.remote) emit("setUpstream", r.name, `origin/${r.name}`);
      break;
    case "reset-to-remote":
      if (r.local && r.remote) emit("resetBranchToRemote", r.name);
      break;
    case "copy-name":
      navigator.clipboard.writeText(r.name).catch(() => {});
      break;
    case "merge-into-current":
      emit("requestMerge", { source: r.name, sourceRemote: !!r.remote && !r.local, target: props.currentBranch });
      break;
    case "rebase-onto-current":
      emit("requestRebase", { source: r.name, sourceRemote: !!r.remote && !r.local, target: props.currentBranch });
      break;
    case "rebase-current-onto-selected":
      emit("requestRebase", { source: props.currentBranch, sourceRemote: false, target: r.name });
      break;
    case "interactive-rebase-current-onto-selected":
      if (commitSha) emit("requestInteractiveRebase", commitSha);
      break;
    case "checkout-and-isolate":
      checkoutAndIsolateRef(r);
      break;
    case "delete-tag":
      emit("deleteTag", r.name);
      break;
    case "checkout-tag":
      if (commitSha) emit("checkout", commitSha);
      break;
  }
}

function onBranchDragStart(event: DragEvent, ref: DisplayRef) {
  if (ref.kind !== "branch") return;
  dragBranch.value = { name: ref.name, remote: !!ref.remote && !ref.local };
  dropTargetBranch.value = null;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("text/plain", ref.name);
  }
}

function onBranchDragEnd() {
  dragBranch.value = null;
  dropTargetBranch.value = null;
}

function canDropOnBranchName(targetBranch: string): boolean {
  const dragged = dragBranch.value;
  if (!dragged) return false;
  return dragged.name !== targetBranch;
}

function setDropEffect(event: DragEvent, canDrop: boolean) {
  if (!event.dataTransfer) return;
  event.dataTransfer.dropEffect = canDrop ? "copy" : "none";
}

function onBranchDragOver(event: DragEvent, ref: DisplayRef) {
  if (ref.kind !== "branch") return;

  const canDrop = canDropOnBranchName(ref.name);
  setDropEffect(event, canDrop);
  if (!canDrop) {
    if (dropTargetBranch.value === ref.name) {
      dropTargetBranch.value = null;
    }
    return;
  }

  event.preventDefault();
  dropTargetBranch.value = ref.name;
}

function onBranchDrop(event: DragEvent, ref: DisplayRef) {
  if (ref.kind !== "branch") return;
  if (!canDropOnBranchName(ref.name)) {
    onBranchDragEnd();
    return;
  }
  event.preventDefault();
  const dragged = dragBranch.value;
  dropTargetBranch.value = null;
  onBranchDragEnd();
  if (!dragged || dragged.name === ref.name) return;
  emit("requestMerge", { source: dragged.name, sourceRemote: dragged.remote, target: ref.name });
}

function preferredDropTarget(commit: CommitInfo): DisplayRef | null {
  const branches = displayRefs(commit).filter((ref) => ref.kind === "branch");
  if (branches.length === 0) return null;
  const localCandidate = branches.find((ref) => ref.local);
  return localCandidate ?? branches[0];
}

function onBranchColumnDragOver(event: DragEvent, commit: CommitInfo) {
  const target = preferredDropTarget(commit);
  if (!target) {
    dropTargetBranch.value = null;
    return;
  }

  const canDrop = canDropOnBranchName(target.name);
  setDropEffect(event, canDrop);
  if (!canDrop) {
    if (dropTargetBranch.value === target.name) {
      dropTargetBranch.value = null;
    }
    return;
  }

  event.preventDefault();
  dropTargetBranch.value = target.name;
}

function onBranchColumnDragLeave(event: DragEvent) {
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (current && related && current.contains(related)) {
    return;
  }
  dropTargetBranch.value = null;
}

function onBranchColumnDrop(event: DragEvent, commit: CommitInfo) {
  const target = preferredDropTarget(commit);
  if (!target || !canDropOnBranchName(target.name)) {
    onBranchDragEnd();
    return;
  }
  event.preventDefault();
  const dragged = dragBranch.value;
  onBranchDragEnd();
  if (!dragged || dragged.name === target.name) return;
  emit("requestMerge", { source: dragged.name, sourceRemote: dragged.remote, target: target.name });
}

function onCommitRowDragOver(event: DragEvent, commit: CommitInfo) {
  if (!dragBranch.value) return;
  onBranchColumnDragOver(event, commit);
}

function onCommitRowDrop(event: DragEvent, commit: CommitInfo) {
  if (!dragBranch.value) return;
  onBranchColumnDrop(event, commit);
}

function onGraphDragOver(event: DragEvent) {
  if (!dragBranch.value) return;
  event.preventDefault();
  const canDrop = !!dropTargetBranch.value && canDropOnBranchName(dropTargetBranch.value);
  setDropEffect(event, canDrop);
}

function onGraphDrop(event: DragEvent) {
  if (!dragBranch.value) return;
  event.preventDefault();
  const dragged = dragBranch.value;
  const targetBranch = dropTargetBranch.value;
  onBranchDragEnd();
  if (!dragged || !targetBranch || dragged.name === targetBranch) return;
  emit("requestMerge", { source: dragged.name, sourceRemote: dragged.remote, target: targetBranch });
}

function ctxHasBranch(): boolean {
  if (!ctxCommit.value) return false;
  return mergedRefs(ctxCommit.value).length > 0;
}

function ctxBranchName(): string {
  if (!ctxCommit.value) return "";
  const refs = mergedRefs(ctxCommit.value);
  return refs.length > 0 ? refs[0].name : "";
}

function ctxBranchRef(): MergedRef | null {
  if (!ctxCommit.value) return null;
  const refs = mergedRefs(ctxCommit.value);
  return refs.length > 0 ? refs[0] : null;
}

function ctxIsHeadCommit(): boolean {
  if (!ctxCommit.value) return false;
  if (props.headSha) return ctxCommit.value.sha === props.headSha;
  const refs = mergedRefs(ctxCommit.value);
  return refs.some(r => r.name === props.currentBranch);
}

const ctxHeadHistoryRelation = computed(() => {
  const target = ctxCommit.value?.sha;
  const head = props.headSha;
  if (!target || !head) return "unknown";
  const bySha = new Map(props.commits.map((commit) => [commit.sha, commit]));
  const pending = [head];
  const seen = new Set<string>();
  let incomplete = false;
  while (pending.length > 0) {
    const sha = pending.pop()!;
    if (sha === target) return "ancestor";
    if (seen.has(sha)) continue;
    seen.add(sha);
    const commit = bySha.get(sha);
    if (!commit) incomplete = true;
    else for (const parent of commit.parent_shas) pending.push(parent);
  }
  return incomplete ? "unknown" : "other";
});

function onWorkingChangesContextMenu(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
  contextMenuScale.value = readContextMenuScale();
  const menuWidth = scaledMenuWidth(300);
  const menuHeight = Math.round(142 * contextMenuScale.value);
  let x = event.clientX;
  let y = event.clientY;
  if (x + menuWidth > window.innerWidth) x = Math.max(8, window.innerWidth - menuWidth - 8);
  if (y + menuHeight > window.innerHeight) y = Math.max(8, window.innerHeight - menuHeight - 8);
  ctxX.value = x;
  ctxY.value = y;
  ctxCommit.value = null;
  ctxWorkingChanges.value = true;
  ctxResetSub.value = false;
  ctxAmendSub.value = false;
  ctxVisible.value = true;
  closeRefCtx();
  closeStashCtx();
}

function onCtx(e: MouseEvent, commit: CommitInfo) {
  e.preventDefault();
  ctxCommit.value = commit;
  contextMenuScale.value = readContextMenuScale();
  const menuWidth = scaledMenuWidth(360);
  const menuMaxHeight = window.innerHeight * 0.8;
  let x = e.clientX;
  let y = e.clientY;
  if (x + menuWidth > window.innerWidth) {
    x = window.innerWidth - menuWidth - 8;
  }
  if (y + menuMaxHeight > window.innerHeight) {
    y = Math.max(8, window.innerHeight - menuMaxHeight - 8);
  }
  ctxX.value = x;
  ctxY.value = y;
  ctxWorkingChanges.value = false;
  ctxResetSub.value = false;
  ctxAmendSub.value = false;
  ctxVisible.value = true;
  closeRefCtx();
  closeStashCtx();
}

function closeCtx() {
  ctxVisible.value = false;
  ctxWorkingChanges.value = false;
  ctxResetSub.value = false;
  ctxAmendSub.value = false;
  closeRefCtx();
  closeStashCtx();
}

function applyShaContextAction(action: string, sha: string): boolean {
  switch (action) {
    case "checkout": emit("checkout", sha); return true;
    case "branch": emit("createBranchAt", sha); return true;
    case "cherry-pick": emit("cherryPick", sha); return true;
    case "interactive-rebase": emit("requestInteractiveRebase", sha); return true;
    case "revert": emit("revert", sha); return true;
    case "reset-soft": emit("resetSoft", sha); return true;
    case "reset-mixed": emit("resetMixed", sha); return true;
    case "reset-hard": emit("resetHard", sha); return true;
    case "tag": emit("createTagAt", sha); return true;
    case "annotated-tag": emit("createAnnotatedTagAt", sha); return true;
    case "time-machine-blame": emit("timeMachineBlame", sha); return true;
    case "pull": emit("pull"); return true;
    case "push": emit("push"); return true;
    case "edit-message": emit("editCommitMessage", sha); return true;
    case "copy-sha":
      navigator.clipboard.writeText(sha).catch(() => {});
      emit("copySha", sha);
      return true;
    default:
      return false;
  }
}

function applyBranchContextAction(action: string, branch: string, sourceRemote = false): boolean {
  switch (action) {
    case "set-upstream": emit("setUpstream", branch, "origin/" + branch); return true;
    case "checkout-branch": emit("checkoutBranch", branch); return true;
    case "rebase-onto-current": emit("requestRebase", { source: branch, sourceRemote, target: props.currentBranch }); return true;
    case "rebase-current-onto-selected": emit("requestRebase", { source: props.currentBranch, sourceRemote: false, target: branch }); return true;
    case "rename-branch": emit("renameBranch", branch); return true;
    case "delete-branch": emit("deleteBranch", branch); return true;
    case "delete-remote-branch": emit("deleteRemoteBranch", branch); return true;
    case "delete-both": emit("deleteBranchAndRemote", branch); return true;
    case "reset-to-remote": emit("resetBranchToRemote", branch); return true;
    case "copy-branch-name":
      navigator.clipboard.writeText(branch).catch(() => {});
      emit("copyBranchName", branch);
      return true;
    default:
      return false;
  }
}

function ctxAction(action: string) {
  if (action === "import-patch" || action === "export-patch") {
    const sha = ctxCommit.value?.sha;
    closeCtx();
    emit("requestPatch", action === "import-patch" ? { kind: "import" } : { kind: "export", sha });
    return;
  }
  if (action === "toggle-amend") {
    const enabled = !props.amendModeActive;
    closeCtx();
    emit("setAmendMode", enabled);
    return;
  }
  if (action === "branch-workflow") {
    closeCtx();
    emit("branchWorkflow");
    return;
  }
  if (!ctxCommit.value) return;
  const sha = ctxCommit.value.sha;
  const branch = ctxBranchName();
  const branchRef = ctxBranchRef();
  closeCtx();

  if (action === "checkout-isolate-branch" && branchRef) {
    checkoutAndIsolateRef({
      kind: "branch",
      key: branchRef.name,
      name: branchRef.name,
      local: branchRef.local,
      remote: branchRef.remote,
    });
    return;
  }

  if (applyShaContextAction(action, sha)) return;
  if (branch) {
    applyBranchContextAction(action, branch, !!branchRef?.remote && !branchRef?.local);
  }
}

function chooseAmend(action: AmendAction) {
  const sha = ctxCommit.value?.sha;
  if (!sha) return;
  closeCtx();
  emit("requestInteractiveAmend", { sha, action });
}

function topRefStyle(commit: CommitInfo, color: string): Record<string, string> {
  const ref = topDisplayRef(commit);
  if (!ref) return {};
  if (ref.kind === 'tag') {
    return { backgroundColor: '#f59e0b2a', color: '#f59e0b', border: '1.5px solid #f59e0b66' };
  }
  if (ref.local && ref.name === props.currentBranch) {
    return { backgroundColor: color + '35', color };
  }
  return { backgroundColor: color + '28', color, border: '1.5px solid ' + color + '55' };
}

const providerIconMarkup = computed(() => providerIconSvg(props.remoteProvider));
const openPullRequestBranchSet = computed(() => {
  const branches = props.openPullRequestBranches || [];
  return new Set(
    branches
      .map((name) => normalizeBranchName(name).toLowerCase())
      .filter((name) => name.length > 0),
  );
});

function showPullRequestRefBadge(ref: DisplayRef | null): boolean {
  if (!ref || ref.kind !== "branch") return false;
  if (props.remoteProvider !== "github" && props.remoteProvider !== "gitlab") return false;

  const normalized = normalizeBranchName(ref.name).toLowerCase();
  if (!normalized) return false;

  return openPullRequestBranchSet.value.has(normalized);
}

function onFocusSearchShortcut() {
  searchInputEl.value?.focus();
  searchInputEl.value?.select();
}

function onFocusSelectedCommitShortcut() {
  const selectedSha = props.selected?.sha;
  if (!selectedSha) {
    return;
  }

  nextTick(() => {
    const el = document.getElementById(`commit-row-${selectedSha}`);
    if (el) {
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  });
}

function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.tagName !== "string") return false;
  const tag = element.tagName.toLowerCase();
  return element.isContentEditable || tag === "input" || tag === "textarea" || tag === "select" || tag === "option";
}

function scrollGraphToTop(behavior: ScrollBehavior = "auto") {
  if (!scrollContainer.value) return;
  scrollContainer.value.scrollTo({ top: 0, behavior: resolveGraphScrollBehavior(behavior) });
}

function scrollGraphToBottom(behavior: ScrollBehavior = "auto") {
  if (!scrollContainer.value) return;
  const target = Math.max(0, scrollContainer.value.scrollHeight - scrollContainer.value.clientHeight);
  scrollContainer.value.scrollTo({ top: target, behavior: resolveGraphScrollBehavior(behavior) });
}

async function waitForCommitGrowth(previousCount: number, timeoutMs = 2400): Promise<boolean> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 90));
    if (props.commits.length > previousCount || !props.hasMore) {
      return props.commits.length > previousCount;
    }
  }
  return props.commits.length > previousCount;
}

async function jumpToEndStep() {
  scrollGraphToBottom("auto");
  if (!props.hasMore || loadingToEnd.value) {
    return;
  }

  loadingToEnd.value = true;
  try {
    const previousCount = props.commits.length;
    emit("loadMore");
    await waitForCommitGrowth(previousCount);
    await nextTick();
    scrollGraphToBottom("auto");
  } finally {
    loadingToEnd.value = false;
  }
}

let branchSeekToken = 0;

function scrollCommitIndexIntoView(idx: number, sha: string) {
  const el = document.getElementById(`commit-row-${sha}`);
  if (el && scrollContainer.value) {
    const top = el.getBoundingClientRect().top - scrollContainer.value.getBoundingClientRect().top + scrollContainer.value.scrollTop;
    const desired = Math.max(0, top - scrollContainer.value.clientHeight / 2);
    scrollContainer.value.scrollTo({ top: desired, behavior: "smooth" });
    return;
  }

  if (scrollContainer.value) {
    const wc = scrollContainer.value;
    const desired = Math.max(0, (idx * rowHeight.value) - (wc.clientHeight / 2));
    wc.scrollTo({ top: desired, behavior: "smooth" });
  }
}

async function seekBranchSelection(sha: string, direction: "down" | "up") {
  if (direction !== "down" || !props.hasMore) return;
  const token = ++branchSeekToken;
  const before = props.commits.length;
  emit("loadMore");
  const grew = await waitForCommitGrowth(before);
  if (token !== branchSeekToken || !grew) return;
  await nextTick();
  if (token !== branchSeekToken || props.selected?.sha !== sha) return;
  const idx = props.commits.findIndex((commit) => commit.sha === sha);
  if (idx < 0) return;
  const nextIdx = moveGraphSelectionByBranch(idx, "down");
  if (nextIdx === null) return;
  const target = props.commits[nextIdx];
  if (!target) return;
  emit("select", { commit: target, additive: false });
  nextTick(() => scrollCommitIndexIntoView(nextIdx, target.sha));
}

function moveGraphSelectionByBranch(idx: number, direction: "up" | "down"): number | null {
  const node = graph.value.nodes[idx];
  if (!node) return null;

  if (direction === "down") {
    // Follow the visual branch downward (to older commits/parents) on the same lane.
    const edges = graph.value.edges
      .filter((edge) => edge.fromIndex === idx && edge.toLane === node.lane)
      .sort((a, b) => {
        const aSame = a.fromLane === node.lane ? 0 : 1;
        const bSame = b.fromLane === node.lane ? 0 : 1;
        return aSame - bSame || a.toIndex - b.toIndex;
      });
    return edges[0]?.toIndex ?? null;
  }

  // Follow the visual branch upward (to newer commits/children) on the same lane.
  const edges = graph.value.edges
    .filter((edge) => edge.toIndex === idx && edge.toLane === node.lane)
    .sort((a, b) => {
      const aSame = a.fromLane === node.lane ? 0 : 1;
      const bSame = b.fromLane === node.lane ? 0 : 1;
      return aSame - bSame || b.fromIndex - a.fromIndex;
    });
  return edges[0]?.fromIndex ?? null;
}

function handleGraphSelectionArrowKey(event: KeyboardEvent): boolean {
  if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
    return false;
  }

  const commits = props.commits || [];
  if (!commits.length) {
    return true;
  }

  event.preventDefault();

  const direction = event.key === "ArrowDown" ? "down" : "up";
  const currentSha = props.selected?.sha || null;
  let idx = commits.findIndex((commit) => commit.sha === currentSha);
  if (idx === -1) {
    idx = direction === "down" ? 0 : commits.length - 1;
  } else if (event.ctrlKey || event.metaKey) {
    const branchIdx = moveGraphSelectionByBranch(idx, direction);
    if (branchIdx === null) {
      void seekBranchSelection(commits[idx].sha, direction);
      return true;
    }
    idx = branchIdx;
  } else if (direction === "down") {
    idx = Math.min(commits.length - 1, idx + 1);
  } else {
    idx = Math.max(0, idx - 1);
  }

  const target = commits[idx];
  if (!target) {
    return true;
  }

  emit("select", { commit: target, additive: false });

  nextTick(() => scrollCommitIndexIntoView(idx, target.sha));

  return true;
}

function onGlobalGraphKeyDown(event: KeyboardEvent) {
  if (isEditableTarget(event.target)) {
    return;
  }

  if (showGraphSettings.value || ctxVisible.value || refCtxVisible.value || stashCtxVisible.value) {
    return;
  }

  if (event.key === "Home") {
    event.preventDefault();
    scrollGraphToTop("auto");
    return;
  }

  if (event.key === "End") {
    event.preventDefault();
    void jumpToEndStep();
  }

  if (handleGraphSelectionArrowKey(event)) {
    return;
  }
}

watch(() => props.searchQuery ?? "", (query) => {
  if (searchInput.value !== query) {
    searchInput.value = query;
  }

  if (!query) {
    searchNavIndex.value = 0;
    pendingSearchSha.value = null;
  }
}, { immediate: true });

watch(() => props.searchResults, (results) => {
  if (!props.searchQuery?.trim() || !results || results.length === 0) {
    searchNavIndex.value = 0;
    return;
  }
  focusSearchResultAt(0, "auto");
});

watch(() => activeCommits.value.length, () => {
  if (pendingRepoScrollTop.value !== null) {
    void nextTick(syncGraphViewport);
  }

  if (!pendingSearchSha.value) return;
  if (selectSearchCommit(pendingSearchSha.value)) {
    pendingSearchSha.value = null;
  }
});

watch(() => props.repoPath, () => {
  graphPanX.value = 0;
  queueRepoScrollRestore();
  void nextTick(syncGraphViewport);
}, { immediate: true });

watch(scrollContainer, (el, previous) => {
  if (previous) viewportObserver?.unobserve(previous);
  if (el) viewportObserver?.observe(el);
  syncGraphViewport();
}, { flush: "post" });

watch(graphColumnVisibility, (value) => {
  try {
    localStorage.setItem(GRAPH_COLUMN_STORAGE_KEY, JSON.stringify(value));
  } catch {}
}, { deep: true });

watch(graphLaneWidth, (value) => {
  try {
    localStorage.setItem(GRAPH_LANE_WIDTH_STORAGE_KEY, String(value));
  } catch {}
});

watch(graphBranchWidth, (value) => {
  try {
    localStorage.setItem(GRAPH_BRANCH_WIDTH_STORAGE_KEY, String(value));
  } catch {}
});

watch(graphViewportWidthPref, (value) => {
  try {
    localStorage.setItem(GRAPH_VIEWPORT_WIDTH_STORAGE_KEY, String(value));
  } catch {}
});

watch(isolateCurrentBranch, (value) => {
  localStorage.setItem(GRAPH_ISOLATE_STORAGE_KEY, String(value));
});

watch(isolatedBranchName, (value) => {
  localStorage.setItem(GRAPH_ISOLATE_BRANCH_STORAGE_KEY, value);
});

watch([isolateCurrentBranch, isolatedBranchName, () => props.repoPath], broadcastIsolationState);

function onDocClick() { closeCtx(); }
onMounted(() => {
  try {
    const savedColumns = localStorage.getItem(GRAPH_COLUMN_STORAGE_KEY);
    if (savedColumns) {
      const parsed = JSON.parse(savedColumns) as Partial<Record<GraphOptionalColumn, boolean>>;
      graphColumnVisibility.value = {
        graph: parsed.graph ?? defaultGraphColumnVisibility.graph,
        message: parsed.message ?? defaultGraphColumnVisibility.message,
        author: parsed.author ?? defaultGraphColumnVisibility.author,
        authorEmail: parsed.authorEmail ?? defaultGraphColumnVisibility.authorEmail,
        sha: parsed.sha ?? defaultGraphColumnVisibility.sha,
        timeAgo: parsed.timeAgo ?? defaultGraphColumnVisibility.timeAgo,
        date: parsed.date ?? defaultGraphColumnVisibility.date,
        parents: parsed.parents ?? defaultGraphColumnVisibility.parents,
        refs: parsed.refs ?? defaultGraphColumnVisibility.refs,
      };
    }
  } catch {}

  const savedLaneWidth = Number(localStorage.getItem(GRAPH_LANE_WIDTH_STORAGE_KEY));
  if (Number.isFinite(savedLaneWidth) && savedLaneWidth >= 14) {
    graphLaneWidth.value = Math.min(36, Math.round(savedLaneWidth));
  }

  const savedBranchWidth = Number(localStorage.getItem(GRAPH_BRANCH_WIDTH_STORAGE_KEY));
  if (Number.isFinite(savedBranchWidth) && savedBranchWidth > 0) {
    graphBranchWidth.value = clampResize(Math.round(savedBranchWidth), BRANCH_COL, BRANCH_COL_MAX);
  }

  const savedViewportWidth = Number(localStorage.getItem(GRAPH_VIEWPORT_WIDTH_STORAGE_KEY));
  if (Number.isFinite(savedViewportWidth) && savedViewportWidth > 0) {
    graphViewportWidthPref.value = clampResize(
      Math.round(savedViewportWidth),
      1,
      GRAPH_VIEWPORT_EXPANDED_MAX_WIDTH,
    );
  }

  const savedIsolate = localStorage.getItem(GRAPH_ISOLATE_STORAGE_KEY);
  if (savedIsolate !== null) {
    isolateCurrentBranch.value = savedIsolate === "true";
  }

  const savedIsolateBranch = localStorage.getItem(GRAPH_ISOLATE_BRANCH_STORAGE_KEY);
  if (savedIsolateBranch) {
    isolatedBranchName.value = normalizeBranchName(savedIsolateBranch);
  }

  document.addEventListener("click", onDocClick);
  document.addEventListener("keydown", onGlobalGraphKeyDown);
  globalThis.addEventListener("gitswamp-focus-commit-search", onFocusSearchShortcut as EventListener);
  globalThis.addEventListener("gitswamp-focus-selected-commit", onFocusSelectedCommitShortcut as EventListener);
  globalThis.addEventListener("gitswamp-focus-head-commit", onFocusHeadCommit as EventListener);
  globalThis.addEventListener("gitswamp-exit-graph-isolation", onExitGraphIsolation as EventListener);
  globalThis.addEventListener("resize", updateCompactWorkingLabel);
  window.addEventListener("focus", scheduleSettledGraphRepaint);
  window.addEventListener("pageshow", scheduleSettledGraphRepaint);
  document.addEventListener("visibilitychange", scheduleSettledGraphRepaint);
  void listenForNativeWindowRepaints();
  if (typeof ResizeObserver !== "undefined") {
    viewportObserver = new ResizeObserver(syncGraphViewport);
    if (scrollContainer.value) viewportObserver.observe(scrollContainer.value);
  }
  updateCompactWorkingLabel();
  broadcastIsolationState();
  syncGraphViewport();
});
onUnmounted(() => {
  viewportObserver?.disconnect();
  graphUnmounted = true;
  if (repaintFrame !== null) cancelAnimationFrame(repaintFrame);
  if (settleRepaintTimer) clearTimeout(settleRepaintTimer);
  nativeWindowUnlisteners.forEach(unlisten => unlisten());
  nativeWindowUnlisteners = [];
  window.removeEventListener("focus", scheduleSettledGraphRepaint);
  window.removeEventListener("pageshow", scheduleSettledGraphRepaint);
  document.removeEventListener("visibilitychange", scheduleSettledGraphRepaint);
  if (scrollPersistTimer) {
    clearTimeout(scrollPersistTimer);
    scrollPersistTimer = null;
  }
  persistGraphScrollTop(scrollTop.value);
  document.removeEventListener("click", onDocClick);
  document.removeEventListener("keydown", onGlobalGraphKeyDown);
  globalThis.removeEventListener("gitswamp-focus-commit-search", onFocusSearchShortcut as EventListener);
  globalThis.removeEventListener("gitswamp-focus-selected-commit", onFocusSelectedCommitShortcut as EventListener);
  globalThis.removeEventListener("gitswamp-focus-head-commit", onFocusHeadCommit as EventListener);
  globalThis.removeEventListener("gitswamp-exit-graph-isolation", onExitGraphIsolation as EventListener);
  globalThis.removeEventListener("resize", updateCompactWorkingLabel);
  globalThis.dispatchEvent(new CustomEvent("gitswamp-graph-isolation-changed", {
    detail: { repoPath: props.repoPath, active: false, branch: "" },
  }));
});
</script>

<template>
  <div
    class="flex-1 bg-[var(--background)] flex flex-col overflow-hidden min-w-0 select-none"
    @dragover.prevent="onGraphDragOver"
    @drop.prevent="onGraphDrop"
  >
    <div class="flex-shrink-0 border-b border-[var(--border)] bg-[var(--background)]/95 backdrop-blur-sm z-10">
      <div class="px-3 py-1.5 flex items-center gap-2">
        <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5 text-[var(--muted-foreground)] flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
        <input
          ref="searchInputEl"
          v-model="searchInput"
          @input="onSearch"
          placeholder="Search commits, authors, co-authors, SHA..."
          class="flex-1 bg-transparent text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none select-text"
        />
        <button v-if="searchInput" @click="clearSearch" class="p-0.5 rounded hover:bg-[var(--secondary)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors">
          <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
        <button
          v-if="!isSearchActive"
          class="ml-1 px-1.5 py-0.5 rounded border border-[var(--border)] hover:bg-[var(--secondary)] text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
          :disabled="!headSha"
          title="Jump to current HEAD commit"
          @click="emit('focusHead')"
        >
          Head
        </button>
        <button
          v-if="!isSearchActive"
          class="px-1.5 py-0.5 rounded border border-[var(--border)] hover:bg-[var(--secondary)] text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
          title="Jump to top (Home)"
          @click="scrollGraphToTop('auto')"
        >
          Home
        </button>
        <button
          v-if="!isSearchActive"
          class="ml-1 mr-2 p-1 rounded hover:bg-[var(--secondary)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
          title="Graph columns settings"
          @click="showGraphSettings = true"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 2v2" />
            <path d="M12 20v2" />
            <path d="m4.93 4.93 1.41 1.41" />
            <path d="m17.66 17.66 1.41 1.41" />
            <path d="M2 12h2" />
            <path d="M20 12h2" />
            <path d="m6.34 17.66-1.41 1.41" />
            <path d="m19.07 4.93-1.41 1.41" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
        <div v-if="searchQuery" class="flex items-center gap-1">
          <button
            class="p-0.5 rounded hover:bg-[var(--secondary)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            :disabled="searchResultCount === 0"
            title="Previous match"
            @click="navigateSearch(-1)"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>
          </button>
          <button
            class="p-0.5 rounded hover:bg-[var(--secondary)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            :disabled="searchResultCount === 0"
            title="Next match"
            @click="navigateSearch(1)"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
          <span class="text-[10px] text-[var(--muted-foreground)] min-w-[4.25rem] text-right">
            {{ searchResultCount === 0 ? '0 results' : (searchNavIndex + 1) + '/' + searchResultCount }}
          </span>
        </div>
        <button
          v-if="isSearchActive"
          class="ml-2 px-1.5 py-0.5 rounded border border-[var(--border)] hover:bg-[var(--secondary)] text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
          :disabled="!headSha"
          title="Jump to current HEAD commit"
          @click="emit('focusHead')"
        >
          Head
        </button>
        <button
          v-if="isSearchActive"
          class="px-1.5 py-0.5 rounded border border-[var(--border)] hover:bg-[var(--secondary)] text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
          title="Jump to top (Home)"
          @click="scrollGraphToTop('auto')"
        >
          Home
        </button>
        <button
          v-if="isSearchActive"
          class="ml-auto mr-2 p-1 rounded hover:bg-[var(--secondary)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition-colors"
          title="Graph columns settings"
          @click="showGraphSettings = true"
        >
          <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 2v2" />
            <path d="M12 20v2" />
            <path d="m4.93 4.93 1.41 1.41" />
            <path d="m17.66 17.66 1.41 1.41" />
            <path d="M2 12h2" />
            <path d="M20 12h2" />
            <path d="m6.34 17.66-1.41 1.41" />
            <path d="m19.07 4.93-1.41 1.41" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        </button>
      </div>
      <div class="flex items-center py-0.5 text-[9px] text-[var(--muted-foreground)] uppercase tracking-wider font-medium border-t border-[var(--border)]">
        <div class="relative flex-shrink-0 px-2 text-right" :style="{ width: graphBranchWidth + 'px' }">
          Branch / Tag
          <span
            class="graph-column-resize"
            title="Drag to resize the Branch / Tag column"
            @pointerdown="beginGraphResize('branch', $event)"
          />
        </div>
        <div
          v-if="showGraphColumn"
          class="relative flex-shrink-0 text-center"
          :style="{ width: graphViewportWidth + 'px' }"
          :title="graphHasOverflow ? 'Shift + scroll to pan the graph' : undefined"
          @wheel="onGraphWheel"
        >
          Graph
          <span
            v-if="graphViewportCanResize"
            class="graph-width-resize"
            title="Drag to resize the graph width"
            @pointerdown="beginGraphResize('graph', $event)"
          />
        </div>
        <div v-if="showMessageColumn" class="flex-1 px-3">Commit Message</div>
        <div v-if="showAuthorColumn" class="flex-shrink-0 px-1" :style="{ width: AUTHOR_COL + 'px' }">Author</div>
        <div v-if="showAuthorEmailColumn" class="flex-shrink-0 px-1" :style="{ width: EMAIL_COL + 'px' }">Email</div>
        <div v-if="showShaColumn" class="flex-shrink-0 px-1" :style="{ width: SHA_COL + 'px' }">SHA</div>
        <div v-if="showTimeAgoColumn" class="flex-shrink-0 px-1" :style="{ width: TIME_AGO_COL + 'px' }">Time</div>
        <div v-if="showDateColumn" class="flex-shrink-0 px-1" :style="{ width: DATE_COL + 'px' }">Date</div>
        <div v-if="showParentsColumn" class="flex-shrink-0 px-1" :style="{ width: PARENTS_COL + 'px' }">Parents</div>
        <div v-if="showRefsColumn" class="flex-shrink-0 px-1" :style="{ width: REFS_COL + 'px' }">Refs</div>
      </div>
    </div>

    <div v-if="!activeCommits.length && !hasWorkingChanges" class="flex-1 flex items-center justify-center text-sm text-[var(--muted-foreground)]">
      <div v-if="props.commitWaveLoading" class="text-xs text-[var(--muted-foreground)]">Loading commits...</div>
      <template v-else>
        No commits to display
      </template>
    </div>

    <div v-else ref="scrollContainer" class="commit-scroll flex-1 overflow-y-auto min-h-0" @scroll="onScroll">
      <div class="relative" :style="{ height: totalH + 'px' }">
        <div class="absolute inset-0 overflow-hidden pointer-events-none">
        <svg
          v-if="showGraphColumn"
          :key="svgPaintVersion"
          data-commit-graph-lanes
          class="absolute pointer-events-none"
          :style="{ left: (graphBranchWidth - graphPanX) + 'px', top: svgViewport.top + 'px', width: graphWidth + 'px', height: svgViewport.height + 'px' }"
          :viewBox="`0 ${svgViewport.top} ${graphWidth} ${svgViewport.height}`"
        >
          <path
            v-if="hasWorkingChanges && graph.nodes.length > 0"
            :d="wcEdge()"
            stroke="#8b5cf6" stroke-width="2" fill="none" opacity="0.4"
            stroke-dasharray="4 3" stroke-linecap="round"
          />
          <path
            v-if="hasConflicts && graph.nodes.length > 0"
            :d="conflictEdge()"
            stroke="#ef4444" stroke-width="2" fill="none" opacity="0.55"
            stroke-dasharray="5 3" stroke-linecap="round"
          />
          <path
            v-if="hasConflicts && hasWorkingChanges"
            :d="conflictSpineEdge()"
            stroke="#ef4444" stroke-width="2" fill="none" opacity="0.55"
            stroke-dasharray="5 3" stroke-linecap="round"
          />
          <path
            v-for="(edge, i) in visibleEdges"
            :key="'e' + edge.fromIndex + '-' + edge.toIndex + '-' + i"
            :d="ep(edge)"
            :stroke="edge.color"
            stroke-width="2" fill="none" opacity="0.7"
            stroke-linecap="round" stroke-linejoin="round"
          />
          <path
            v-for="(edge, i) in visibleContinuations"
            :key="'c' + edge.fromIndex + '-' + edge.toLane + '-' + i"
            :d="continuationPath(edge)"
            :stroke="edge.color"
            stroke-width="2" fill="none" opacity="0.55"
            stroke-linecap="round" stroke-linejoin="round"
          />
          <rect
            v-if="hasWorkingChanges"
            :x="wcLaneX() - 7" :y="rowHeight / 2 - 7"
            width="14" height="14" rx="2"
            fill="rgba(139, 92, 246, 0.14)"
            stroke="#8b5cf6"
            stroke-width="1.8"
            stroke-dasharray="4 3"
            class="working-node"
          />
          <rect
            v-if="hasConflicts"
            :x="wcLaneX() + 15"
            :y="((hasWorkingChanges ? 1 : 0) * rowHeight) + rowHeight / 2 - 7"
            width="14" height="14" rx="2"
            fill="rgba(239, 68, 68, 0.18)"
            stroke="#ef4444"
            stroke-width="1.8"
            stroke-dasharray="3 2"
          />
          <g
            v-for="item in visibleNodes"
            :key="'n' + item.node.commit.sha"
            v-html="isMergeCommit(item.node.commit) ? mergeDotSvg(lx(item.node.lane), ry(item.idx), item.node.color, item.idx) : avatarSvg(item.node.commit.author_name, item.node.commit.author_email, lx(item.node.lane), ry(item.idx), NODE_RADIUS, item.node.color)"
            class="node-pop"
          />

        </svg>
        </div>

        <template v-if="showGraphColumn && graphHasOverflow">
          <div
            class="absolute inset-y-0 pointer-events-none"
            :style="{ left: '0px', width: graphBranchWidth + 'px', background: 'var(--background)' }"
          />
          <div
            class="absolute inset-y-0 pointer-events-none"
            :style="{ left: (graphBranchWidth + graphViewportWidth) + 'px', right: '0px', background: 'var(--background)' }"
          />
        </template>

        <div
          v-if="showGraphColumn && graphHasOverflow && graphCanPanLeft"
          class="absolute inset-y-0 pointer-events-none"
          :style="{
            left: graphBranchWidth + 'px',
            width: '24px',
            background: 'linear-gradient(to right, var(--background) 0%, transparent 100%)',
          }"
        />
        <div
          v-if="showGraphColumn && graphHasOverflow && graphCanPanRight"
          class="absolute inset-y-0 pointer-events-none"
          :style="{
            left: (graphBranchWidth + graphViewportWidth - 24) + 'px',
            width: '24px',
            background: 'linear-gradient(to right, transparent 0%, var(--background) 100%)',
          }"
        />

        <div
          v-if="hasWorkingChanges"
          class="absolute left-0 right-0 flex items-center cursor-pointer transition-colors"
          :class="!hasCommitSelection ? 'bg-[var(--primary)]/10' : 'hover:bg-[var(--secondary)]'"
          :style="{ top: '0px', height: rowHeight + 'px' }"
          @click="emit('selectWorkingChanges')"
          @contextmenu="onWorkingChangesContextMenu"
        >
          <div class="flex-shrink-0 min-w-0 px-2" :style="{ width: graphBranchWidth + 'px' }">
            <span v-if="!showMessageColumn" class="block truncate text-[9px] font-semibold text-[var(--primary)]">{{ workingChangesBadgeLabel }}</span>
          </div>
          <div v-if="showGraphColumn" class="flex-shrink-0" :style="{ width: graphViewportWidth + 'px' }" @wheel="onGraphWheel" />
          <div v-if="showMessageColumn" class="flex-1 flex items-center px-3 min-w-0">
            <span class="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[var(--primary)]/20 text-[var(--primary)] border border-[var(--primary)]/30 whitespace-nowrap">
              {{ workingChangesBadgeLabel }}
            </span>
          </div>
          <div v-if="showAuthorColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: AUTHOR_COL + 'px' }">—</div>
          <div v-if="showAuthorEmailColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: EMAIL_COL + 'px' }">—</div>
          <div v-if="showShaColumn" class="flex-shrink-0 text-[9px] font-mono text-[var(--muted-foreground)] px-1" :style="{ width: SHA_COL + 'px' }">—</div>
          <div v-if="showTimeAgoColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: TIME_AGO_COL + 'px' }">—</div>
          <div v-if="showDateColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: DATE_COL + 'px' }">—</div>
          <div v-if="showParentsColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: PARENTS_COL + 'px' }">—</div>
          <div v-if="showRefsColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: REFS_COL + 'px' }">—</div>
        </div>

        <div
          v-if="hasConflicts"
          class="absolute left-0 right-0 flex items-center cursor-pointer transition-colors"
          :class="!hasCommitSelection ? 'bg-[#ef4444]/10' : 'hover:bg-[var(--secondary)]'"
          :style="{ top: ((hasWorkingChanges ? 1 : 0) * rowHeight) + 'px', height: rowHeight + 'px' }"
          @click="emit('selectConflicts')"
        >
          <div class="flex-shrink-0 min-w-0 px-2" :style="{ width: graphBranchWidth + 'px' }">
            <span v-if="!showMessageColumn" class="block truncate text-[9px] font-semibold text-[#ef4444]">● Conflicts</span>
          </div>
          <div v-if="showGraphColumn" class="flex-shrink-0" :style="{ width: graphViewportWidth + 'px' }" @wheel="onGraphWheel" />
          <div v-if="showMessageColumn" class="flex-1 flex items-center px-3 min-w-0">
            <span class="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-[#ef4444]/15 text-[#ef4444] border border-[#ef4444]/35">
              ● Conflicts
            </span>
          </div>
          <div v-if="showAuthorColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: AUTHOR_COL + 'px' }">—</div>
          <div v-if="showAuthorEmailColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: EMAIL_COL + 'px' }">—</div>
          <div v-if="showShaColumn" class="flex-shrink-0 text-[9px] font-mono text-[var(--muted-foreground)] px-1" :style="{ width: SHA_COL + 'px' }">—</div>
          <div v-if="showTimeAgoColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: TIME_AGO_COL + 'px' }">—</div>
          <div v-if="showDateColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: DATE_COL + 'px' }">—</div>
          <div v-if="showParentsColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: PARENTS_COL + 'px' }">—</div>
          <div v-if="showRefsColumn" class="flex-shrink-0 text-[10px] text-[var(--muted-foreground)] px-1" :style="{ width: REFS_COL + 'px' }">—</div>
        </div>

        <div
          v-for="item in visibleNodes"
          :key="item.node.commit.sha"
          :id="`commit-row-${item.node.commit.sha}`"
          class="absolute left-0 right-0 flex items-center cursor-pointer transition-colors graph-row"
          :class="[
            isSearchMatch(item.node.commit.sha) ? 'search-hit-row hover:bg-[var(--primary)]/10' : 'hover:bg-[var(--secondary)]',
            isCommitSelected(item.node.commit.sha)
              ? (hasMultiCommitSelection ? 'selected-commit-row--multi' : 'selected-commit-row')
              : '',
          ]"
          :style="commitRowStyle(item.idx)"
          @click="onCommitClick($event, item.node.commit)"
          @contextmenu="onCtx($event, item.node.commit)"
          @dragover.prevent="onCommitRowDragOver($event, item.node.commit)"
          @drop.prevent="onCommitRowDrop($event, item.node.commit)"
        >
          <div
            class="flex-shrink-0 flex items-center justify-start gap-0.5 px-1 relative"
            :class="{
              'branch-drop-zone': !!dragBranch && !!preferredDropTarget(item.node.commit),
              'branch-drop-target': dropTargetBranch === preferredDropTarget(item.node.commit)?.name,
            }"
            :style="{ width: graphBranchWidth + 'px' }"
            @mouseenter="hoveredRefRow = item.idx"
            @mouseleave="hoveredRefRow = null; hoveredStashRow = null"
            @dragover.stop.prevent="onBranchColumnDragOver($event, item.node.commit)"
            @dragleave.stop="onBranchColumnDragLeave($event)"
            @drop.stop.prevent="onBranchColumnDrop($event, item.node.commit)"
          >
            <span
              v-if="branchHintFor(item.node.commit)"
              class="selected-branch-hint min-w-0 flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-semibold truncate max-w-[110px] select-none"
              :class="{ 'branch-hover-hint': isHoverBranchHint(item.node.commit) }"
              :style="selectedBranchHintStyle(item.node.color)"
              :title="'Branch: ' + (branchHintFor(item.node.commit)?.name ?? '')"
            >
              <svg class="w-2.5 h-2.5 flex-shrink-0" viewBox="0 0 16 16" fill="currentColor"><rect x="2" y="4" width="12" height="8" rx="1.5" /><rect x="4" y="12" width="8" height="1.5" rx="0.5" opacity="0.6"/><rect x="6" y="13.5" width="4" height="1" rx="0.5" opacity="0.4"/></svg>
              <span class="truncate">{{ branchHintFor(item.node.commit)?.name }}</span>
            </span>

            <template v-if="topDisplayRef(item.node.commit)">
              <span
                class="flex-shrink-0 flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-semibold truncate max-w-[110px] shadow-sm"
                :class="{
                  'branch-draggable': topDisplayRef(item.node.commit)?.kind === 'branch',
                  'branch-dragging': topDisplayRef(item.node.commit)?.kind === 'branch' && dragBranch?.name === topDisplayRef(item.node.commit)?.name,
                  'selected-branch-badge': isSelectedBranchBadge(item.node.commit),
                  'hover-branch-badge': topDisplayRef(item.node.commit)?.kind === 'branch' && !isCommitSelected(item.node.commit.sha),
                  'current-branch-badge': topDisplayRef(item.node.commit)?.kind === 'branch'
                    && topDisplayRef(item.node.commit)?.local
                    && topDisplayRef(item.node.commit)?.name === currentBranch
                }"
                :style="topRefStyle(item.node.commit, item.node.color)"
                :title="topDisplayRef(item.node.commit)?.name || ''"
                :draggable="topDisplayRef(item.node.commit)?.kind === 'branch'"
                @dblclick.stop="onRefDblClick(topDisplayRef(item.node.commit)!, item.node.commit)"
                @dragstart.stop="onBranchDragStart($event, topDisplayRef(item.node.commit)!)"
                @dragend.stop="onBranchDragEnd"
                @dragover.stop.prevent="onBranchDragOver($event, topDisplayRef(item.node.commit)!)"
                @drop.stop.prevent="onBranchDrop($event, topDisplayRef(item.node.commit)!)"
                @contextmenu.stop.prevent="onRefContextMenu($event, topDisplayRef(item.node.commit)!, item.node.commit)"
              >
                <svg v-if="topDisplayRef(item.node.commit)?.kind === 'branch' && topDisplayRef(item.node.commit)?.local" class="w-2.5 h-2.5 flex-shrink-0 opacity-70" viewBox="0 0 16 16" fill="currentColor"><rect x="2" y="4" width="12" height="8" rx="1.5" /><rect x="4" y="12" width="8" height="1.5" rx="0.5" opacity="0.6"/><rect x="6" y="13.5" width="4" height="1" rx="0.5" opacity="0.4"/></svg>
                <span v-if="topDisplayRef(item.node.commit)?.kind === 'branch' && topDisplayRef(item.node.commit)?.remote" v-html="providerIconMarkup" />
                <svg
                  v-if="showPullRequestRefBadge(topDisplayRef(item.node.commit))"
                  class="w-2.5 h-2.5 flex-shrink-0 opacity-85"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <circle cx="4" cy="3" r="1.5" />
                  <circle cx="12" cy="13" r="1.5" />
                  <circle cx="12" cy="3" r="1.5" />
                  <path d="M4 4.5v6a3 3 0 0 0 3 3h3.5" />
                  <path d="M10.5 3H6.5" />
                </svg>
                <svg v-if="topDisplayRef(item.node.commit)?.kind === 'tag'" class="w-2.5 h-2.5 flex-shrink-0 opacity-80" viewBox="0 0 16 16" fill="currentColor"><path d="M2 8.2V3.5C2 2.7 2.7 2 3.5 2h4.7c.4 0 .8.2 1.1.4l4.3 4.3c.6.6.6 1.6 0 2.1l-4.9 4.9c-.6.6-1.6.6-2.1 0L2.4 9.3C2.1 9 2 8.6 2 8.2zm4.2-3.5a1.2 1.2 0 100 2.4 1.2 1.2 0 000-2.4z"/></svg>
                <span class="truncate">{{ topDisplayRef(item.node.commit)?.name }}</span>
              </span>
              <span
                v-if="extraDisplayRefCount(item.node.commit) > 0"
                class="flex-shrink-0 px-1 py-0.5 rounded-full text-[8px] font-bold shadow-sm cursor-pointer hover:scale-110 transition-transform"
                :style="{ backgroundColor: item.node.color + '30', color: item.node.color, border: '1px solid ' + item.node.color + '55' }"
              >+{{ extraDisplayRefCount(item.node.commit) }}</span>
            </template>

            <template v-if="stashesAtCommit(item.idx).length > 0">
              <span
                class="stash-badge flex-shrink-0 flex items-center gap-1 px-1.5 py-0.5 rounded-md cursor-default select-none"
                :class="{ 'stash-compact': topDisplayRef(item.node.commit) !== null }"
                :title="stashesAtCommit(item.idx).map(s => 'stash@{' + s.index + '}: ' + (s.message || '')).join('\n')"
                @contextmenu.stop.prevent="onStashBadgeContextMenu($event, stashesAtCommit(item.idx))"
              >
                <svg class="w-3 h-3 flex-shrink-0" viewBox="0 0 14 14" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <rect x="1" y="5" width="12" height="8" rx="1.5" fill="rgba(245,158,11,0.25)" stroke="#f59e0b" stroke-width="1.2"/>
                  <rect x="1" y="2" width="12" height="3.5" rx="1.2" fill="rgba(245,158,11,0.40)" stroke="#f59e0b" stroke-width="1.2"/>
                  <rect x="4.5" y="1" width="5" height="2" rx="0.8" fill="rgba(245,158,11,0.55)" stroke="#f59e0b" stroke-width="1"/>
                  <line x1="3.5" y1="9" x2="10.5" y2="9" stroke="#f59e0b" stroke-width="1" opacity="0.6"/>
                </svg>
                <span v-if="!topDisplayRef(item.node.commit)" class="text-[9px] font-semibold truncate max-w-[75px]" style="color:#f59e0b;">
                  {{ stashesAtCommit(item.idx).length > 1
                    ? stashesAtCommit(item.idx).length + '×'
                    : (stashesAtCommit(item.idx)[0].message || 'stash') }}
                </span>
                <span v-else-if="stashesAtCommit(item.idx).length > 1" class="text-[9px] font-semibold" style="color:#f59e0b;">
                  {{ stashesAtCommit(item.idx).length }}
                </span>
              </span>
            </template>

            <div
              v-if="hoveredRefRow === item.idx && displayRefs(item.node.commit).length > 1"
              class="absolute left-0 top-full z-50 min-w-[150px] bg-[var(--popover)] border border-[var(--border)] rounded-lg shadow-2xl py-1"
            >
              <div class="px-2 py-0.5 text-[8px] text-[var(--muted-foreground)] border-b border-[var(--border)] mb-0.5 uppercase tracking-wider">
                double-click to checkout
              </div>
              <button
                v-for="mr in displayRefs(item.node.commit)"
                :key="mr.key"
                class="w-full text-left px-2 py-1.5 text-[9px] hover:bg-[var(--primary)]/15 transition-colors truncate flex items-center gap-1.5 group"
                :class="{
                  'font-bold': mr.kind === 'branch' && mr.local && mr.name === currentBranch,
                  'branch-draggable': mr.kind === 'branch',
                  'branch-dragging': mr.kind === 'branch' && dragBranch?.name === mr.name,
                }"
                :style="mr.kind === 'tag' ? { color: '#f59e0b' } : { color: item.node.color }"
                :draggable="mr.kind === 'branch'"
                @dblclick.stop="onRefDblClick(mr, item.node.commit)"
                @dragstart.stop="onBranchDragStart($event, mr)"
                @dragend.stop="onBranchDragEnd"
                @dragover.stop.prevent="onBranchDragOver($event, mr)"
                @drop.stop.prevent="onBranchDrop($event, mr)"
                @contextmenu.stop.prevent="onRefContextMenu($event, mr, item.node.commit)"
              >
                <svg v-if="mr.kind === 'branch' && mr.local" class="w-2.5 h-2.5 flex-shrink-0 opacity-60" viewBox="0 0 16 16" fill="currentColor"><rect x="2" y="4" width="12" height="8" rx="1.5"/></svg>
                <span v-if="mr.kind === 'branch' && mr.remote" v-html="providerIconMarkup" />
                <svg
                  v-if="showPullRequestRefBadge(mr)"
                  class="w-2.5 h-2.5 flex-shrink-0 opacity-80"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <circle cx="4" cy="3" r="1.5" />
                  <circle cx="12" cy="13" r="1.5" />
                  <circle cx="12" cy="3" r="1.5" />
                  <path d="M4 4.5v6a3 3 0 0 0 3 3h3.5" />
                  <path d="M10.5 3H6.5" />
                </svg>
                <svg v-if="mr.kind === 'tag'" class="w-2.5 h-2.5 flex-shrink-0 opacity-80" viewBox="0 0 16 16" fill="currentColor"><path d="M2 8.2V3.5C2 2.7 2.7 2 3.5 2h4.7c.4 0 .8.2 1.1.4l4.3 4.3c.6.6.6 1.6 0 2.1l-4.9 4.9c-.6.6-1.6.6-2.1 0L2.4 9.3C2.1 9 2 8.6 2 8.2zm4.2-3.5a1.2 1.2 0 100 2.4 1.2 1.2 0 000-2.4z"/></svg>
                <span class="truncate flex-1">{{ mr.name }}</span>
                <span
                  v-if="mr.kind === 'branch' && mr.local && mr.name === currentBranch"
                  class="text-[7px] px-1 py-0.5 rounded-full font-bold flex-shrink-0"
                  :style="{ backgroundColor: item.node.color + '30', border: '1px solid ' + item.node.color + '60' }"
                >HEAD</span>
              </button>
            </div>
          </div>

          <div
            v-if="showGraphColumn"
            class="flex-shrink-0 relative h-full overflow-visible"
            :style="{ width: graphViewportWidth + 'px' }"
            @wheel="onGraphWheel"
          >
            <div
              class="absolute inset-y-0 left-0 overflow-hidden pointer-events-none"
              :style="{ width: (graphViewportWidth + 5) + 'px' }"
            >
              <div
                class="absolute top-0 bottom-0"
                :style="{
                  left: (lx(item.node.lane) - graphPanX - 4) + 'px',
                  right: '0px',
                  background: 'linear-gradient(to right, ' + item.node.color + '08 0%, ' + item.node.color + '18 40%, ' + item.node.color + '28 100%)',
                  clipPath: 'ellipse(110% 45% at 100% 50%)',
                  borderRight: '1.5px solid ' + item.node.color + '90'
                }"
              />
            </div>
          </div>

          <div v-if="showMessageColumn" class="flex-1 flex items-center px-3 min-w-[320px] relative z-10" :class="showGraphColumn ? '-ml-6 pl-8' : ''">
            <span
              class="text-[11px] text-[var(--foreground)] truncate"
              :style="{ opacity: 'var(--graph-message-opacity, 0.85)' }"
            >{{ item.node.commit.message.split('\n')[0] }}</span>
          </div>

          <div v-if="showAuthorColumn" class="flex-shrink-0 flex items-center gap-1 px-1" :style="{ width: AUTHOR_COL + 'px' }">
            <svg class="flex-shrink-0" :width="14" :height="14" viewBox="0 0 14 14" v-html="avatarSvg(item.node.commit.author_name, item.node.commit.author_email, 7, 7, 6, item.node.color)" />
            <span class="text-[10px] text-[var(--muted-foreground)] truncate">{{ item.node.commit.author_name }}</span>
          </div>

          <div v-if="showAuthorEmailColumn" class="flex-shrink-0 px-1" :style="{ width: EMAIL_COL + 'px' }">
            <span class="text-[10px] text-[var(--muted-foreground)] truncate">{{ item.node.commit.author_email }}</span>
          </div>

          <div v-if="showShaColumn" class="flex-shrink-0 px-1" :style="{ width: SHA_COL + 'px' }">
            <span class="text-[9px] font-mono" :style="{ color: item.node.color + 'cc' }">{{ item.node.commit.short_sha }}</span>
          </div>

          <div v-if="showTimeAgoColumn" class="flex-shrink-0 px-1" :style="{ width: TIME_AGO_COL + 'px' }">
            <span class="text-[10px] text-[var(--muted-foreground)] truncate">{{ item.node.commit.time_ago }}</span>
          </div>

          <div v-if="showDateColumn" class="flex-shrink-0 px-1" :style="{ width: DATE_COL + 'px' }">
            <span class="text-[10px] text-[var(--muted-foreground)] truncate">{{ commitDateLabel(item.node.commit.timestamp) }}</span>
          </div>

          <div v-if="showParentsColumn" class="flex-shrink-0 px-1" :style="{ width: PARENTS_COL + 'px' }">
            <span class="text-[10px] text-[var(--muted-foreground)]">{{ item.node.commit.parent_shas.length }}</span>
          </div>

          <div v-if="showRefsColumn" class="flex-shrink-0 px-1" :style="{ width: REFS_COL + 'px' }">
            <span class="text-[10px] text-[var(--muted-foreground)]">{{ item.node.commit.refs.length }}</span>
          </div>
        </div>

        <div
          v-if="hasMore"
          class="absolute left-0 right-0 flex items-center justify-center text-[9px] text-[var(--muted-foreground)]"
          :style="{ top: totalH + 'px', height: rowHeight + 'px' }"
        >
          {{ props.commitWaveLoading ? "Loading commits..." : "Loading more commits..." }}
        </div>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="showGraphSettings"
        class="fixed inset-0 z-[140] flex items-center justify-center bg-black/50 backdrop-blur-sm"
        @click.self="showGraphSettings = false"
      >
        <div class="w-[420px] max-w-[92vw] bg-[var(--card)] border border-[var(--border)] rounded-xl shadow-2xl overflow-hidden">
          <div class="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
            <div>
              <h3 class="text-xs font-semibold text-[var(--foreground)]">Graph Columns</h3>
              <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Branch / Tag stays fixed. Every other column can be toggled.</p>
            </div>
            <button
              class="p-1 rounded hover:bg-[var(--secondary)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              @click="showGraphSettings = false"
            >
              <svg xmlns="http://www.w3.org/2000/svg" class="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>

          <div class="p-4 space-y-4">
            <div>
              <div class="text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] mb-2">Layout</div>
              <div class="space-y-3">
                <div class="space-y-1.5">
                  <div class="flex items-center justify-between text-[10px] text-[var(--muted-foreground)]">
                    <span>Graph zoom</span>
                    <span>{{ graphLaneWidth }} px per lane</span>
                  </div>
                  <input
                    v-model.number="graphLaneWidth"
                    type="range"
                    min="14"
                    max="36"
                    step="1"
                    class="w-full accent-[var(--primary)]"
                  />
                </div>
                <div class="space-y-1.5">
                  <div class="flex items-center justify-between text-[10px] text-[var(--muted-foreground)]">
                    <span>Branch column</span>
                    <span>{{ graphBranchWidth }} px</span>
                  </div>
                  <input
                    v-model.number="graphBranchWidth"
                    type="range"
                    :min="BRANCH_COL"
                    :max="BRANCH_COL_MAX"
                    step="5"
                    class="w-full accent-[var(--primary)]"
                  />
                </div>
              </div>
            </div>

            <div>
              <div class="text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] mb-2">Fixed column</div>
              <div class="flex flex-wrap gap-1.5">
                <span
                  v-for="label in fixedGraphColumns"
                  :key="label"
                  class="inline-flex items-center gap-1 px-2 py-1 rounded bg-[var(--secondary)] text-[10px] text-[var(--foreground)]"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" class="w-2.5 h-2.5 opacity-70" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
                  {{ label }}
                </span>
              </div>
            </div>

            <div>
              <div class="text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] mb-2">Optional</div>
              <div class="space-y-2">
                <button
                  v-for="column in optionalGraphColumns"
                  :key="column.key"
                  class="w-full flex items-center justify-between px-3 py-2 rounded border transition-colors text-left"
                  :class="isOptionalColumnEnabled(column.key)
                    ? 'border-[var(--primary)]/50 bg-[var(--primary)]/10'
                    : 'border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]'"
                  @click="toggleOptionalColumn(column.key)"
                >
                  <div>
                    <div class="text-xs font-medium text-[var(--foreground)]">{{ column.label }}</div>
                    <div class="text-[10px] text-[var(--muted-foreground)]">{{ column.description }}</div>
                  </div>
                  <div
                    class="w-8 h-4 rounded-full relative transition-colors"
                    :class="isOptionalColumnEnabled(column.key) ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'"
                  >
                    <span
                      class="absolute top-0.5 w-3 h-3 rounded-full bg-white shadow transition-all"
                      :class="isOptionalColumnEnabled(column.key) ? 'left-[calc(100%-0.875rem)]' : 'left-0.5'"
                    />
                  </div>
                </button>
              </div>
            </div>

            <div class="border-t border-[var(--border)] pt-3 space-y-2">
              <div class="text-[10px] uppercase tracking-wider text-[var(--muted-foreground)]">Behavior</div>
              <button
                class="w-full flex items-center justify-between px-3 py-2 rounded border transition-colors text-left"
                :class="isolateCurrentBranch
                  ? 'border-[var(--primary)]/50 bg-[var(--primary)]/10'
                  : 'border-[var(--border)] bg-[var(--background)] hover:bg-[var(--secondary)]'"
                @click="isolateCurrentBranch = !isolateCurrentBranch"
              >
                <div>
                  <div class="text-xs font-medium text-[var(--foreground)]">Isolate Branch History</div>
                  <div class="text-[10px] text-[var(--muted-foreground)]">Show {{ isolationBranchName || currentBranch }} and its connected child/parent commits.</div>
                </div>
                <div
                  class="w-8 h-4 rounded-full relative transition-colors"
                  :class="isolateCurrentBranch ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'"
                >
                  <span
                    class="absolute top-0.5 w-3 h-3 rounded-full bg-white shadow transition-all"
                    :class="isolateCurrentBranch ? 'left-[calc(100%-0.875rem)]' : 'left-0.5'"
                  />
                </div>
              </button>
            </div>

            <div class="border-t border-[var(--border)] pt-3 flex justify-end">
              <button
                class="px-3 py-1.5 text-[11px] rounded border border-[var(--border)] bg-[var(--secondary)] hover:bg-[var(--secondary)]/80 text-[var(--foreground)] transition-colors"
                @click="resetGraphSettings"
              >
                Reset to Default
              </button>
            </div>
          </div>
        </div>
      </div>
    </Teleport>

    <Teleport to="body">
      <div
        v-if="refCtxVisible && refCtxRef"
        class="ctx-menu fixed z-[120] max-w-[calc(100vw-16px)] max-h-[min(480px,calc(100vh-16px))] overflow-auto bg-[var(--popover)] border border-[var(--border)] rounded-lg shadow-2xl p-1.5 text-[var(--foreground)]"
        :style="{ left: refCtxX + 'px', top: refCtxY + 'px', width: scaledMenuWidth(280) + 'px' }"
        @click.stop
      >
        <template v-if="refCtxRef.kind === 'branch'">
          <div class="space-y-1">
            <button v-if="refCtxRef.local" class="ctx-item" @click="refAction('checkout-local')"><span class="ctx-icon">⎇</span><span class="ctx-main">Checkout branch</span><span class="ctx-sub">Switch to local branch {{ refCtxRef.name }}</span></button>
            <button v-if="!refCtxRef.local" class="ctx-item" @click="refAction('checkout-remote')"><span class="ctx-icon">⎇</span><span class="ctx-main">Checkout remote branch</span><span class="ctx-sub">Create/switch to origin/{{ refCtxRef.name }}</span></button>
            <button class="ctx-item" @click="refAction('checkout-and-isolate')"><span class="ctx-icon">◉</span><span class="ctx-main">Checkout and isolate branch</span><span class="ctx-sub">Switch to this branch and isolate its connected commits</span></button>
            <button class="ctx-item" @click="refAction('branch-here')"><GitBranchPlus class="ctx-icon h-4 w-4" /><span class="ctx-main">Create branch here</span><span class="ctx-sub">Start a new branch at {{ refCtxRef.name }}</span></button>
            <button class="ctx-item" @click="refAction('branch-workspace')"><Columns3 class="ctx-icon h-4 w-4" /><span class="ctx-main">Open Branch Workspace</span><span class="ctx-sub">Open {{ refCtxRef.name }} in its own worktree</span></button>
            <button class="ctx-item" @click="refAction('branch-workflow')"><Columns3 class="ctx-icon h-4 w-4" /><span class="ctx-main">{{ workflowLabel || 'Branching workflow' }}</span></button>
            <button v-if="refCtxRef.local" class="ctx-item" @click="refAction('rename-branch')"><PencilLine class="ctx-icon h-4 w-4" /><span class="ctx-main">Rename branch</span><span class="ctx-sub">Rename {{ refCtxRef.name }}</span></button>
            <button v-if="canMergeRefIntoCurrent(refCtxRef)" class="ctx-item" @click="refAction('merge-into-current')"><span class="ctx-icon">🍒</span><span class="ctx-main">Merge into {{ currentBranch }}</span><span class="ctx-sub">Merge selected branch into current branch</span></button>
            <button v-if="canRebaseRefOntoCurrent(refCtxRef)" class="ctx-item" @click="refAction('rebase-onto-current')"><span class="ctx-icon">↕</span><span class="ctx-main">Rebase onto {{ currentBranch }}</span><span class="ctx-sub">Checkout {{ refCtxRef.name }} and rebase it onto {{ currentBranch }}</span></button>
            <button v-if="canRebaseCurrentOntoRef(refCtxRef)" class="ctx-item" @click="refAction('rebase-current-onto-selected')"><span class="ctx-icon">⇅</span><span class="ctx-main">Rebase {{ currentBranch }} onto {{ refCtxRef.name }}</span><span class="ctx-sub">Keep selected branch as base and move current branch on top</span></button>
            <button v-if="headSha && refCtxCommitSha && headSha !== refCtxCommitSha" class="ctx-item" @click="refAction('interactive-rebase-current-onto-selected')"><ListRestart class="ctx-icon h-4 w-4" /><span class="ctx-main">Interactive Rebase onto {{ refCtxRef.remote && !refCtxRef.local ? `origin/${refCtxRef.name}` : refCtxRef.name }}</span><span class="ctx-sub">Use this branch tip as the new base</span></button>
            <button v-if="refCtxRef.local && refCtxRef.remote" class="ctx-item" @click="refAction('set-upstream')"><span class="ctx-icon">🔗</span><span class="ctx-main">Set upstream</span><span class="ctx-sub">Link to origin/{{ refCtxRef.name }}</span></button>
            <button v-if="refCtxRef.local && refCtxRef.remote" class="ctx-item" @click="refAction('reset-to-remote')"><RotateCcw class="ctx-icon h-4 w-4" /><span class="ctx-main">Reset branch to remote</span><span class="ctx-sub">Match origin/{{ refCtxRef.name }}</span></button>
            <button v-if="refCtxRef.local" class="ctx-item" @click="refAction('delete-local')"><span class="ctx-icon">🗑</span><span class="ctx-main">Delete local branch</span><span class="ctx-sub">Delete {{ refCtxRef.name }} from local repository</span></button>
            <button v-if="refCtxRef.remote" class="ctx-item" @click="refAction('delete-remote')"><span class="ctx-icon">🛰</span><span class="ctx-main">Delete remote branch</span><span class="ctx-sub">Delete origin/{{ refCtxRef.name }} on remote</span></button>
            <button v-if="refCtxRef.local && refCtxRef.remote" class="ctx-item" @click="refAction('delete-both')"><span class="ctx-icon">🗑</span><span class="ctx-main">Delete local and remote</span><span class="ctx-sub">Remove both branch references</span></button>
            <button class="ctx-item" @click="refAction('copy-name')"><span class="ctx-icon">📋</span><span class="ctx-main">Copy branch name</span><span class="ctx-sub">Copy name to clipboard</span></button>
          </div>
        </template>
        <template v-else>
          <div class="space-y-1">
            <button class="ctx-item" @click="refAction('checkout-tag')"><span class="ctx-icon">⎇</span><span class="ctx-main">Checkout tagged commit</span><span class="ctx-sub">Switch to {{ refCtxRef.name }} in detached HEAD</span></button>
            <button class="ctx-item" @click="refAction('delete-tag')"><span class="ctx-icon">🏷</span><span class="ctx-main">Delete tag</span><span class="ctx-sub">Delete tag {{ refCtxRef.name }}</span></button>
            <button class="ctx-item" @click="refAction('copy-name')"><span class="ctx-icon">📋</span><span class="ctx-main">Copy tag name</span><span class="ctx-sub">Copy name to clipboard</span></button>
          </div>
        </template>
      </div>

      <div
        v-if="stashCtxVisible && (stashCtxItem || stashCtxItems.length > 0)"
        class="ctx-menu fixed z-[125] max-w-[calc(100vw-16px)] bg-[var(--popover)] border border-[var(--border)] rounded-lg shadow-2xl py-1 text-[var(--foreground)]"
        :style="{ left: stashCtxX + 'px', top: stashCtxY + 'px', minWidth: scaledMenuWidth(200) + 'px' }"
        @click.stop
      >
        <template v-if="stashCtxItems.length > 0">
          <div class="px-3 py-1 ctx-meta text-[var(--muted-foreground)] border-b border-[var(--border)] mb-1 flex items-center gap-1">
            <svg class="w-3 h-3 opacity-60" viewBox="0 0 16 16" fill="currentColor"><path d="M2 5.5A1.5 1.5 0 013.5 4h9A1.5 1.5 0 0114 5.5v6A1.5 1.5 0 0112.5 13h-9A1.5 1.5 0 012 11.5v-6zm2 1v4h8v-4H4z"/></svg>
            {{ stashCtxItems.length }} stashes — choose action
          </div>
          <div v-for="s in stashCtxItems" :key="s.index" class="border-b border-[var(--border)]/40 last:border-0">
            <div class="px-3 py-1 ctx-meta text-[#f59e0b] font-mono font-semibold opacity-80">
              stash@{{ '{' + s.index + '}' }}
              <span v-if="s.message" class="text-[var(--muted-foreground)] font-normal normal-case ml-1 truncate inline-block max-w-[130px] align-bottom">{{ s.message }}</span>
            </div>
            <div class="flex pb-1">
              <button class="flex-1 text-center py-1 hover:bg-[var(--primary)]/15 ctx-meta transition-colors flex items-center justify-center gap-0.5" @click="stashAction('view', s)">
                <svg class="w-2.5 h-2.5 opacity-50" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="8" cy="8" r="2.5"/><path d="M1.5 8C3 4.5 5.3 2.5 8 2.5S13 4.5 14.5 8C13 11.5 10.7 13.5 8 13.5S3 11.5 1.5 8z"/></svg>
                View
              </button>
              <button class="flex-1 text-center py-1 hover:bg-[#f59e0b]/15 text-[#f59e0b] ctx-meta font-medium transition-colors" @click="stashAction('pop', s)">Pop</button>
              <button class="flex-1 text-center py-1 hover:bg-[var(--primary)]/15 ctx-meta transition-colors" @click="stashAction('apply', s)">Apply</button>
              <button class="flex-1 text-center py-1 hover:bg-[#ef4444]/15 text-[#ef4444] ctx-meta transition-colors" @click="stashAction('drop', s)">Drop</button>
            </div>
          </div>
        </template>

        <template v-else-if="stashCtxItem">
          <div class="px-3 py-1 ctx-meta text-[var(--muted-foreground)] border-b border-[var(--border)] mb-1">
            stash@{{ '{' + stashCtxItem.index + '}' }}
            <span v-if="stashCtxItem.message" class="ml-1 text-[var(--foreground)]/60 truncate">{{ stashCtxItem.message }}</span>
          </div>
          <button class="w-full text-left px-3 py-1.5 hover:bg-[var(--primary)]/15 transition-colors flex items-center gap-2" @click="stashAction('view')">
            <svg class="w-3 h-3 opacity-60" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="8" cy="8" r="2.5"/><path d="M1.5 8C3 4.5 5.3 2.5 8 2.5S13 4.5 14.5 8C13 11.5 10.7 13.5 8 13.5S3 11.5 1.5 8z"/></svg>
            View changes
          </button>
          <div class="border-t border-[var(--border)] my-1" />
          <button class="w-full text-left px-3 py-1.5 hover:bg-[#f59e0b]/15 text-[#f59e0b] transition-colors" @click="stashAction('pop')">Pop stash</button>
          <button class="w-full text-left px-3 py-1.5 hover:bg-[var(--primary)]/15 transition-colors" @click="stashAction('apply')">Apply stash</button>
          <button class="w-full text-left px-3 py-1.5 hover:bg-[#ef4444]/15 text-[#ef4444] transition-colors" @click="stashAction('drop')">Drop stash</button>
        </template>
      </div>

      <div
        v-if="ctxVisible"
        class="ctx-menu fixed z-[100] max-w-[calc(100vw-16px)] bg-[var(--popover)] border border-[var(--border)] rounded-lg shadow-2xl p-1.5 text-[var(--foreground)] max-h-[80vh] overflow-y-auto"
        :style="{ left: ctxX + 'px', top: ctxY + 'px', width: scaledMenuWidth(ctxWorkingChanges ? 300 : 360) + 'px' }"
        @click.stop
      >
        <template v-if="ctxWorkingChanges">
          <button class="ctx-item" @click="ctxAction('branch-workflow')"><Columns3 class="ctx-icon h-4 w-4" /><span class="ctx-main">{{ workflowLabel || 'Branching workflow' }}</span></button>
          <button class="ctx-item" @click="ctxAction('export-patch')"><FileDiff class="ctx-icon h-4 w-4" /><span class="ctx-main">Export patch…</span></button>
          <button class="ctx-item" @click="ctxAction('import-patch')"><FileDiff class="ctx-icon h-4 w-4" /><span class="ctx-main">Import patch…</span></button>
          <button
            class="ctx-item ctx-amend-item"
            :disabled="!amendModeActive && (hasConflicts || !headSha)"
            :class="!amendModeActive && (hasConflicts || !headSha) ? 'cursor-not-allowed opacity-45' : ''"
            @click="ctxAction('toggle-amend')"
          >
            <span class="ctx-icon">
              <span class="flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-[var(--border)] bg-[var(--input-background)]">
                <Check v-if="amendModeActive" class="h-3 w-3 text-[var(--primary)]" />
              </span>
            </span>
            <span class="ctx-main flex items-center gap-1.5">
              <RotateCcw class="h-3.5 w-3.5 text-[var(--primary)]" />
              Amend last commit
            </span>
            <span class="ctx-sub">
              {{ amendModeActive
                ? 'Amend mode is active in the Changes panel'
                : hasConflicts
                  ? 'Resolve conflicts before amending'
                  : 'Add staged changes and edit the current HEAD commit' }}
            </span>
          </button>
        </template>

        <template v-else>
        <template v-if="ctxHasBranch()">
          <div class="space-y-1">
            <button class="ctx-item" @click="ctxAction('pull')"><span class="ctx-icon">⬇</span><span class="ctx-main">Pull changes</span><span class="ctx-sub">Fetch and fast-forward current branch</span></button>
            <button class="ctx-item" @click="ctxAction('push')"><span class="ctx-icon">⬆</span><span class="ctx-main">Push changes</span><span class="ctx-sub">Push current branch commits to remote</span></button>
            <button class="ctx-item" @click="ctxAction('set-upstream')"><span class="ctx-icon">🔗</span><span class="ctx-main">Set upstream</span><span class="ctx-sub">Link local branch to origin/{{ ctxBranchName() }}</span></button>
            <button class="ctx-item" @click="ctxAction('checkout-branch')"><span class="ctx-icon">⎇</span><span class="ctx-main">Checkout branch</span><span class="ctx-sub">Switch working tree to {{ ctxBranchName() }}</span></button>
            <button class="ctx-item" @click="ctxAction('checkout-isolate-branch')"><span class="ctx-icon">◉</span><span class="ctx-main">Checkout and isolate branch</span><span class="ctx-sub">Switch to {{ ctxBranchName() }} and isolate related commits</span></button>
            <button v-if="ctxBranchName() !== currentBranch && currentBranch" class="ctx-item" @click="ctxAction('rebase-onto-current')"><span class="ctx-icon">↕</span><span class="ctx-main">Rebase onto {{ currentBranch }}</span><span class="ctx-sub">Checkout {{ ctxBranchName() }} and rebase it onto {{ currentBranch }}</span></button>
            <button v-if="ctxBranchName() !== currentBranch && currentBranch" class="ctx-item" @click="ctxAction('rebase-current-onto-selected')"><span class="ctx-icon">⇅</span><span class="ctx-main">Rebase {{ currentBranch }} onto {{ ctxBranchName() }}</span><span class="ctx-sub">Keep selected branch as base and move current branch on top</span></button>
          </div>
          <div class="border-t border-[var(--border)] my-1" />
        </template>

        <div class="space-y-1">
          <button class="ctx-item" @click="ctxAction('checkout')"><span class="ctx-icon">⎇</span><span class="ctx-main">Checkout this commit</span><span class="ctx-sub">Detached HEAD at {{ ctxCommit?.short_sha }}</span></button>
          <button class="ctx-item" @click="ctxAction('branch')"><span class="ctx-icon">🌿</span><span class="ctx-main">Create branch here</span><span class="ctx-sub">Create new branch from this commit</span></button>
          <button class="ctx-item" @click="ctxAction('branch-workflow')"><Columns3 class="ctx-icon h-4 w-4" /><span class="ctx-main">{{ workflowLabel || 'Branching workflow' }}</span></button>
          <button class="ctx-item" @click="ctxAction('time-machine-blame')"><span class="ctx-icon">🕰</span><span class="ctx-main">Time Machine Blame</span><span class="ctx-sub">Open Time Machine focused on this commit frame</span></button>
          <button class="ctx-item" @click="ctxAction('cherry-pick')"><span class="ctx-icon">🍒</span><span class="ctx-main">Cherry-pick commit</span><span class="ctx-sub">Apply this commit on top of current branch</span></button>
          <button v-if="headSha && !ctxIsHeadCommit()" class="ctx-item" @click="ctxAction('interactive-rebase')"><ListRestart class="ctx-icon h-4 w-4" /><span class="ctx-main">{{ ctxHeadHistoryRelation === 'ancestor' ? 'Interactive Rebase from Here' : ctxHeadHistoryRelation === 'other' ? 'Interactive Rebase onto Here' : 'Interactive Rebase…' }}</span><span class="ctx-sub">{{ ctxHeadHistoryRelation === 'ancestor' ? `Rewrite commits after ${ctxCommit?.short_sha}` : `Use ${ctxCommit?.short_sha} as the rebase target` }}</span></button>
          <button class="ctx-item" @click="ctxAction('revert')"><span class="ctx-icon">↩</span><span class="ctx-main">Revert commit</span><span class="ctx-sub">Create new commit that undoes this one</span></button>
        </div>

        <div class="relative">
          <button
            class="ctx-item ctx-item-reset mt-1 w-full"
            @click.stop="ctxResetSub = !ctxResetSub; ctxAmendSub = false"
          >
            <span class="ctx-icon">🔄</span>
            <span class="ctx-main !whitespace-nowrap">Reset {{ currentBranch }} to this commit</span>
            <svg :class="['ctx-arrow w-3 h-3 text-[var(--muted-foreground)] transition-transform', ctxResetSub ? 'rotate-90' : '']" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
            <span class="ctx-sub">Choose Soft / Mixed / Hard reset mode</span>
          </button>
          <div
            v-if="ctxResetSub"
            class="bg-[var(--popover)]/80 py-1 pl-2 pr-1"
          >
            <button class="ctx-item-sub" @click="ctxAction('reset-soft')">Soft — move HEAD, keep all changes staged</button>
            <button class="ctx-item-sub" @click="ctxAction('reset-mixed')">Mixed — move HEAD, unstage files, keep working tree</button>
            <button class="ctx-item-sub text-[#ef4444] hover:bg-[#ef4444]/15" @click="ctxAction('reset-hard')">Hard — move HEAD and discard all working changes</button>
          </div>
        </div>

        <div v-if="headSha && ctxHeadHistoryRelation !== 'other' && ctxCommit && ctxCommit.parent_shas.length < 2">
          <button class="ctx-item ctx-item-reset mt-1 w-full" type="button" :aria-expanded="ctxAmendSub" @click.stop="ctxAmendSub = !ctxAmendSub; ctxResetSub = false">
            <PencilLine class="ctx-icon h-4 w-4" /><span class="ctx-main">Interactive Amend</span><ChevronRight class="ctx-arrow h-3 w-3 transition-transform" :class="{ 'rotate-90': ctxAmendSub }" />
          </button>
          <div v-if="ctxAmendSub" class="bg-[var(--popover)]/80 py-1 pl-2 pr-1">
            <button v-for="(entry, action) in amendActions" :key="action" class="ctx-item-sub flex items-center gap-2" type="button"
              :title="entry.description" :disabled="!ctxCommit.parent_shas.length && (action === 'squash' || action === 'fixup')" @click="chooseAmend(action)">
              <component :is="entry.icon" :size="13" />{{ entry.label }}
            </button>
          </div>
        </div>

        <template v-if="ctxIsHeadCommit()">
          <button
            class="ctx-item ctx-amend-item mt-1"
            :disabled="!amendModeActive && hasConflicts"
            :class="!amendModeActive && hasConflicts ? 'cursor-not-allowed opacity-45' : ''"
            @click="ctxAction('toggle-amend')"
          >
            <span class="ctx-icon">
              <span class="flex h-3.5 w-3.5 items-center justify-center rounded-sm border border-[var(--border)] bg-[var(--input-background)]">
                <Check v-if="amendModeActive" class="h-3 w-3 text-[var(--primary)]" />
              </span>
            </span>
            <span class="ctx-main flex items-center gap-1.5">
              <RotateCcw class="h-3.5 w-3.5 text-[var(--primary)]" />
              Amend last commit
            </span>
            <span class="ctx-sub">
              {{ amendModeActive
                ? 'Amend mode is active in the Changes panel'
                : hasConflicts
                  ? 'Resolve conflicts before amending'
                  : 'Use staged files, edit message and choose amend options' }}
            </span>
          </button>
        </template>

        <div class="border-t border-[var(--border)] my-1" />

        <template v-if="ctxHasBranch()">
          <div class="space-y-1">
            <button class="ctx-item" @click="ctxAction('rename-branch')"><span class="ctx-icon">✏</span><span class="ctx-main">Rename branch</span><span class="ctx-sub">Rename local branch {{ ctxBranchName() }}</span></button>
            <button class="ctx-item" @click="ctxAction('delete-branch')"><span class="ctx-icon">🗑</span><span class="ctx-main">Delete local branch</span><span class="ctx-sub">Remove local branch {{ ctxBranchName() }}</span></button>
            <button v-if="ctxBranchRef()?.remote" class="ctx-item" @click="ctxAction('delete-remote-branch')"><span class="ctx-icon">🛰</span><span class="ctx-main">Delete remote branch</span><span class="ctx-sub">Remove origin/{{ ctxBranchName() }} on remote</span></button>
            <button v-if="ctxBranchRef()?.local && ctxBranchRef()?.remote" class="ctx-item text-[#ef4444] hover:bg-[#ef4444]/15" @click="ctxAction('delete-both')"><span class="ctx-icon">💥</span><span class="ctx-main">Delete local and remote</span><span class="ctx-sub">Delete both {{ ctxBranchName() }} and origin/{{ ctxBranchName() }}</span></button>
            <button v-if="ctxBranchRef()?.remote && ctxBranchRef()?.local" class="ctx-item" @click="ctxAction('reset-to-remote')"><span class="ctx-icon">🔄</span><span class="ctx-main">Reset branch to remote</span><span class="ctx-sub">Force local {{ ctxBranchName() }} to origin/{{ ctxBranchName() }}</span></button>
            <button class="ctx-item" @click="ctxAction('copy-branch-name')"><span class="ctx-icon">📋</span><span class="ctx-main">Copy branch name</span><span class="ctx-sub">Copy branch name to clipboard</span></button>
          </div>
        </template>
        <div class="space-y-1 mt-1">
          <button v-if="ctxCommit && ctxCommit.parent_shas.length < 2" class="ctx-item" @click="ctxAction('export-patch')"><FileDiff class="ctx-icon h-4 w-4" /><span class="ctx-main">Save as patch…</span></button>
          <button class="ctx-item" @click="ctxAction('copy-sha')"><span class="ctx-icon">📋</span><span class="ctx-main">Copy commit SHA</span><span class="ctx-sub">Copy full commit hash to clipboard</span></button>
          <button class="ctx-item" @click="ctxAction('tag')"><span class="ctx-icon">🏷</span><span class="ctx-main">Create lightweight tag</span><span class="ctx-sub">Create tag on this commit</span></button>
          <button class="ctx-item" @click="ctxAction('annotated-tag')"><span class="ctx-icon">🏷✏</span><span class="ctx-main">Create annotated tag</span><span class="ctx-sub">Create tag with message and metadata</span></button>
        </div>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.commit-scroll::-webkit-scrollbar {
  width: 4px;
}
.commit-scroll::-webkit-scrollbar-track {
  background: transparent;
}
.commit-scroll::-webkit-scrollbar-thumb {
  background: rgba(139, 92, 246, 0.15);
  border-radius: 10px;
}
.commit-scroll::-webkit-scrollbar-thumb:hover {
  background: rgba(139, 92, 246, 0.35);
}

.node-pop {
  transform-origin: center;
}

.search-hit-row {
  background: color-mix(in srgb, var(--primary) 7%, transparent);
}

.selected-commit-row {
  position: relative;
  background: color-mix(in srgb, var(--primary) 12%, transparent);
  animation: selectedCommitPulse 1.6s ease-in-out infinite;
}

.selected-commit-row--multi {
  background: color-mix(in srgb, var(--primary) 12%, transparent);
  animation: none;
}

@keyframes selectedCommitPulse {
  0% {
    background: color-mix(in srgb, var(--primary) 10%, transparent);
  }
  100% {
    background: color-mix(in srgb, var(--primary) 16%, transparent);
  }
}

.stash-badge {
  background: linear-gradient(135deg, rgba(245,158,11,0.18) 0%, rgba(245,158,11,0.08) 100%);
  border: 1px solid rgba(245,158,11,0.45);
  border-radius: 5px;
  box-shadow: 0 1px 4px rgba(245,158,11,0.12), inset 0 1px 0 rgba(255,255,255,0.06);
  transition: border-color 0.2s, box-shadow 0.2s;
}
.stash-badge:hover {
  border-color: rgba(245,158,11,0.7);
  box-shadow: 0 1px 6px rgba(245,158,11,0.25);
}

.branch-drop-zone {
  transition: background-color 0.15s ease, box-shadow 0.15s ease;
}

.branch-drop-target {
  background: color-mix(in srgb, var(--primary) 14%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary) 55%, transparent);
  border-radius: 0.4rem;
  cursor: copy;
}

.branch-draggable {
  cursor: grab;
}

.branch-draggable:active {
  cursor: grabbing;
}

.branch-dragging {
  opacity: 0.72;
}

.selected-branch-badge {
  position: relative;
  z-index: 1;
  opacity: 1;
  filter: brightness(1.18);
  box-shadow: 0 0 6px color-mix(in srgb, currentColor 30%, transparent);
  transition: filter 0.1s ease;
}

.selected-branch-hint {
  position: relative;
  z-index: 1;
  opacity: 0.32;
  transition: opacity 0.08s ease;
}

.selected-branch-hint.branch-hover-hint {
  display: none;
  opacity: 0.5;
}

.graph-row:not(.selected-commit-row):not(.selected-commit-row--multi):hover .selected-branch-hint.branch-hover-hint {
  display: flex;
}

.hover-branch-badge {
  transition: filter 0.08s ease, box-shadow 0.08s ease;
}

.graph-row:not(.selected-commit-row):not(.selected-commit-row--multi):hover .hover-branch-badge {
  filter: brightness(1.12);
  box-shadow: 0 0 5px color-mix(in srgb, currentColor 24%, transparent);
}

.working-node {
  animation: workingDash 1.2s linear infinite;
}
@keyframes workingDash {
  to { stroke-dashoffset: -28; }
}

.current-branch-badge {
  position: relative;
  z-index: 0;
  overflow: visible;
}
.current-branch-badge::before {
  content: '';
  position: absolute;
  inset: -2px;
  border-radius: inherit;
  border: 1.5px solid currentColor;
  opacity: 0.15;
  pointer-events: none;
}
.current-branch-badge::after {
  content: '';
  position: absolute;
  inset: -2px;
  border-radius: inherit;
  pointer-events: none;
  background: conic-gradient(
    from var(--a),
    transparent 0deg,
    currentColor 20deg,
    currentColor 40deg,
    transparent 60deg,
    transparent 180deg,
    currentColor 200deg,
    currentColor 220deg,
    transparent 240deg
  );
  mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  mask-composite: exclude;
  -webkit-mask: linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0);
  -webkit-mask-composite: xor;
  padding: 1.5px;
  opacity: 0.9;
  animation: rotateBorder 1.2s linear infinite;
}
@property --a {
  syntax: '<angle>';
  initial-value: 0deg;
  inherits: false;
}
@keyframes rotateBorder {
  to { --a: 360deg; }
}
.ctx-menu {
  /* Base text for teleported menus: tracks the commit message font scale. */
  font-size: var(--commit-message-font-size, 11px);
  line-height: 1.3;
}
.ctx-meta {
  font-size: calc(var(--commit-message-font-size, 11px) - 1px);
}
.ctx-item {
  width: 100%;
  text-align: left;
  padding: 0.32rem 0.45rem;
  border-radius: 0.4rem;
  transition: background-color 0.15s ease;
  display: grid;
  grid-template-columns: 1fr;
  grid-template-areas: "main";
  column-gap: 0;
  row-gap: 0.05rem;
}
.ctx-item:hover {
  background: color-mix(in srgb, var(--primary) 15%, transparent);
}
.ctx-icon {
  display: none;
}
.ctx-main {
  grid-area: main;
  /* Match the commit message size; the variable tracks the commit font scale. */
  font-size: var(--commit-message-font-size, 11px);
  line-height: 1.25;
}
.ctx-sub {
  grid-area: sub;
  display: none;
  /* Slightly smaller than the main label, but still scales with the commit font. */
  font-size: calc(var(--commit-message-font-size, 11px) - 1px);
  line-height: 1.25;
  color: var(--muted-foreground);
}
.ctx-amend-item {
  grid-template-columns: 1rem minmax(0, 1fr);
  grid-template-areas:
    "icon main"
    "sub sub";
  column-gap: 0.4rem;
  row-gap: 0.15rem;
}
.ctx-amend-item .ctx-icon {
  grid-area: icon;
  display: flex;
  align-self: center;
}
.ctx-amend-item .ctx-sub {
  display: block;
  padding-left: 1.4rem;
}
.ctx-item-reset {
  grid-template-columns: 1fr auto;
  grid-template-areas: "main arrow";
}
.ctx-arrow {
  grid-area: arrow;
  align-self: center;
}
.ctx-item-sub {
  width: 100%;
  text-align: left;
  padding: 0.3rem 0.45rem;
  border-radius: 0.35rem;
  transition: background-color 0.15s ease;
  /* Nested submenu entries (e.g. Reset modes) track the commit font scale too. */
  font-size: calc(var(--commit-message-font-size, 11px) - 1px);
  line-height: 1.25;
}
.ctx-item-sub:hover {
  background: color-mix(in srgb, var(--primary) 15%, transparent);
}

:global(html.dummy-mode .ctx-sub) {
  display: block;
}

:global(html.dummy-mode .ctx-item) {
  grid-template-areas:
    "main"
    "sub";
}

:global(html.dummy-mode .ctx-item-reset) {
  grid-template-areas:
    "main arrow"
    "sub sub";
}

:global(html.dummy-mode .ctx-amend-item) {
  grid-template-columns: 1rem minmax(0, 1fr);
  grid-template-areas:
    "icon main"
    "sub sub";
}

.graph-column-resize,
.graph-width-resize {
  position: absolute;
  top: 0;
  right: -3px;
  bottom: 0;
  width: 7px;
  cursor: col-resize;
  z-index: 6;
}

/* Align the graph divider with the colored lane borders drawn in each row. */
.graph-width-resize {
  right: -8px;
}

.graph-column-resize::after,
.graph-width-resize::after {
  content: "";
  position: absolute;
  top: 15%;
  bottom: 15%;
  left: 3px;
  width: 1px;
  border-radius: 1px;
  background: color-mix(in srgb, var(--muted-foreground) 45%, transparent);
  opacity: 1;
  transition: background-color 0.12s ease, opacity 0.12s ease;
}

.graph-column-resize:hover::after,
.graph-column-resize:active::after,
.graph-width-resize:hover::after,
.graph-width-resize:active::after {
  background: var(--primary);
  opacity: 0.9;
}
</style>

