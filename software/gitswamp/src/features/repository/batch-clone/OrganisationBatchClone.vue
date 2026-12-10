<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  Bookmark,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  ClipboardPaste,
  Copy,
  ExternalLink,
  FolderOpen,
  Link2,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Star,
  Trash2,
  Users,
  X,
} from "lucide-vue-next";
import { useToast } from "@/shared/notifications/useToast";
import { safeStorageGet, safeStorageSet } from "@/app/storage/safeStorage";
import {
  isDirectoryForPlatform,
  joinDirectory,
  platformDefaultRepositoryDirectory,
  rememberCloneDirectory,
} from "@/view/repository/repositoryDirectory";
import {
  cloneParentFolder,
  filterCandidates,
  groupCandidates,
  isSshCloneUrl,
  resolveCandidateCloneUrl,
  roleFilterMatches,
  runCloneQueue,
  sortCandidates,
  viewerRoleLabel,
  type CloneProtocol,
  type CloneQueueItem,
  type OrganisationProvider,
  type OrganisationRepoCandidate,
  type OrganisationRoleFilter,
  type OrganisationSortMode,
  type OrganisationVisibilityFilter,
} from "./batchClone";
import {
  ORGANISATION_PROVIDERS,
  PROVIDER_LABELS,
  cachedSearchProviders,
  connectedProviders,
  providerIsConnected,
  type ProviderSearchContext,
} from "./providerSearch";
import {
  normalizeCloneUrl,
  parseRepositoryLink,
  resolveLinkCloneUrl,
  splitPastedRepositoryText,
  type ParsedRepositoryLink,
} from "./repositoryLinks";

type BatchTab = "mine" | "search" | "links" | "profiles";
type ProviderChoice = OrganisationProvider | "all";

interface OrganisationProfile {
  id: string;
  provider: OrganisationProvider;
  organisation: string;
  team: string;
  repositoryFilter: string;
}

interface LinkRow {
  key: number;
  value: string;
}

interface CloneSettings {
  protocol: CloneProtocol;
  shallow: boolean;
  groupByOwner: boolean;
  concurrency: number;
}

const props = withDefaults(defineProps<{
  destination: string;
  tokenFor: (provider: OrganisationProvider) => string | null;
  azureDomain?: string;
  autoSelectConnected?: boolean;
  clearAfterClone?: boolean;
  confirmExternalLinks?: boolean;
}>(), {
  azureDomain: "",
  autoSelectConnected: false,
  clearAfterClone: false,
  confirmExternalLinks: false,
});

const emit = defineEmits<{
  "update:destination": [value: string];
}>();

const toast = useToast();

const TAB_KEY = "gitswamp-batch-clone-tab";
const SETTINGS_KEY = "gitswamp-batch-clone-settings";
const PROFILES_KEY = "gitswamp-organisation-profiles";
const SEARCH_DEBOUNCE_MS = 600;
const MAX_RESULTS = 400;

// `option` ids are anchors for the settings search; focusing a tab activates it.
const tabs: { id: BatchTab; label: string; hint: string; option: string }[] = [
  { id: "mine", label: "My repositories", hint: "Everything your connected accounts can access, admin and contributor repositories first.", option: "org-mine" },
  { id: "search", label: "Search organisations", hint: "Type an organisation (acme) to list its repositories; add words to narrow (acme api).", option: "org-search" },
  { id: "links", label: "Paste links", hint: "Paste repository links one at a time and add more, or paste a whole list at once.", option: "org-paste-links" },
  { id: "profiles", label: "Saved searches", hint: "Organisations, teams or repo prefixes you clone from often.", option: "org-profiles" },
];
const tabButtons = ref<HTMLButtonElement[]>([]);

function setTabButton(element: unknown, index: number): void {
  if (element instanceof HTMLButtonElement) tabButtons.value[index] = element;
}

function onTabKeydown(event: KeyboardEvent, index: number): void {
  const keys: Record<string, number> = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 };
  const target = keys[event.key];
  if (target === undefined) return;
  event.preventDefault();
  const next = (target + tabs.length) % tabs.length;
  activeTab.value = tabs[next]!.id;
  tabButtons.value[next]?.focus();
}

function storedTab(): BatchTab {
  const saved = safeStorageGet(TAB_KEY);
  return saved === "mine" || saved === "search" || saved === "links" || saved === "profiles" ? saved : "mine";
}

function storedSettings(): CloneSettings {
  const fallback: CloneSettings = { protocol: "https", shallow: false, groupByOwner: false, concurrency: 2 };
  try {
    const raw = JSON.parse(safeStorageGet(SETTINGS_KEY) || "null") as Partial<CloneSettings> | null;
    if (!raw) return fallback;
    return {
      protocol: raw.protocol === "ssh" ? "ssh" : "https",
      shallow: raw.shallow === true,
      groupByOwner: raw.groupByOwner === true,
      concurrency: Math.max(1, Math.min(4, Math.round(Number(raw.concurrency) || 2))),
    };
  } catch {
    return fallback;
  }
}

const activeTab = ref<BatchTab>(storedTab());
const settings = ref<CloneSettings>(storedSettings());

const searchContext = computed<ProviderSearchContext>(() => ({ tokenFor: props.tokenFor, azureDomain: props.azureDomain }));
const availableProviders = computed(() => connectedProviders(searchContext.value));

const mineProvider = ref<ProviderChoice>("all");
const mineRepos = ref<OrganisationRepoCandidate[]>([]);
const mineLoading = ref(false);
const mineError = ref<string | null>(null);
const mineLoaded = ref(false);

/** GitHub when it is connected, otherwise the first connected provider, so a search never starts on a provider that cannot answer. */
function preferredSearchProvider(): OrganisationProvider {
  const connected = availableProviders.value;
  return connected.includes("github") ? "github" : (connected[0] ?? "github");
}

const searchProvider = ref<ProviderChoice>(preferredSearchProvider());
const query = ref("");
const searchRepos = ref<OrganisationRepoCandidate[]>([]);
const searchLoading = ref(false);
const searchError = ref<string | null>(null);
const searchedQuery = ref("");
let searchSeq = 0;
let mineSeq = 0;
let searchTimer: ReturnType<typeof setTimeout> | null = null;

const localFilter = ref("");
const visibility = ref<OrganisationVisibilityFilter>("all");
const roleFilter = ref<OrganisationRoleFilter>("any");
const sortMode = ref<OrganisationSortMode>("relevance");

const selected = ref<Record<string, OrganisationRepoCandidate>>({});

let rowKey = 1;
const linkRows = ref<LinkRow[]>([{ key: rowKey, value: "" }]);
const linkInputs = ref<HTMLInputElement[]>([]);

const queue = ref<CloneQueueItem[]>([]);
const cloneRunning = ref(false);
let unlistenProgress: UnlistenFn | null = null;

const profiles = ref<OrganisationProfile[]>(readProfiles());
const profileProvider = ref<OrganisationProvider>("github");
const profileName = ref("");
const profileTeam = ref("");
const profileFilter = ref("");

const destinationModel = computed({
  get: () => props.destination,
  set: (value: string) => emit("update:destination", value),
});

watch(activeTab, tab => {
  safeStorageSet(TAB_KEY, tab);
  if (tab === "mine" && !mineLoaded.value && !mineLoading.value) void loadMine();
});
watch(settings, value => safeStorageSet(SETTINGS_KEY, JSON.stringify(value)), { deep: true });
watch(mineProvider, () => void loadMine());

// ---------------------------------------------------------------------------
// Results: "My repositories" and organisation search
// ---------------------------------------------------------------------------

function providersFor(choice: ProviderChoice): OrganisationProvider[] {
  if (choice === "all") return availableProviders.value;
  return [choice];
}

function cachedSearch(providers: OrganisationProvider[], text: string, includePublic: boolean, refresh: boolean) {
  return cachedSearchProviders(providers, text, searchContext.value, { includePublic, refresh });
}

async function loadMine(refresh = false): Promise<void> {
  const providers = providersFor(mineProvider.value);
  const seq = ++mineSeq;
  mineError.value = null;
  if (!providers.length || !providers.every(provider => providerIsConnected(provider, searchContext.value))) {
    mineRepos.value = [];
    mineLoaded.value = true;
    mineError.value = mineProvider.value === "all"
      ? "Connect GitHub, GitLab, Bitbucket or Azure DevOps in Integrations to list your repositories."
      : `${PROVIDER_LABELS[mineProvider.value as OrganisationProvider]} is not connected. Add a token in Integrations first.`;
    return;
  }
  mineLoading.value = true;
  try {
    const result = await cachedSearch(providers, "", false, refresh);
    if (seq !== mineSeq) return;
    mineRepos.value = sortCandidates(result.repos, "").slice(0, MAX_RESULTS);
    if (result.failed.length) toast.warning(`Could not load: ${result.failed.map(p => PROVIDER_LABELS[p]).join(", ")}`);
  } catch (error) {
    if (seq !== mineSeq) return;
    mineRepos.value = [];
    mineError.value = String(error).replace(/^Error:\s*/, "");
  } finally {
    if (seq === mineSeq) {
      mineLoading.value = false;
      mineLoaded.value = true;
    }
  }
}

async function runSearch(refresh = false): Promise<void> {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  const text = query.value.trim();
  const providers = providersFor(searchProvider.value);
  const seq = ++searchSeq;
  searchError.value = null;
  if (!text) {
    searchRepos.value = [];
    searchedQuery.value = "";
    return;
  }
  searchLoading.value = true;
  try {
    const result = await cachedSearch(providers, text, true, refresh);
    if (seq !== searchSeq) return;
    searchedQuery.value = text;
    searchRepos.value = sortCandidates(result.repos, text).slice(0, MAX_RESULTS);
    if (result.failed.length) toast.warning(`Some providers failed: ${result.failed.map(p => PROVIDER_LABELS[p]).join(", ")}`);
    if (props.autoSelectConnected) {
      for (const repo of searchRepos.value) {
        if (repo.accessSource === "connected") selected.value[repo.id] = repo;
      }
    }
  } catch (error) {
    if (seq !== searchSeq) return;
    searchRepos.value = [];
    searchError.value = String(error).replace(/^Error:\s*/, "");
  } finally {
    if (seq === searchSeq) searchLoading.value = false;
  }
}

function scheduleSearch(): void {
  if (searchTimer) clearTimeout(searchTimer);
  if (query.value.trim().length < 2) return;
  searchTimer = setTimeout(() => void runSearch(), SEARCH_DEBOUNCE_MS);
}

watch(searchProvider, () => {
  if (query.value.trim()) void runSearch();
});

// A token added or removed in Integrations while this view is open moves the search to a provider that works.
watch(availableProviders, connected => {
  const current = searchProvider.value;
  if (current !== "all" && !connected.includes(current) && connected.length) {
    searchProvider.value = preferredSearchProvider();
  }
});

const activeRepos = computed(() => (activeTab.value === "search" ? searchRepos.value : mineRepos.value));
const activeLoading = computed(() => (activeTab.value === "search" ? searchLoading.value : mineLoading.value));
const activeError = computed(() => (activeTab.value === "search" ? searchError.value : mineError.value));

const visibleRepos = computed(() => {
  const filtered = filterCandidates(activeRepos.value, {
    visibility: visibility.value,
    role: roleFilter.value,
    localFilter: localFilter.value,
  });
  const rankingQuery = activeTab.value === "search" ? `${searchedQuery.value} ${localFilter.value}` : localFilter.value;
  return sortCandidates(filtered, rankingQuery, sortMode.value);
});

const visibleGroups = computed(() => groupCandidates(visibleRepos.value));
const selectedRepos = computed(() => Object.values(selected.value));
const selectedCount = computed(() => selectedRepos.value.length);
const allVisibleSelected = computed(() => visibleRepos.value.length > 0 && visibleRepos.value.every(repo => !!selected.value[repo.id]));

function isSelected(repo: OrganisationRepoCandidate): boolean {
  return !!selected.value[repo.id];
}

function toggleRepo(repo: OrganisationRepoCandidate): void {
  if (selected.value[repo.id]) delete selected.value[repo.id];
  else selected.value[repo.id] = repo;
}

function setSelected(repos: OrganisationRepoCandidate[], value: boolean): void {
  for (const repo of repos) {
    if (value) selected.value[repo.id] = repo;
    else delete selected.value[repo.id];
  }
}

function toggleVisible(): void {
  setSelected(visibleRepos.value, !allVisibleSelected.value);
}

function selectAdminVisible(): void {
  setSelected(visibleRepos.value.filter(repo => roleFilterMatches(repo.viewerRole, "admin")), true);
}

function clearSelection(): void {
  selected.value = {};
}

function groupSelected(repos: OrganisationRepoCandidate[]): boolean {
  return repos.length > 0 && repos.every(repo => !!selected.value[repo.id]);
}

function roleBadgeClass(repo: OrganisationRepoCandidate): string {
  if (repo.accessSource === "public" || repo.viewerRole === "public") return "bg-[var(--secondary)] text-[var(--muted-foreground)]";
  if (roleFilterMatches(repo.viewerRole, "admin")) return "bg-[var(--primary)]/15 text-[var(--primary)]";
  if (repo.viewerRole === "write") return "border border-[#10b981]/60 text-[var(--foreground)]";
  return "bg-[var(--secondary)] text-[var(--foreground)]";
}

async function copyCloneUrl(repo: OrganisationRepoCandidate): Promise<void> {
  try {
    await navigator.clipboard.writeText(resolveCandidateCloneUrl(repo, settings.value.protocol));
    toast.success("Clone URL copied.");
  } catch {
    toast.error("Failed to copy clone URL.");
  }
}

function openRepository(url: string, label: string): void {
  if (!url) return;
  if (props.confirmExternalLinks && !window.confirm(`Open ${label} in your browser?`)) return;
  openUrl(url).catch(() => toast.error("Failed to open repository URL."));
}

// ---------------------------------------------------------------------------
// Paste links
// ---------------------------------------------------------------------------

interface LinkRowState {
  row: LinkRow;
  link: ParsedRepositoryLink | null;
  state: "empty" | "valid" | "invalid" | "duplicate";
}

const linkStates = computed<LinkRowState[]>(() => {
  const seen = new Set<string>();
  return linkRows.value.map(row => {
    const value = row.value.trim();
    if (!value) return { row, link: null, state: "empty" };
    const link = parseRepositoryLink(value);
    if (!link) return { row, link: null, state: "invalid" };
    if (seen.has(link.id)) return { row, link, state: "duplicate" };
    seen.add(link.id);
    return { row, link, state: "valid" };
  });
});

const validLinks = computed(() => linkStates.value.filter(item => item.state === "valid").map(item => item.link!));
const invalidLinkCount = computed(() => linkStates.value.filter(item => item.state === "invalid").length);

function setLinkInput(element: unknown, index: number): void {
  if (element instanceof HTMLInputElement) linkInputs.value[index] = element;
}

async function focusLinkRow(index: number): Promise<void> {
  await nextTick();
  linkInputs.value[index]?.focus();
}

function addLinkRow(afterIndex = linkRows.value.length - 1, value = ""): number {
  rowKey += 1;
  const index = Math.min(afterIndex + 1, linkRows.value.length);
  linkRows.value.splice(index, 0, { key: rowKey, value });
  return index;
}

function addAnotherLink(): void {
  const lastIndex = linkRows.value.length - 1;
  const last = linkRows.value[lastIndex];
  if (last && !last.value.trim()) {
    void focusLinkRow(lastIndex);
    return;
  }
  void focusLinkRow(addLinkRow(lastIndex));
}

function insertPastedLinks(index: number, text: string): boolean {
  const tokens = splitPastedRepositoryText(text);
  if (tokens.length <= 1) return false;
  const current = linkRows.value[index];
  if (!current) return false;
  let remaining = tokens;
  if (!current.value.trim()) {
    current.value = tokens[0]!;
    remaining = tokens.slice(1);
  }
  let insertAt = index;
  for (const token of remaining) insertAt = addLinkRow(insertAt, token);
  // Leave an empty row ready for the next link.
  void focusLinkRow(addLinkRow(linkRows.value.length - 1));
  return true;
}

function onLinkPaste(event: ClipboardEvent, index: number): void {
  const text = event.clipboardData?.getData("text") ?? "";
  if (insertPastedLinks(index, text)) event.preventDefault();
}

function onLinkEnter(index: number): void {
  const row = linkRows.value[index];
  if (!row?.value.trim()) return;
  if (index === linkRows.value.length - 1) addLinkRow(index);
  void focusLinkRow(index + 1);
}

function onLinkBackspace(event: KeyboardEvent, index: number): void {
  const row = linkRows.value[index];
  if (!row || row.value || linkRows.value.length <= 1) return;
  event.preventDefault();
  removeLinkRow(index);
  void focusLinkRow(Math.max(0, index - 1));
}

function removeLinkRow(index: number): void {
  if (linkRows.value.length <= 1) {
    linkRows.value[0]!.value = "";
    return;
  }
  linkRows.value.splice(index, 1);
}

function clearLinks(): void {
  rowKey += 1;
  linkRows.value = [{ key: rowKey, value: "" }];
  void focusLinkRow(0);
}

async function pasteFromClipboard(): Promise<void> {
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) {
      toast.info("The clipboard is empty.");
      return;
    }
    const lastIndex = linkRows.value.length - 1;
    const last = linkRows.value[lastIndex]!;
    if (!insertPastedLinks(lastIndex, text)) {
      if (last.value.trim()) addLinkRow(lastIndex, text.trim());
      else last.value = text.trim();
    }
  } catch {
    toast.error("Clipboard access was denied. Paste with Ctrl+V instead.");
  }
}

// ---------------------------------------------------------------------------
// Destination and cloning
// ---------------------------------------------------------------------------

const destinationValid = computed(() => !!props.destination.trim());
const destinationForeign = computed(() => destinationValid.value && !isDirectoryForPlatform(props.destination));

const destinationPreview = computed(() => {
  const base = props.destination.trim();
  if (!base) return "";
  const sample = activeTab.value === "links"
    ? validLinks.value[0]
    : selectedRepos.value[0] ?? visibleRepos.value[0];
  const owner = sample ? ("ownerName" in sample ? sample.ownerName : sample.owner) : "owner";
  const name = sample ? ("repoName" in sample ? sample.repoName : sample.name) : "repository";
  return joinDirectory(cloneParentFolder(base, owner, settings.value.groupByOwner), name);
});

async function browseDestination(): Promise<void> {
  const chosen = await openDialog({ directory: true, multiple: false, title: "Select base folder for batch clone" });
  if (chosen && !Array.isArray(chosen)) destinationModel.value = chosen;
}

async function useDefaultDestination(): Promise<void> {
  const directory = await platformDefaultRepositoryDirectory();
  if (directory) destinationModel.value = directory;
}

const pendingTargets = computed(() => {
  if (activeTab.value === "links") {
    return validLinks.value.map(link => ({ id: link.id, label: link.label, owner: link.owner, url: resolveLinkCloneUrl(link, settings.value.protocol), provider: link.provider }));
  }
  return selectedRepos.value.map(repo => ({ id: repo.id, label: repo.fullName, owner: repo.ownerName, url: resolveCandidateCloneUrl(repo, settings.value.protocol), provider: repo.provider }));
});

const cloneButtonLabel = computed(() => {
  const count = pendingTargets.value.length;
  const noun = count === 1 ? "repository" : "repositories";
  return activeTab.value === "links" ? `Clone ${count} ${noun}` : `Clone selected (${count})`;
});

const queueSummary = computed(() => {
  const items = queue.value;
  return {
    total: items.length,
    finished: items.filter(item => item.status !== "queued" && item.status !== "cloning").length,
    done: items.filter(item => item.status === "done").length,
    skipped: items.filter(item => item.status === "skipped").length,
    failed: items.filter(item => item.status === "failed").length,
  };
});

const queuePercent = computed(() => {
  const items = queue.value;
  if (!items.length) return 0;
  const total = items.reduce((sum, item) => sum + (item.status === "queued" ? 0 : item.status === "cloning" ? item.percent : 100), 0);
  return Math.round(total / items.length);
});

function tokenForTarget(url: string, provider: string): string | null {
  if (isSshCloneUrl(url)) return null;
  return (ORGANISATION_PROVIDERS as string[]).includes(provider) ? props.tokenFor(provider as OrganisationProvider) : null;
}

async function startProgressListener(): Promise<void> {
  try {
    unlistenProgress?.();
    unlistenProgress = await listen<{ url: string; percent: number; message?: string }>("clone-progress", event => {
      const url = normalizeCloneUrl(event.payload?.url ?? "").toLowerCase();
      const item = queue.value.find(entry => entry.status === "cloning" && entry.url.toLowerCase() === url);
      if (item) item.percent = Math.max(item.percent, Math.min(99, event.payload.percent || 0));
    });
  } catch {
    unlistenProgress = null;
  }
}

async function processQueue(): Promise<void> {
  cloneRunning.value = true;
  await startProgressListener();
  try {
    const result = await runCloneQueue(
      queue.value,
      settings.value.concurrency,
      item => invoke<string>("clone_repo", {
        url: item.url,
        path: item.parent,
        shallow: settings.value.shallow,
        folderName: null,
        token: item.token,
      }),
      () => { queue.value = [...queue.value]; },
    );
    const parts = [`${result.done} cloned`];
    if (result.skipped) parts.push(`${result.skipped} already present`);
    if (result.failed) parts.push(`${result.failed} failed`);
    if (result.failed) toast.warning(`Batch clone finished: ${parts.join(", ")}.`);
    else toast.success(`Batch clone finished: ${parts.join(", ")}.`);
    if (!result.failed && props.clearAfterClone) {
      if (activeTab.value === "links") clearLinks();
      else clearSelection();
    }
  } finally {
    cloneRunning.value = false;
    unlistenProgress?.();
    unlistenProgress = null;
  }
}

async function startClone(): Promise<void> {
  if (cloneRunning.value) return;
  const targets = pendingTargets.value;
  if (!targets.length) {
    toast.warning(activeTab.value === "links" ? "Add at least one repository link first." : "Select at least one repository for cloning.");
    return;
  }
  const destination = props.destination.trim();
  if (!destination) {
    toast.error("Choose a destination folder first.");
    return;
  }
  rememberCloneDirectory(destination);
  queue.value = targets.map(target => ({
    id: target.id,
    label: target.label,
    url: normalizeCloneUrl(target.url),
    parent: cloneParentFolder(destination, target.owner, settings.value.groupByOwner),
    token: tokenForTarget(target.url, target.provider),
    status: "queued",
    percent: 0,
    message: "Waiting…",
  }));
  await processQueue();
}

async function retryFailed(): Promise<void> {
  if (cloneRunning.value) return;
  let retried = 0;
  for (const item of queue.value) {
    if (item.status === "failed") {
      item.status = "queued";
      item.percent = 0;
      item.message = "Waiting…";
      retried += 1;
    }
  }
  if (!retried) return;
  queue.value = [...queue.value];
  await processQueue();
}

function clearQueue(): void {
  if (!cloneRunning.value) queue.value = [];
}

// ---------------------------------------------------------------------------
// Saved searches (profiles)
// ---------------------------------------------------------------------------

function readProfiles(): OrganisationProfile[] {
  try {
    const parsed = JSON.parse(safeStorageGet(PROFILES_KEY) || "[]") as Partial<OrganisationProfile>[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(item => {
        const provider = String(item?.provider || "") as OrganisationProvider;
        if (!ORGANISATION_PROVIDERS.includes(provider)) return null;
        return {
          id: String(item?.id || ""),
          provider,
          organisation: String(item?.organisation || ""),
          team: String(item?.team || ""),
          repositoryFilter: String(item?.repositoryFilter || ""),
        } satisfies OrganisationProfile;
      })
      .filter((item): item is OrganisationProfile => !!item && item.id.length > 0 && item.organisation.length > 0);
  } catch {
    return [];
  }
}

function persistProfiles(): void {
  safeStorageSet(PROFILES_KEY, JSON.stringify(profiles.value));
}

function saveProfile(profile: Omit<OrganisationProfile, "id">): void {
  if (!profile.organisation.trim()) {
    toast.error("Organisation name is required.");
    return;
  }
  const duplicate = profiles.value.find(item =>
    item.provider === profile.provider
    && item.organisation.toLowerCase() === profile.organisation.toLowerCase()
    && item.team.toLowerCase() === profile.team.toLowerCase()
    && item.repositoryFilter.toLowerCase() === profile.repositoryFilter.toLowerCase());
  if (duplicate) {
    toast.info("That search is already saved.");
    return;
  }
  profiles.value = [{ ...profile, id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }, ...profiles.value].slice(0, 40);
  persistProfiles();
  toast.success("Search saved.");
}

function addProfileFromForm(): void {
  saveProfile({
    provider: profileProvider.value,
    organisation: profileName.value.trim(),
    team: profileTeam.value.trim(),
    repositoryFilter: profileFilter.value.trim(),
  });
  if (profileName.value.trim()) {
    profileName.value = "";
    profileTeam.value = "";
    profileFilter.value = "";
  }
}

function saveCurrentSearch(): void {
  const text = (searchedQuery.value || query.value).trim();
  const terms = text.split(/\s+/).filter(Boolean);
  if (!terms.length) {
    toast.warning("Search for an organisation before saving it.");
    return;
  }
  const provider = searchProvider.value === "all" ? (searchRepos.value[0]?.provider ?? "github") : searchProvider.value;
  saveProfile({ provider, organisation: terms[0]!, team: terms.slice(1).join(" "), repositoryFilter: localFilter.value.trim() });
}

function useProfile(profile: OrganisationProfile): void {
  const providerChanged = searchProvider.value !== profile.provider;
  query.value = [profile.organisation, profile.team].filter(Boolean).join(" ");
  localFilter.value = profile.repositoryFilter;
  activeTab.value = "search";
  // A provider change already searches through its watcher; avoid a second request.
  if (providerChanged) searchProvider.value = profile.provider;
  else void runSearch();
}

function removeProfile(id: string): void {
  profiles.value = profiles.value.filter(item => item.id !== id);
  persistProfiles();
}

onMounted(() => {
  if (activeTab.value === "mine") void loadMine();
});

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
  unlistenProgress?.();
});

defineExpose({ activeTab, loadMine, runSearch, startClone, linkRows, queue, selected });
</script>

<template>
  <div class="batch-clone space-y-3" data-testid="organisation-batch-clone">
    <div class="border border-[var(--border)] rounded-lg bg-[var(--popover)]/50">
      <div class="flex flex-wrap items-start justify-between gap-3 px-3.5 pt-3.5">
        <div class="min-w-0">
          <div class="flex items-center gap-2 text-[10px] font-semibold text-[var(--muted-foreground)] uppercase tracking-wider">
            <Users class="w-3.5 h-3.5" />
            Organisation Repositories
          </div>
          <p class="mt-1 text-[11px] text-[var(--muted-foreground)]">
            Pick repositories from your accounts, an organisation search or pasted links, then clone them together.
          </p>
        </div>
        <div v-if="selectedCount && activeTab !== 'links'" class="text-[10px] text-[var(--muted-foreground)]">
          {{ selectedCount }} selected
        </div>
      </div>

      <div class="mt-3 flex gap-1 overflow-x-auto border-b border-[var(--border)] px-2" role="tablist" aria-label="Batch clone source">
        <button
          v-for="(tab, index) in tabs"
          :key="tab.id"
          :ref="element => setTabButton(element, index)"
          type="button"
          role="tab"
          :data-option="tab.option"
          :data-tab="tab.id"
          :aria-selected="activeTab === tab.id"
          :tabindex="activeTab === tab.id ? 0 : -1"
          class="batch-tab relative -mb-px whitespace-nowrap px-3 py-2 text-xs font-medium border-b-2 transition-colors"
          :class="activeTab === tab.id
            ? 'border-[var(--primary)] text-[var(--foreground)]'
            : 'border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]'"
          @click="activeTab = tab.id"
          @focus="activeTab = tab.id"
          @keydown="onTabKeydown($event, index)"
        >
          {{ tab.label }}
        </button>
      </div>

      <div class="p-3.5 space-y-3">
        <p class="text-[11px] text-[var(--muted-foreground)]">{{ tabs.find(tab => tab.id === activeTab)?.hint }}</p>

        <!-- My repositories / organisation search -->
        <template v-if="activeTab === 'mine' || activeTab === 'search'">
          <div data-option="org-provider" class="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Provider">
            <button
              v-for="provider in [...ORGANISATION_PROVIDERS, 'all' as const]"
              :key="provider"
              type="button"
              class="px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              :class="(activeTab === 'search' ? searchProvider : mineProvider) === provider
                ? 'bg-[var(--primary)]/15 border-[var(--primary)]/40 text-[var(--foreground)]'
                : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
              :disabled="provider !== 'all' && !availableProviders.includes(provider)"
              :title="provider !== 'all' && !availableProviders.includes(provider) ? 'Connect this provider in Integrations first' : undefined"
              @click="activeTab === 'search' ? (searchProvider = provider) : (mineProvider = provider)"
            >
              {{ provider === 'all' ? 'All connected' : PROVIDER_LABELS[provider] }}
            </button>
          </div>

          <div v-if="activeTab === 'search'" class="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2">
            <div class="relative">
              <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-foreground)]" />
              <input
                v-model="query"
                data-testid="org-search-input"
                type="text"
                placeholder="Organisation, team or repository, e.g. acme api"
                class="w-full pl-8 pr-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                @input="scheduleSearch"
                @keydown.enter.prevent="runSearch()"
              />
            </div>
            <button
              type="button"
              class="inline-flex h-8 items-center gap-1.5 rounded px-3 text-xs font-medium bg-[var(--primary)] text-[var(--primary-foreground)] disabled:opacity-50"
              :disabled="searchLoading || !query.trim()"
              @click="runSearch()"
            >
              <Loader2 v-if="searchLoading" class="w-3.5 h-3.5 animate-spin" />
              <Search v-else class="w-3.5 h-3.5" />
              Search
            </button>
            <button
              type="button"
              class="inline-flex h-8 items-center gap-1.5 rounded px-3 text-xs bg-[var(--secondary)] text-[var(--foreground)] disabled:opacity-50"
              :disabled="!(searchedQuery || query).trim()"
              @click="saveCurrentSearch"
            >
              <Bookmark class="w-3.5 h-3.5" />
              Save search
            </button>
          </div>

          <div class="grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] gap-2">
            <input
              v-model="localFilter"
              data-option="org-filter"
              type="text"
              :placeholder="activeTab === 'search' ? 'Filter these results instantly' : 'Filter your repositories instantly'"
              class="px-3 py-1.5 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
            />
            <select v-model="roleFilter" data-option="org-role" aria-label="Your role" class="batch-select">
              <option value="any">Any role</option>
              <option value="admin">Owner / admin</option>
              <option value="contributor">Contributor or above</option>
            </select>
            <select v-model="visibility" data-option="org-visibility" aria-label="Visibility" class="batch-select">
              <option value="all">All visibility</option>
              <option value="private">Private only</option>
              <option value="public">Public only</option>
            </select>
            <select v-model="sortMode" aria-label="Sort" class="batch-select">
              <option value="relevance">Best match</option>
              <option value="stars-desc">Most stars</option>
              <option value="name-asc">Name A–Z</option>
            </select>
            <button
              type="button"
              class="inline-flex h-[30px] w-[30px] items-center justify-center rounded border border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)] disabled:opacity-50"
              :disabled="activeLoading"
              :title="activeTab === 'search' ? 'Search again (skip cache)' : 'Reload repositories (skip cache)'"
              :aria-label="activeTab === 'search' ? 'Search again' : 'Reload repositories'"
              @click="activeTab === 'search' ? runSearch(true) : loadMine(true)"
            >
              <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': activeLoading }" />
            </button>
          </div>

          <div v-if="activeError" class="rounded border border-[#ef4444]/30 bg-[#ef4444]/10 px-2.5 py-1.5 text-[11px] text-[var(--foreground)]" role="alert">
            {{ activeError }}
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div class="flex flex-wrap items-center gap-3">
              <button type="button" class="text-[var(--primary)] hover:underline disabled:opacity-50 disabled:no-underline" :disabled="!visibleRepos.length" @click="toggleVisible">
                {{ allVisibleSelected ? 'Clear visible' : 'Select visible' }}
              </button>
              <button type="button" class="text-[var(--primary)] hover:underline disabled:opacity-50 disabled:no-underline" :disabled="!visibleRepos.length" @click="selectAdminVisible">
                Select where I'm admin
              </button>
              <button v-if="selectedCount" type="button" class="text-[var(--muted-foreground)] hover:text-[var(--foreground)]" @click="clearSelection">
                Clear selection
              </button>
            </div>
            <span class="text-[var(--muted-foreground)]">
              {{ selectedCount }} selected · {{ visibleRepos.length }} shown of {{ activeRepos.length }}
            </span>
          </div>

          <div class="border border-[var(--border)] rounded max-h-[320px] overflow-y-auto bg-[var(--card)]/50" :aria-busy="activeLoading">
            <div v-if="activeLoading && !activeRepos.length" class="flex items-center gap-2 p-3 text-[11px] text-[var(--muted-foreground)]">
              <Loader2 class="w-3.5 h-3.5 animate-spin" />
              {{ activeTab === 'search' ? 'Searching…' : 'Loading your repositories…' }}
            </div>
            <div v-else-if="!visibleRepos.length" class="p-3 text-[11px] text-[var(--muted-foreground)]">
              <template v-if="activeTab === 'search' && !searchedQuery">Type an organisation or repository name to search.</template>
              <template v-else-if="activeRepos.length">No repositories match the filters.</template>
              <template v-else-if="activeTab === 'search'">No repositories found. Check the spelling or try another provider.</template>
              <template v-else>No repositories loaded yet.</template>
            </div>
            <div v-else class="divide-y divide-[var(--border)]">
              <section v-for="group in visibleGroups" :key="group.key">
                <header class="sticky top-0 z-[1] flex items-center justify-between gap-2 bg-[var(--card)] px-2.5 py-1.5">
                  <div class="flex min-w-0 items-center gap-1.5">
                    <span class="truncate text-[11px] font-semibold text-[var(--foreground)]">{{ group.ownerName }}</span>
                    <span class="rounded bg-[var(--secondary)] px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-[var(--muted-foreground)]">{{ PROVIDER_LABELS[group.provider] }}</span>
                    <span class="text-[10px] text-[var(--muted-foreground)]">{{ group.repos.length }} repos<template v-if="group.adminCount"> · {{ group.adminCount }} admin</template></span>
                  </div>
                  <button
                    type="button"
                    class="shrink-0 rounded px-2 py-0.5 text-[10px] bg-[var(--secondary)] text-[var(--foreground)] hover:opacity-90"
                    @click="setSelected(group.repos, !groupSelected(group.repos))"
                  >
                    {{ groupSelected(group.repos) ? 'Clear group' : 'Select group' }}
                  </button>
                </header>
                <label
                  v-for="repo in group.repos"
                  :key="repo.id"
                  class="flex cursor-pointer items-start gap-2.5 px-2.5 py-2 hover:bg-[var(--secondary)]/40"
                  :class="{ 'bg-[var(--primary)]/8': isSelected(repo) }"
                >
                  <input type="checkbox" class="mt-0.5" :checked="isSelected(repo)" :aria-label="`Select ${repo.fullName}`" @change="toggleRepo(repo)" />
                  <div class="min-w-0 flex-1">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <span class="truncate text-[11px] font-medium text-[var(--foreground)]">{{ repo.repoName }}</span>
                      <Lock v-if="repo.isPrivate" class="h-3 w-3 shrink-0 text-[var(--muted-foreground)]" aria-label="Private" />
                      <span class="shrink-0 rounded px-1 text-[9px] uppercase leading-4 tracking-wide" :class="roleBadgeClass(repo)" :title="`Your access: ${viewerRoleLabel(repo.viewerRole)}`">
                        {{ viewerRoleLabel(repo.viewerRole) }}
                      </span>
                    </div>
                    <div class="truncate text-[10px] text-[var(--muted-foreground)]">{{ repo.description || repo.fullName }}</div>
                  </div>
                  <div class="flex shrink-0 items-center gap-1 text-[10px] text-[var(--muted-foreground)]">
                    <span v-if="repo.stars" class="inline-flex items-center gap-0.5 pr-1"><Star class="h-3 w-3" />{{ repo.stars }}</span>
                    <button type="button" class="batch-icon-btn" :title="`Copy ${settings.protocol.toUpperCase()} clone URL`" aria-label="Copy clone URL" @click.prevent="copyCloneUrl(repo)">
                      <Copy class="h-3.5 w-3.5" />
                    </button>
                    <button type="button" class="batch-icon-btn" title="Open in browser" aria-label="Open in browser" @click.prevent="openRepository(repo.webUrl, repo.fullName)">
                      <ExternalLink class="h-3.5 w-3.5" />
                    </button>
                  </div>
                </label>
              </section>
            </div>
          </div>
        </template>

        <!-- Paste links -->
        <template v-else-if="activeTab === 'links'">
          <ol class="space-y-1.5" aria-label="Repository links">
            <li v-for="(item, index) in linkStates" :key="item.row.key" class="flex items-start gap-2">
              <span class="mt-2 w-5 shrink-0 text-right text-[10px] tabular-nums text-[var(--muted-foreground)]">{{ index + 1 }}.</span>
              <div class="min-w-0 flex-1">
                <input
                  :ref="element => setLinkInput(element, index)"
                  v-model="item.row.value"
                  :data-option="index === 0 ? 'org-manual-input' : undefined"
                  type="text"
                  spellcheck="false"
                  autocomplete="off"
                  :placeholder="index === 0 ? 'https://github.com/acme/api, git@host:team/repo.git or acme/api' : 'Paste another repository link'"
                  class="w-full px-3 py-1.5 bg-[var(--input-background)] border rounded text-xs font-mono text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] placeholder:font-sans focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  :class="item.state === 'invalid' ? 'border-[#ef4444]/60' : item.state === 'duplicate' ? 'border-[#f59e0b]/60' : 'border-[var(--border)]'"
                  :aria-invalid="item.state === 'invalid'"
                  @paste="onLinkPaste($event, index)"
                  @keydown.enter.prevent="onLinkEnter(index)"
                  @keydown.backspace="onLinkBackspace($event, index)"
                />
                <div v-if="item.state === 'valid' && item.link" class="mt-0.5 flex items-center gap-1.5 text-[10px] text-[var(--muted-foreground)]">
                  <CircleCheck class="h-3 w-3 text-[#10b981]" />
                  <span class="rounded bg-[var(--secondary)] px-1 uppercase tracking-wide">{{ item.link.provider }}</span>
                  <span class="truncate">{{ item.link.label }}</span>
                </div>
                <div v-else-if="item.state === 'invalid'" class="mt-0.5 text-[10px] text-[#ef4444]" role="status">
                  Not a repository link. Use a repository URL, an SSH remote, owner/repo or a local path.
                </div>
                <div v-else-if="item.state === 'duplicate'" class="mt-0.5 text-[10px] text-[#d97706]" role="status">
                  Already in the list — it will be cloned once.
                </div>
              </div>
              <button
                type="button"
                class="batch-icon-btn mt-1"
                :aria-label="`Remove link ${index + 1}`"
                title="Remove"
                @click="removeLinkRow(index)"
              >
                <X class="h-3.5 w-3.5" />
              </button>
            </li>
          </ol>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" class="inline-flex items-center gap-1.5 rounded border border-dashed border-[var(--border)] px-2.5 py-1.5 text-[11px] text-[var(--foreground)] hover:bg-[var(--secondary)]" @click="addAnotherLink">
              <Plus class="h-3.5 w-3.5" />
              Add another link
            </button>
            <button type="button" class="inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]" @click="pasteFromClipboard">
              <ClipboardPaste class="h-3.5 w-3.5" />
              Paste from clipboard
            </button>
            <button v-if="linkRows.length > 1 || linkRows[0]?.value" type="button" class="inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]" @click="clearLinks">
              <Trash2 class="h-3.5 w-3.5" />
              Clear all
            </button>
            <span class="ml-auto text-[11px] text-[var(--muted-foreground)]">
              {{ validLinks.length }} ready<template v-if="invalidLinkCount"> · {{ invalidLinkCount }} invalid</template>
            </span>
          </div>
          <p class="text-[10px] text-[var(--muted-foreground)]">
            <Link2 class="inline h-3 w-3 align-[-2px]" />
            Press Enter for the next row. Browser links such as <code>/tree/main</code> or <code>/-/blob/…</code> and trailing slashes are cleaned up automatically.
          </p>
        </template>

        <!-- Saved searches -->
        <template v-else>
          <div class="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
            <select v-model="profileProvider" aria-label="Provider" class="batch-select">
              <option v-for="provider in ORGANISATION_PROVIDERS" :key="provider" :value="provider">{{ PROVIDER_LABELS[provider] }}</option>
            </select>
            <input v-model="profileName" type="text" placeholder="Organisation or project" class="batch-input" @keydown.enter.prevent="addProfileFromForm" />
            <input v-model="profileTeam" type="text" placeholder="Team (optional)" class="batch-input" @keydown.enter.prevent="addProfileFromForm" />
            <input v-model="profileFilter" type="text" placeholder="Repo filter (optional)" class="batch-input" @keydown.enter.prevent="addProfileFromForm" />
            <button type="button" class="inline-flex h-8 items-center gap-1.5 rounded px-3 text-xs font-medium bg-[var(--primary)] text-[var(--primary-foreground)]" @click="addProfileFromForm">
              <Plus class="w-3.5 h-3.5" />
              Save
            </button>
          </div>
          <div class="border border-[var(--border)] rounded max-h-[240px] overflow-y-auto bg-[var(--card)]/50">
            <div v-if="!profiles.length" class="p-3 text-[11px] text-[var(--muted-foreground)]">
              No saved searches yet. Save one here or with “Save search” after searching an organisation.
            </div>
            <div v-else class="divide-y divide-[var(--border)]">
              <div v-for="profile in profiles" :key="profile.id" class="flex items-center justify-between gap-2 px-2.5 py-2">
                <div class="min-w-0">
                  <div class="truncate text-[11px] font-medium text-[var(--foreground)]">
                    {{ profile.organisation }}
                    <span class="text-[var(--muted-foreground)]">· {{ PROVIDER_LABELS[profile.provider] }}</span>
                  </div>
                  <div class="truncate text-[10px] text-[var(--muted-foreground)]">
                    {{ [profile.organisation, profile.team].filter(Boolean).join(' ') }}<template v-if="profile.repositoryFilter"> · filter “{{ profile.repositoryFilter }}”</template>
                  </div>
                </div>
                <div class="flex shrink-0 items-center gap-1">
                  <button type="button" class="rounded px-2 py-1 text-[10px] bg-[var(--secondary)] text-[var(--foreground)]" @click="useProfile(profile)">Open</button>
                  <button type="button" class="rounded px-2 py-1 text-[10px] bg-[#ef4444]/15 text-[#ef4444]" @click="removeProfile(profile.id)">Delete</button>
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- Clone settings + action -->
    <div v-if="activeTab !== 'profiles'" class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
      <div class="text-[10px] font-semibold text-[var(--muted-foreground)] uppercase tracking-wider">Clone settings</div>

      <div class="space-y-1">
        <div class="flex items-center gap-2">
          <input
            v-model="destinationModel"
            data-option="org-folder"
            type="text"
            placeholder="Folder that will contain the cloned repositories"
            aria-label="Destination folder"
            class="flex-1 min-w-0 px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
          />
          <button type="button" class="inline-flex h-8 items-center gap-1.5 rounded px-3 text-xs bg-[var(--secondary)] text-[var(--foreground)]" @click="browseDestination">
            <FolderOpen class="w-3.5 h-3.5" />
            Browse
          </button>
          <button type="button" class="inline-flex h-8 items-center rounded px-2.5 text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]" title="Use the default folder in your home directory" @click="useDefaultDestination">
            Default
          </button>
        </div>
        <p v-if="destinationForeign" class="text-[10px] text-[#d97706]" role="status">
          This path looks like it belongs to another operating system. Choose a folder on this computer.
        </p>
        <p v-else-if="destinationPreview" class="truncate text-[10px] text-[var(--muted-foreground)]" :title="destinationPreview">
          Clones into <code>{{ destinationPreview }}</code>
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px] text-[var(--foreground)]">
        <div data-option="org-protocol" class="inline-flex rounded border border-[var(--border)] p-0.5" role="radiogroup" aria-label="Clone protocol">
          <button
            v-for="protocol in (['https', 'ssh'] as const)"
            :key="protocol"
            type="button"
            role="radio"
            :aria-checked="settings.protocol === protocol"
            class="rounded px-2.5 py-1 text-[11px] font-medium uppercase transition-colors"
            :class="settings.protocol === protocol ? 'bg-[var(--primary)] text-[var(--primary-foreground)]' : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'"
            @click="settings.protocol = protocol"
          >
            {{ protocol }}
          </button>
        </div>
        <label class="inline-flex items-center gap-1.5" title="Only the latest commit is downloaded (git clone --depth 1)">
          <input v-model="settings.shallow" type="checkbox" />
          Shallow clone
        </label>
        <label class="inline-flex items-center gap-1.5" title="Clone into <folder>/<owner>/<repository>">
          <input v-model="settings.groupByOwner" type="checkbox" />
          Folder per organisation
        </label>
        <label class="inline-flex items-center gap-1.5">
          Parallel
          <select v-model.number="settings.concurrency" aria-label="Parallel clones" class="batch-select !py-1">
            <option v-for="n in 4" :key="n" :value="n">{{ n }}</option>
          </select>
        </label>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          class="inline-flex h-8 items-center gap-1.5 rounded px-3.5 text-xs font-semibold bg-[#059669] text-white disabled:opacity-50"
          :disabled="cloneRunning || !pendingTargets.length || !destinationValid"
          @click="startClone"
        >
          <Loader2 v-if="cloneRunning" class="w-3.5 h-3.5 animate-spin" />
          {{ cloneButtonLabel }}
        </button>
        <span v-if="!destinationValid" class="text-[11px] text-[var(--muted-foreground)]">Choose a destination folder first.</span>
        <span v-else-if="!pendingTargets.length" class="text-[11px] text-[var(--muted-foreground)]">
          {{ activeTab === 'links' ? 'Add at least one repository link.' : 'Select at least one repository.' }}
        </span>
      </div>

      <div v-if="queue.length" class="rounded border border-[var(--border)] bg-[var(--card)]/60" aria-live="polite">
        <div class="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2">
          <span class="text-[11px] font-medium text-[var(--foreground)]">
            {{ queueSummary.finished }} / {{ queueSummary.total }} finished
            <span class="font-normal text-[var(--muted-foreground)]">
              · {{ queueSummary.done }} cloned<template v-if="queueSummary.skipped"> · {{ queueSummary.skipped }} skipped</template><template v-if="queueSummary.failed"> · {{ queueSummary.failed }} failed</template>
            </span>
          </span>
          <div class="flex items-center gap-1">
            <button v-if="queueSummary.failed && !cloneRunning" type="button" class="inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] bg-[var(--secondary)] text-[var(--foreground)]" @click="retryFailed">
              <RotateCcw class="h-3 w-3" />
              Retry failed
            </button>
            <button v-if="!cloneRunning" type="button" class="rounded px-2 py-1 text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]" @click="clearQueue">Dismiss</button>
          </div>
        </div>
        <div class="mx-2.5 mb-2 h-1 overflow-hidden rounded bg-[var(--secondary)]">
          <div class="h-full bg-[var(--primary)] transition-[width] duration-300" :style="{ width: queuePercent + '%' }" />
        </div>
        <ul class="max-h-[180px] overflow-y-auto divide-y divide-[var(--border)]">
          <li v-for="item in queue" :key="item.id" class="flex items-start gap-2 px-2.5 py-1.5 text-[11px]">
            <Loader2 v-if="item.status === 'cloning'" class="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-[var(--primary)]" />
            <CircleCheck v-else-if="item.status === 'done'" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#10b981]" />
            <CircleMinus v-else-if="item.status === 'skipped'" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#d97706]" />
            <CircleX v-else-if="item.status === 'failed'" class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#ef4444]" />
            <CircleDashed v-else class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--muted-foreground)]" />
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate font-medium text-[var(--foreground)]">{{ item.label }}</span>
                <span v-if="item.status === 'cloning' && item.percent" class="shrink-0 tabular-nums text-[10px] text-[var(--muted-foreground)]">{{ item.percent }}%</span>
              </div>
              <div class="truncate text-[10px] text-[var(--muted-foreground)]" :title="item.message">{{ item.message }}</div>
            </div>
          </li>
        </ul>
      </div>
    </div>
  </div>
</template>

<style scoped>
.batch-select {
  padding: 0.375rem 0.5rem;
  font-size: 11px;
  border-radius: 0.25rem;
  background: var(--input-background);
  border: 1px solid var(--border);
  color: var(--foreground);
}
.batch-select:focus {
  outline: none;
  box-shadow: 0 0 0 1px var(--ring);
}
.batch-input {
  padding: 0.5rem 0.75rem;
  font-size: 0.75rem;
  border-radius: 0.25rem;
  background: var(--input-background);
  border: 1px solid var(--border);
  color: var(--foreground);
  min-width: 0;
}
.batch-input::placeholder {
  color: var(--muted-foreground);
}
.batch-input:focus {
  outline: none;
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--ring) 40%, transparent);
}
.batch-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  border-radius: 0.25rem;
  color: var(--muted-foreground);
}
.batch-icon-btn:hover {
  color: var(--foreground);
  background: var(--secondary);
}
.batch-tab:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
</style>
