<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  Columns2,
  FileText,
  FoldVertical,
  Loader2,
  RotateCw,
  Rows2,
  UnfoldVertical,
} from "lucide-vue-next";
import type { BinaryDiffInfo, DocumentDiff, DocumentDiffRow, DocumentSideInfo } from "@/types";

const props = defineProps<{
  repoPath: string;
  filePath: string;
  oldPath?: string | null;
  commitSha?: string | null;
  staged?: boolean;
}>();

type DocumentLayout = "split" | "inline";
type DisplayItem =
  | { type: "row"; key: number; row: DocumentDiffRow }
  | { type: "fold"; key: string; start: number; count: number };

/** Unchanged paragraphs kept around each change when the document is folded. */
const CONTEXT_ROWS = 3;
/** Rows added to the page at a time, so long documents never build a huge DOM at once. */
const RENDER_STEP = 300;

const layoutOptions: Array<{ id: DocumentLayout; label: string }> = [
  { id: "split", label: "Side by side" },
  { id: "inline", label: "Inline" },
];

const layout = ref<DocumentLayout>("split");
const changesOnly = ref(true);
const result = shallowRef<DocumentDiff | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
const expandedFolds = shallowRef<ReadonlySet<number>>(new Set());
const renderLimit = ref(RENDER_STEP);
const body = ref<HTMLElement | null>(null);
const sentinel = ref<HTMLElement | null>(null);
let observer: IntersectionObserver | null = null;
let loadToken = 0;
let loadedKey = "";
let disposed = false;
let checking = false;

const fileName = computed(() => {
  const segments = props.filePath.split(/[\\/]/);
  return segments[segments.length - 1] || props.filePath;
});
const formatLabel = computed(() => result.value?.format ?? "Document");
const changeCount = computed(() => {
  const value = result.value;
  return value ? value.added + value.removed + value.modified : 0;
});
const folding = computed(() => changesOnly.value && changeCount.value > 0);

const items = computed<DisplayItem[]>(() => {
  const rows = result.value?.rows ?? [];
  if (!folding.value) return rows.map((row, index) => ({ type: "row", key: index, row }));

  const near = new Uint8Array(rows.length);
  rows.forEach((row, index) => {
    if (row.kind === "same") return;
    const end = Math.min(rows.length - 1, index + CONTEXT_ROWS);
    for (let at = Math.max(0, index - CONTEXT_ROWS); at <= end; at += 1) near[at] = 1;
  });

  const list: DisplayItem[] = [];
  let index = 0;
  while (index < rows.length) {
    if (near[index]) {
      list.push({ type: "row", key: index, row: rows[index] });
      index += 1;
      continue;
    }
    let end = index;
    while (end < rows.length && !near[end]) end += 1;
    if (end - index < 2 || expandedFolds.value.has(index)) {
      for (let at = index; at < end; at += 1) list.push({ type: "row", key: at, row: rows[at] });
    } else {
      list.push({ type: "fold", key: `fold-${index}`, start: index, count: end - index });
    }
    index = end;
  }
  return list;
});
const visibleItems = computed(() => items.value.slice(0, renderLimit.value));
const remainingItems = computed(() => Math.max(0, items.value.length - visibleItems.value.length));

interface Notice {
  key: string;
  tone: "warning" | "info";
  text: string;
}

const notices = computed<Notice[]>(() => {
  const value = result.value;
  if (!value) return [];
  const list: Notice[] = [];
  const sides: Array<[string, DocumentSideInfo]> = [["Previous", value.old], ["Current", value.new]];
  for (const [label, side] of sides) {
    if (side.error) list.push({ key: `${label}-error`, tone: "warning", text: `${label} version: ${side.error}` });
    else if (side.truncated) {
      list.push({ key: `${label}-truncated`, tone: "info", text: `${label} version: only the first 1 MB of text is shown.` });
    }
  }
  if (value.rows_truncated) {
    list.push({ key: "rows", tone: "info", text: `Long comparison: the first ${value.rows.length.toLocaleString()} paragraphs are shown.` });
  }
  const readable = sides.filter(([, side]) => side.exists && !side.error);
  if (readable.length > 0 && readable.every(([, side]) => side.lines === 0)) {
    list.push({
      key: "no-text",
      tone: "info",
      text: "No selectable text was found. Scanned PDFs hold only pictures of text.",
    });
  } else if (value.rows.length > 0 && changeCount.value === 0 && value.old.exists && value.new.exists) {
    list.push({
      key: "same-text",
      tone: "info",
      text: "The text is the same in both versions. Only formatting, images or layout changed.",
    });
  }
  return list;
});

function formatSize(bytes: number): string {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function sideSummary(side: DocumentSideInfo): string {
  if (!side.exists) return "—";
  const parts = [formatSize(side.size)];
  if (side.pages != null) parts.push(`${side.pages} ${side.pages === 1 ? "page" : "pages"}`);
  return parts.join(" · ");
}

function requestArgs() {
  return {
    path: props.repoPath,
    filePath: props.filePath,
    oldPath: props.oldPath ?? null,
    sha: props.commitSha ?? null,
    staged: props.staged ?? false,
  };
}

function versionKey(info: BinaryDiffInfo): string {
  return JSON.stringify([info.old.exists, info.old.size, info.old.id, info.new.exists, info.new.size, info.new.id]);
}

async function load() {
  if (disposed) return;
  const token = ++loadToken;
  loading.value = true;
  error.value = null;
  result.value = null;
  loadedKey = "";
  const args = requestArgs();
  try {
    const [info, compared] = await Promise.all([
      invoke<BinaryDiffInfo>("get_binary_diff_info", args).catch(() => null),
      invoke<DocumentDiff>("get_document_diff", args),
    ]);
    if (disposed || token !== loadToken) return;
    loadedKey = info ? versionKey(info) : "";
    expandedFolds.value = new Set();
    renderLimit.value = RENDER_STEP;
    result.value = compared;
  } catch (err) {
    if (!disposed && token === loadToken) error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (!disposed && token === loadToken) loading.value = false;
  }
}

/** Cheap check used by the parent's file watcher: re-reads the document only when it changed. */
async function refresh() {
  if (disposed || loading.value || checking || !loadedKey) return;
  checking = true;
  const token = loadToken;
  try {
    const info = await invoke<BinaryDiffInfo>("get_binary_diff_info", requestArgs());
    if (!disposed && token === loadToken && versionKey(info) !== loadedKey) await load();
  } catch {
    // The next check or an explicit reload will try again.
  } finally {
    checking = false;
  }
}

defineExpose({ refresh });

function expandFold(start: number) {
  const next = new Set(expandedFolds.value);
  next.add(start);
  expandedFolds.value = next;
}

function toggleChangesOnly() {
  changesOnly.value = !changesOnly.value;
  renderLimit.value = RENDER_STEP;
  void nextTick(() => body.value?.scrollTo?.({ top: 0 }));
}

function showMore() {
  renderLimit.value += RENDER_STEP;
}

function oldText(row: DocumentDiffRow): string {
  return row.old_line == null ? "" : row.text ?? "";
}

function newText(row: DocumentDiffRow): string {
  return row.new_line == null ? "" : row.text ?? "";
}

watch(
  () => [props.repoPath, props.filePath, props.oldPath, props.commitSha, props.staged] as const,
  () => {
    void load();
  },
  { immediate: true },
);

watch(sentinel, element => {
  observer?.disconnect();
  observer = null;
  if (!element || typeof IntersectionObserver === "undefined") return;
  observer = new IntersectionObserver(
    entries => {
      if (entries.some(entry => entry.isIntersecting)) showMore();
    },
    { root: body.value, rootMargin: "600px 0px" },
  );
  observer.observe(element);
});

onBeforeUnmount(() => {
  disposed = true;
  loadToken += 1;
  observer?.disconnect();
  observer = null;
  result.value = null;
});
</script>

<template>
  <div class="document-diff-viewer">
    <div class="document-diff-header">
      <div class="document-diff-title">
        <FileText class="document-diff-title-icon" />
        <span class="document-diff-name">{{ fileName }}</span>
        <span class="document-diff-kind">{{ formatLabel }}</span>
      </div>
      <div v-if="result" class="document-diff-meta">
        <span>Previous: {{ sideSummary(result.old) }}</span>
        <span>Current: {{ sideSummary(result.new) }}</span>
      </div>
      <button type="button" title="Reload document" aria-label="Reload document" :disabled="loading"
        class="document-diff-reload" @click="load()">
        <RotateCw class="document-diff-title-icon" />
      </button>
    </div>

    <div v-if="loading" class="document-diff-state">
      <Loader2 class="document-diff-state-icon animate-spin" />
      <span>Reading document text…</span>
    </div>

    <div v-else-if="error" class="document-diff-state document-diff-state--error">
      <AlertTriangle class="document-diff-state-icon" />
      <span>{{ error }}</span>
    </div>

    <template v-else-if="result">
      <div class="document-diff-toolbar">
        <div class="document-diff-modes" role="group" aria-label="Document comparison layout">
          <button
            v-for="option in layoutOptions"
            :key="option.id"
            type="button"
            class="document-diff-mode"
            :class="{ 'document-diff-mode--active': layout === option.id }"
            :aria-pressed="layout === option.id"
            :title="option.label"
            @click="layout = option.id"
          >
            <Columns2 v-if="option.id === 'split'" class="document-diff-mode-icon" />
            <Rows2 v-else class="document-diff-mode-icon" />
            <span>{{ option.label }}</span>
          </button>
        </div>
        <div class="document-diff-stats" aria-label="Changed paragraphs">
          <span class="document-diff-stat document-diff-stat--added" title="Added paragraphs">+{{ result.added }}</span>
          <span class="document-diff-stat document-diff-stat--removed" title="Removed paragraphs">−{{ result.removed }}</span>
          <span class="document-diff-stat document-diff-stat--modified" title="Changed paragraphs">~{{ result.modified }}</span>
        </div>
        <button
          type="button"
          class="document-diff-mode document-diff-toggle"
          :aria-pressed="!changesOnly"
          :disabled="changeCount === 0"
          :title="changesOnly ? 'Show the whole document' : 'Show only changed paragraphs'"
          @click="toggleChangesOnly"
        >
          <UnfoldVertical v-if="changesOnly" class="document-diff-mode-icon" />
          <FoldVertical v-else class="document-diff-mode-icon" />
          <span>{{ changesOnly ? "Whole document" : "Changes only" }}</span>
        </button>
      </div>

      <p
        v-for="notice in notices"
        :key="notice.key"
        class="document-diff-notice"
        :class="`document-diff-notice--${notice.tone}`"
      >
        <AlertTriangle v-if="notice.tone === 'warning'" class="document-diff-mode-icon" />
        <span>{{ notice.text }}</span>
      </p>

      <div ref="body" class="document-diff-body">
        <p v-if="result.rows.length === 0" class="document-diff-empty">There is no text to compare.</p>
        <div v-else class="document-diff-rows" :class="`document-diff-rows--${layout}`">
          <div v-if="layout === 'split'" class="document-diff-columns" aria-hidden="true">
            <span />
            <span>{{ result.old.exists ? "Previous" : "Previous (missing)" }}</span>
            <span />
            <span>{{ result.new.exists ? "Current" : "Current (missing)" }}</span>
          </div>

          <template v-for="item in visibleItems" :key="item.key">
            <button v-if="item.type === 'fold'" type="button" class="document-diff-fold" @click="expandFold(item.start)">
              <UnfoldVertical class="document-diff-mode-icon" />
              <span>Show {{ item.count }} unchanged {{ item.count === 1 ? "paragraph" : "paragraphs" }}</span>
            </button>

            <div v-else-if="layout === 'split'" class="document-diff-row" :class="`document-diff-row--${item.row.kind}`">
              <span class="document-diff-line">{{ item.row.old_line ?? "" }}</span>
              <div class="document-diff-cell document-diff-cell--old" :class="{ 'document-diff-cell--empty': item.row.old_line == null }">
                <template v-if="item.row.old_segments">
                  <span
                    v-for="(segment, index) in item.row.old_segments"
                    :key="index"
                    :class="{ 'document-diff-word document-diff-word--removed': segment.changed }"
                  >{{ segment.text }}</span>
                </template>
                <template v-else>{{ oldText(item.row) }}</template>
              </div>
              <span class="document-diff-line">{{ item.row.new_line ?? "" }}</span>
              <div class="document-diff-cell document-diff-cell--new" :class="{ 'document-diff-cell--empty': item.row.new_line == null }">
                <template v-if="item.row.new_segments">
                  <span
                    v-for="(segment, index) in item.row.new_segments"
                    :key="index"
                    :class="{ 'document-diff-word document-diff-word--added': segment.changed }"
                  >{{ segment.text }}</span>
                </template>
                <template v-else>{{ newText(item.row) }}</template>
              </div>
            </div>

            <template v-else>
              <div v-if="item.row.kind === 'modified'" class="document-diff-line-row document-diff-line-row--removed">
                <span class="document-diff-line">{{ item.row.old_line }}</span>
                <span class="document-diff-line" />
                <span class="document-diff-sign">−</span>
                <div class="document-diff-cell">
                  <span
                    v-for="(segment, index) in item.row.old_segments ?? []"
                    :key="index"
                    :class="{ 'document-diff-word document-diff-word--removed': segment.changed }"
                  >{{ segment.text }}</span>
                </div>
              </div>
              <div v-if="item.row.kind === 'modified'" class="document-diff-line-row document-diff-line-row--added">
                <span class="document-diff-line" />
                <span class="document-diff-line">{{ item.row.new_line }}</span>
                <span class="document-diff-sign">+</span>
                <div class="document-diff-cell">
                  <span
                    v-for="(segment, index) in item.row.new_segments ?? []"
                    :key="index"
                    :class="{ 'document-diff-word document-diff-word--added': segment.changed }"
                  >{{ segment.text }}</span>
                </div>
              </div>
              <div v-else class="document-diff-line-row" :class="`document-diff-line-row--${item.row.kind}`">
                <span class="document-diff-line">{{ item.row.old_line ?? "" }}</span>
                <span class="document-diff-line">{{ item.row.new_line ?? "" }}</span>
                <span class="document-diff-sign">{{ item.row.kind === "added" ? "+" : item.row.kind === "removed" ? "−" : "" }}</span>
                <div class="document-diff-cell">{{ item.row.text }}</div>
              </div>
            </template>
          </template>

          <div v-if="remainingItems > 0" ref="sentinel" class="document-diff-more">
            <button type="button" class="document-diff-mode" @click="showMore">
              Show more ({{ remainingItems.toLocaleString() }} left)
            </button>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.document-diff-viewer {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--card);
  color: var(--foreground);
  font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
}

.document-diff-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem 1rem;
  flex-shrink: 0;
  padding: 0.6rem 1rem;
  border-bottom: 1px solid var(--border);
  background: var(--secondary);
}

.document-diff-title {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  min-width: 0;
}

.document-diff-title-icon {
  width: 1rem;
  height: 1rem;
  flex-shrink: 0;
  color: var(--muted-foreground);
}

.document-diff-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 0.85rem;
  font-weight: 600;
}

.document-diff-kind {
  flex-shrink: 0;
  border: 1px solid var(--diff-border);
  border-radius: 0.25rem;
  padding: 0.05rem 0.35rem;
  font-size: 0.6rem;
  font-weight: 600;
  text-transform: uppercase;
  color: var(--muted-foreground);
}

.document-diff-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-left: auto;
  font-size: 0.68rem;
  color: var(--muted-foreground);
}

.document-diff-reload { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; flex-shrink: 0; border-radius: 0.25rem; }
.document-diff-reload:disabled { opacity: 0.45; }

.document-diff-state {
  display: flex;
  flex: 1;
  min-height: 0;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.6rem;
  padding: 1.5rem;
  text-align: center;
  font-size: 0.8rem;
  color: var(--muted-foreground);
}

.document-diff-state--error { color: var(--destructive); }
.document-diff-state-icon { width: 1.25rem; height: 1.25rem; }

.document-diff-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.75rem;
  flex-shrink: 0;
  padding: 0.45rem 1rem;
  border-bottom: 1px solid var(--diff-border);
  background: var(--card);
}

.document-diff-modes {
  display: flex;
  flex-wrap: wrap;
  border: 1px solid var(--diff-border);
  border-radius: 0.4rem;
  overflow: hidden;
}

.document-diff-mode {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.28rem 0.55rem;
  border: 0;
  border-right: 1px solid var(--diff-border);
  background: var(--secondary);
  font-size: 0.7rem;
  color: var(--muted-foreground);
  transition: background-color 120ms ease, color 120ms ease;
}

.document-diff-mode:last-child { border-right: 0; }
.document-diff-mode:hover:not(:disabled) { color: var(--foreground); }
.document-diff-mode:disabled { cursor: not-allowed; opacity: 0.45; }
.document-diff-mode--active,
.document-diff-mode--active:hover:not(:disabled) { background: var(--primary); color: #fff; }
.document-diff-mode-icon { width: 0.8rem; height: 0.8rem; flex-shrink: 0; }

.document-diff-toggle {
  margin-left: auto;
  border: 1px solid var(--diff-border);
  border-radius: 0.4rem;
}

.document-diff-stats {
  display: flex;
  gap: 0.5rem;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 0.7rem;
  font-weight: 600;
}

.document-diff-stat--added { color: var(--diff-sign-add); }
.document-diff-stat--removed { color: var(--diff-sign-del); }
.document-diff-stat--modified { color: var(--muted-foreground); }

.document-diff-notice {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  flex-shrink: 0;
  padding: 0.35rem 1rem;
  border-bottom: 1px solid var(--diff-border);
  background: var(--secondary);
  font-size: 0.7rem;
  color: var(--muted-foreground);
}

.document-diff-notice--warning { color: var(--destructive); }

.document-diff-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: var(--diff-bg);
}

.document-diff-empty {
  padding: 1.5rem;
  text-align: center;
  font-size: 0.78rem;
  color: var(--muted-foreground);
}

.document-diff-rows {
  min-width: 0;
  font-size: 0.8rem;
  line-height: 1.55;
  color: var(--diff-text, var(--foreground));
}

.document-diff-columns,
.document-diff-row {
  display: grid;
  grid-template-columns: 3rem minmax(0, 1fr) 3rem minmax(0, 1fr);
}

.document-diff-columns {
  position: sticky;
  top: 0;
  z-index: 1;
  border-bottom: 1px solid var(--diff-border);
  background: var(--secondary);
  font-size: 0.68rem;
  font-weight: 600;
  color: var(--muted-foreground);
}

.document-diff-columns > span { padding: 0.3rem 0.6rem; }

/* Off-screen rows skip layout and paint until they scroll into view. */
.document-diff-row,
.document-diff-line-row {
  content-visibility: auto;
  contain-intrinsic-size: auto 1.6rem;
  border-bottom: 1px solid color-mix(in srgb, var(--diff-border) 45%, transparent);
}

.document-diff-line-row {
  display: grid;
  grid-template-columns: 3rem 3rem 1.25rem minmax(0, 1fr);
}

.document-diff-line {
  padding: 0.25rem 0.5rem 0.25rem 0;
  text-align: right;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 0.68rem;
  color: var(--diff-line-number, var(--muted-foreground));
  user-select: none;
}

.document-diff-sign {
  padding: 0.25rem 0;
  text-align: center;
  font-family: var(--font-mono, ui-monospace, monospace);
  color: var(--diff-sign-neutral, var(--muted-foreground));
  user-select: none;
}

.document-diff-cell {
  min-width: 0;
  padding: 0.25rem 0.75rem 0.25rem 0.25rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.document-diff-cell--old { border-right: 1px solid var(--diff-border); }

.document-diff-cell--empty {
  background-image: repeating-linear-gradient(
    135deg,
    color-mix(in srgb, var(--foreground) 5%, transparent) 0 1px,
    transparent 1px 7px
  );
}

.document-diff-row--removed .document-diff-cell--old,
.document-diff-row--modified .document-diff-cell--old,
.document-diff-line-row--removed { background-color: var(--diff-del-bg); }

.document-diff-row--added .document-diff-cell--new,
.document-diff-row--modified .document-diff-cell--new,
.document-diff-line-row--added { background-color: var(--diff-add-bg); }

.document-diff-line-row--removed .document-diff-sign { color: var(--diff-sign-del); }
.document-diff-line-row--added .document-diff-sign { color: var(--diff-sign-add); }

.document-diff-word {
  border-radius: 0.2rem;
  padding: 0 0.05rem;
}

.document-diff-word--removed {
  background: var(--diff-inline-del-bg);
  color: var(--diff-inline-del-text);
  text-decoration: line-through;
  text-decoration-thickness: 1px;
}

.document-diff-word--added {
  background: var(--diff-inline-add-bg);
  color: var(--diff-inline-add-text);
}

.document-diff-fold {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  padding: 0.3rem 0.75rem;
  border: 0;
  border-bottom: 1px solid var(--diff-border);
  background: var(--diff-hunk-bg, var(--secondary));
  font-size: 0.7rem;
  color: var(--diff-link, var(--muted-foreground));
}

.document-diff-fold:hover { color: var(--foreground); }

.document-diff-more {
  display: flex;
  justify-content: center;
  padding: 0.75rem;
}

.document-diff-more .document-diff-mode {
  border: 1px solid var(--diff-border);
  border-radius: 0.4rem;
}

@media (max-width: 700px) {
  .document-diff-row { grid-template-columns: 2.25rem minmax(0, 1fr) 2.25rem minmax(0, 1fr); }
  .document-diff-columns { grid-template-columns: 2.25rem minmax(0, 1fr) 2.25rem minmax(0, 1fr); }
}
</style>
