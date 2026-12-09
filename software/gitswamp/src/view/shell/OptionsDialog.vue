<script setup lang="ts">
import { secretDetectorEnabled, storeSecretDetectorEnabled } from "@/shared/config/secretDetectorPreferences";
import { computed, nextTick, onMounted, onUnmounted, ref, useId, watch } from "vue";
import { searchSettings, type SettingResult, type IntegrationPlatform, type OptionsSection } from "@/features/shell/optionsSearch";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  APP_THEME_OPTIONS,
  applyAppPalettePreference,
  applyThemeModePreference,
  getStoredAppPalettePreference,
  getStoredThemeModePreference,
  storeAppPalettePreference,
  storeThemeModePreference,
  type AppPalettePreference,
  type AppThemeOption,
  type ThemeModePreference,
} from "@/shared/themePreferences";
import {
  getStoredCommitAnalyzerSettings,
  updateCommitAnalyzerSettings,
} from "@/shared/config/commitAnalyzerPreferences";
import {
  getStoredSmartGitignoreWizardEnabled,
  storeSmartGitignoreWizardEnabled,
} from "@/shared/config/gitignoreWizardPreferences";
import {
  getStoredBugAutopsyEnabled,
  storeBugAutopsyEnabled,
} from "@/shared/config/bugAutopsyPreferences";
import {
  getStoredIdentityGuardEnabled,
  storeIdentityGuardEnabled,
} from "@/shared/config/identityGuardPreferences";
import {
  getStoredDestructiveUndoEnabled,
  storeDestructiveUndoEnabled,
} from "@/shared/config/undoPreferences";
import {
  getStoredAllowEmptyCommit,
  storeAllowEmptyCommit,
} from "@/shared/config/emptyCommitPreferences";
import {
  getStoredGithubAvatarsEnabled,
  storeGithubAvatarsEnabled,
} from "@/shared/config/githubAvatarPreferences";
import {
  BACKGROUND_MAINTENANCE_EVENT,
  DEFAULT_BACKGROUND_MAINTENANCE_SETTINGS,
  getStoredBackgroundMaintenanceSettings,
  storeBackgroundMaintenanceSettings,
  type BackgroundMaintenanceSettings,
} from "@/shared/config/backgroundMaintenancePreferences";
import { useGit } from "@/domain/git/UseGit";
import { useToast } from "@/shared/notifications/useToast";
import { useAppUpdate } from "@/features/updater/useAppUpdate";
import AppUpdatePanel from "@/features/updater/AppUpdatePanel.vue";
import { visualiseOperationsEnabled, storeVisualiseOperations } from "@/shared/config/visualiseOperationsPreferences";
import AppButton from "@/shared/ui/AppButton.vue";
import { defaultRepositoryDirectory, rememberCloneDirectory } from "@/view/repository/repositoryDirectory";
import DesktopPetSettings from "@/features/shell/DesktopPetSettings.vue";
import AzureDevOpsIcon from "@/shared/ui/AzureDevOpsIcon.vue";
import BitbucketIcon from "@/shared/ui/BitbucketIcon.vue";
import CloseIconButton from "@/shared/ui/CloseIconButton.vue";
import {
  Check,
  ExternalLink,
  Building2,
  GitBranch,
  KeyRound,
  Layout,
  Loader2,
  Monitor,
  Moon,
  Sun,
  FlaskConical,
  PlugZap,
  RefreshCw,
  Search,
  Settings2,
  Shield,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from "lucide-vue-next";
type FontSizePreference = "tiny" | "small" | "medium" | "largest" | "huge" | "xlarge" | "xxlarge" | "xxxlarge" | "xxxxlarge";
type OrganisationProvider = "github" | "gitlab" | "bitbucket" | "azure";
type OrganisationSearchProvider = OrganisationProvider | "all";
type OrganisationVisibilityFilter = "all" | "private" | "public";
type OrganisationSortMode = "stars-desc" | "name-asc";
type OrganisationCloneMode = "search" | "links";
type OrganisationViewerRole = "owner" | "admin" | "maintain" | "write" | "read" | "public";
type BackgroundMaintenancePreset = "quiet" | "guard" | "speed" | "off";

interface GithubRepo {
  full_name: string;
  clone_url: string;
  description: string;
  is_private: boolean;
  stars: number;
  owner_login?: string;
  owner_type?: string;
  viewer_login?: string;
  is_public_search_result?: boolean;
  viewer_permission?: string;
}

interface GitlabRepo {
  full_name: string;
  path_with_namespace: string;
  clone_url_ssh: string;
  clone_url_https: string;
  description: string;
  is_private: boolean;
  stars: number;
}

interface BitbucketRepo {
  full_name: string;
  clone_url_ssh: string;
  clone_url_https: string;
  description: string;
  is_private: boolean;
  stars: number;
}

interface AzureRepo {
  full_name: string;
  clone_url_ssh: string;
  clone_url_https: string;
  description: string;
  is_private: boolean;
  stars: number;
}

interface GithubDeviceAuth {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

interface GithubSshKey {
  id: number;
  title: string;
  key: string;
  fingerprint?: string;
  created_at?: string;
}

interface BitbucketSshKey {
  uuid: string;
  label: string;
  key: string;
  fingerprint: string;
  created_on: string;
}

interface OrganisationRepoCandidate {
  id: string;
  provider: OrganisationProvider;
  fullName: string;
  ownerName: string;
  repoName: string;
  ownerType: "organization" | "user" | "project";
  accessSource: "connected" | "public";
  cloneUrlHttps: string;
  cloneUrlSsh: string;
  webUrl: string;
  description: string;
  isPrivate: boolean;
  stars: number;
  viewerRole: OrganisationViewerRole;
}

interface OrganisationManualRepo {
  id: string;
  label: string;
  provider: OrganisationProvider | "git";
  cloneUrlHttps: string;
  cloneUrlSsh: string;
  webUrl: string;
  isPrivate: boolean;
}

interface OrganisationProfile {
  id: string;
  provider: OrganisationProvider;
  organisation: string;
  team: string;
  repositoryFilter: string;
}

const props = defineProps<{
  gitPath?: string;
  initialSection?: OptionsSection;
}>();

const emit = defineEmits<{
  close: [];
}>();

const git = useGit();
const toast = useToast();
const appUpdate = useAppUpdate();
const updateStatus = appUpdate.status;
const updateInfo = appUpdate.info;
const updateError = appUpdate.errorMessage;

const activeSection = ref<OptionsSection>(props.initialSection || "integrations");
const activePlatform = ref<IntegrationPlatform>("github");
const optionsScrollRef = ref<HTMLDivElement | null>(null);
const settingQuery = ref("");
const settingSearchOpen = ref(false);
const activeResult = ref(0);
const settingResults = computed(() => searchSettings(settingQuery.value));
const settingsResultsId = useId();
let highlightTimer: ReturnType<typeof setTimeout> | undefined;
let highlightedOption: HTMLElement | undefined;

watch(settingQuery, () => { activeResult.value = 0; settingSearchOpen.value = true; });
onUnmounted(() => clearTimeout(highlightTimer));

async function moveSettingResult(direction: number) {
  settingSearchOpen.value = true;
  activeResult.value = Math.min(Math.max(0, activeResult.value + direction), Math.max(0, settingResults.value.length - 1));
  await nextTick();
  document.getElementById(`${settingsResultsId}-${activeResult.value}`)?.scrollIntoView({ block: "nearest" });
}

async function jumpToSetting(result?: SettingResult) {
  if (!result) return;
  activeSection.value = result.section;
  if (result.platform) activePlatform.value = result.platform;
  settingSearchOpen.value = false;
  await nextTick();
  const anchor = optionsScrollRef.value?.querySelector<HTMLElement>(`[data-option="${result.id}"]`);
  if (!anchor) return;
  clearTimeout(highlightTimer);
  highlightedOption?.classList.remove("option-highlight");
  highlightedOption = anchor;
  anchor.classList.add("option-highlight");
  if (!anchor.matches("button, input, select, textarea, [tabindex]")) anchor.tabIndex = -1;
  anchor.focus({ preventScroll: true });
  anchor.scrollIntoView({ block: "center", behavior: reducedMotion.value || window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  highlightTimer = setTimeout(() => { anchor.classList.remove("option-highlight"); }, 2500);
}
let isHydrating = true;

const appThemeOptions = APP_THEME_OPTIONS;
const darkThemeOptions = appThemeOptions.filter((theme) => theme.group === "dark");
const lightThemeOptions = appThemeOptions.filter((theme) => theme.group === "light");
const specialThemeOptions = appThemeOptions.filter((theme) => theme.group === "special");
const DEFAULT_DARK_PALETTE: AppPalettePreference = "default";
const DEFAULT_LIGHT_PALETTE: AppPalettePreference = "default-light";

const themeMode = ref<ThemeModePreference>("dark");
const appPalette = ref<AppPalettePreference>("default");
const fontSize = ref<FontSizePreference>("medium");
const generalFontSizePx = ref(18);
const compactMode = ref(false);
const dummyMode = ref(false);
const showAvatars = ref(true);
const githubAvatarsEnabled = ref(getStoredGithubAvatarsEnabled());
watch(githubAvatarsEnabled, storeGithubAvatarsEnabled);
const restoreSession = ref(true);
const reducedMotion = ref(false);
const wrapDiffLines = ref(false);
const showDiffLineNumbers = ref(true);
const notifyGitkeep = ref(true);
const smartGitignoreWizardEnabled = ref(true);
const secretDetection = ref(secretDetectorEnabled());
const bugAutopsyEnabled = ref(false);
const identityGuardEnabled = ref(false);
const destructiveUndoEnabled = ref(true);
const allowEmptyCommit = ref(false);
const commitAnalyzerEnabled = ref(true);
const disableGraphAnimations = ref(false);
const smoothGraphScroll = ref(false);
const autoFetchEnabled = ref(true);
const autoFetchIntervalMinutes = ref(3);
const backgroundHealthRefreshEnabled = ref(false);
const backgroundRemoteHygieneEnabled = ref(false);
const backgroundFocusSyncEnabled = ref(false);
const backgroundIdleOnlyEnabled = ref(false);
const backgroundStaleWorkReminderEnabled = ref(false);
const backgroundBehindBranchReminderEnabled = ref(false);
const backgroundLargeChangeReminderEnabled = ref(false);
const backgroundLargeChangeThreshold = ref(40);
const backgroundConflictReminderEnabled = ref(false);
const visualiseOperations = ref(visualiseOperationsEnabled());
watch(visualiseOperations, storeVisualiseOperations);
const backgroundCommitDetailsPreloadEnabled = ref(false);
const backgroundMaintenanceIntervalMinutes = ref(10);

const gitPathBusy = ref(false);
const installGitBusy = ref(false);

const organisationProvider = ref<OrganisationSearchProvider>("github");
const organisationQuery = ref("");
const organisationDestination = ref("");
const organisationCloneMode = ref<OrganisationCloneMode>("search");
const organisationRepos = ref<OrganisationRepoCandidate[]>([]);
const organisationSelectedRepoIds = ref<string[]>([]);
const organisationCloneProtocol = ref<"https" | "ssh">("https");
const organisationVisibilityFilter = ref<OrganisationVisibilityFilter>("all");
const organisationSortMode = ref<OrganisationSortMode>("stars-desc");
const organisationLocalFilter = ref("");
const organisationLoading = ref(false);
const organisationError = ref<string | null>(null);
const organisationCloneBusy = ref(false);
const organisationCloneDone = ref(0);
const organisationCloneFailed = ref(0);
const organisationAutoSelectConnected = ref(false);
const organisationClearSelectionAfterClone = ref(false);
const organisationRememberDestination = ref(false);
const organisationManualInput = ref("");
const organisationManualRepos = ref<OrganisationManualRepo[]>([]);
const organisationManualError = ref<string | null>(null);
const organisationManualBusy = ref(false);
const organisationManualDone = ref(0);
const organisationManualFailed = ref(0);
const organisationManualInputRef = ref<HTMLTextAreaElement | null>(null);
const confirmExternalRepositoryLinks = ref(false);

const organisationProfiles = ref<OrganisationProfile[]>([]);
const organisationFormProvider = ref<OrganisationProvider>("github");
const organisationFormName = ref("");
const organisationFormTeam = ref("");
const organisationFormRepoFilter = ref("");

const OPTIONS_ORGANISATION_PROFILES_KEY = "gitswamp-organisation-profiles";
const OPTIONS_ORGANISATION_AUTO_SELECT_CONNECTED_KEY = "gitswamp-organisation-auto-select-connected";
const OPTIONS_ORGANISATION_CLEAR_AFTER_CLONE_KEY = "gitswamp-organisation-clear-selection-after-clone";
const OPTIONS_ORGANISATION_REMEMBER_DESTINATION_KEY = "gitswamp-organisation-remember-destination";
const OPTIONS_ORGANISATION_DESTINATION_KEY = "gitswamp-organisation-destination";
const OPTIONS_CONFIRM_EXTERNAL_REPOSITORY_LINKS_KEY = "gitswamp-confirm-external-repository-links";
const OPTIONS_SMOOTH_GRAPH_SCROLL_KEY = "gitswamp-graph-smooth-scroll";
const OPTIONS_AUTO_FETCH_ENABLED_KEY = "gitswamp-auto-fetch-enabled";
const OPTIONS_AUTO_FETCH_INTERVAL_KEY = "gitswamp-auto-fetch-interval-minutes";
const OPTIONS_GENERAL_FONT_SIZE_KEY = "gitswamp-general-font-size";
const OPTIONS_COMMIT_FONT_SIZE_KEY = "gitswamp-font-size";

const fontSizes = {
  tiny: "14px",
  small: "16px",
  medium: "18px",
  largest: "22px",
  huge: "24px",
  xlarge: "26px",
  xxlarge: "28px",
  xxxlarge: "30px",
  xxxxlarge: "32px",
};

function normalizeFontSizePreference(value: string | null): FontSizePreference {
  if (value === "tiny") return "tiny";
  if (value === "small") return "small";
  if (value === "medium") return "medium";
  if (value === "largest") return "largest";
  if (value === "huge") return "huge";
  if (value === "xlarge") return "xlarge";
  if (value === "xxlarge") return "xxlarge";
  if (value === "xxxlarge") return "xxxlarge";
  if (value === "xxxxlarge") return "xxxxlarge";
  if (value === "large") return "largest";
  return "medium";
}

function applyFontScaleClasses(value: FontSizePreference): void {
  document.documentElement.classList.remove(
    "font-scale-tiny",
    "font-scale-small",
    "font-scale-medium",
    "font-scale-largest",
    "font-scale-huge",
    "font-scale-xlarge",
    "font-scale-xxlarge",
    "font-scale-xxxlarge",
    "font-scale-xxxxlarge",
  );
  document.documentElement.classList.add(`font-scale-${value}`);
}

const commitFontScaleOrder: FontSizePreference[] = ["tiny", "small", "medium", "largest", "huge", "xlarge", "xxlarge", "xxxlarge", "xxxxlarge"];

const commitFontSliderValue = computed(() => {
  const index = commitFontScaleOrder.indexOf(fontSize.value);
  return index >= 0 ? index : 2;
});

const commitFontLabel = computed(() => {
  if (fontSize.value === "tiny") return "Tiny";
  if (fontSize.value === "small") return "Small";
  if (fontSize.value === "medium") return "Medium";
  if (fontSize.value === "largest") return "Large";
  if (fontSize.value === "xlarge") return "X-Large";
  if (fontSize.value === "xxlarge") return "XX-Large";
  if (fontSize.value === "xxxlarge") return "XXX-Large";
  if (fontSize.value === "xxxxlarge") return "XXXX-Large";
  return "Huge";
});

const generalFontLabel = computed(() => `${generalFontSizePx.value}px`);
const selectedOrganisationCount = computed(() => organisationSelectedRepoIds.value.length);
const backgroundMaintenanceEnabledCount = computed(() => [
  backgroundHealthRefreshEnabled.value,
  backgroundRemoteHygieneEnabled.value,
  backgroundFocusSyncEnabled.value,
  backgroundStaleWorkReminderEnabled.value,
  backgroundBehindBranchReminderEnabled.value,
  backgroundLargeChangeReminderEnabled.value,
  backgroundConflictReminderEnabled.value,
  backgroundCommitDetailsPreloadEnabled.value,
].filter(Boolean).length);

function organisationOwnerFromFullName(fullName: string): string {
  return fullName.split(/[\\/]/).filter(Boolean)[0] || fullName;
}

function organisationRepoNameFromFullName(fullName: string): string {
  const parts = fullName.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || fullName;
}

function normaliseOrganisationOwnerType(value: string | undefined, fallback: OrganisationRepoCandidate["ownerType"] = "organization"): OrganisationRepoCandidate["ownerType"] {
  const normalized = (value || "").toLowerCase();
  if (normalized === "user") return "user";
  if (normalized === "project") return "project";
  return fallback;
}

function organisationSearchTerms(value = organisationQuery.value): string[] {
  return value
    .toLowerCase()
    .split(/[\s,;/]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function organisationRepoMatchesTerms(repo: OrganisationRepoCandidate, terms: string[]): boolean {
  if (terms.length === 0) return true;
  const haystack = `${repo.fullName} ${repo.ownerName} ${repo.repoName} ${repo.description} ${repo.provider}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

const filteredOrganisationRepos = computed(() => {
  const localTerms = organisationSearchTerms(organisationLocalFilter.value);
  const searchTerms = organisationSearchTerms();

  let repos = organisationRepos.value.filter((repo) => {
    if (organisationVisibilityFilter.value === "private") {
      return repo.isPrivate;
    }

    if (organisationVisibilityFilter.value === "public") {
      return !repo.isPrivate;
    }

    return true;
  });

  if (localTerms.length > 0) {
    repos = repos.filter((repo) => organisationRepoMatchesTerms(repo, localTerms));
  }

  const sorted = [...repos];
  if (organisationSortMode.value === "name-asc") {
    sorted.sort((a, b) => a.fullName.localeCompare(b.fullName));
  } else {
    sorted.sort((a, b) => {
      const leftRank = getOrganisationRepoSortRank(a, searchTerms);
      const rightRank = getOrganisationRepoSortRank(b, searchTerms);
      if (leftRank !== rightRank) {
        return leftRank - rightRank;
      }

      const leftRole = organisationViewerRoleRank(a.viewerRole);
      const rightRole = organisationViewerRoleRank(b.viewerRole);
      if (leftRole !== rightRole) {
        return leftRole - rightRole;
      }

      if (b.stars !== a.stars) {
        return b.stars - a.stars;
      }
      return a.fullName.localeCompare(b.fullName);
    });
  }

  return sorted;
});

const organisationResultGroups = computed<OrganisationRepoGroup[]>(() => {
  const groups = new Map<string, OrganisationRepoGroup>();
  for (const repo of filteredOrganisationRepos.value) {
    const key = `${repo.provider}:${repo.ownerName.toLowerCase()}`;
    const existing = groups.get(key) || {
      key,
      provider: repo.provider,
      ownerName: repo.ownerName,
      ownerType: repo.ownerType,
      connectedCount: 0,
      publicCount: 0,
      repos: [],
    };
    if (repo.accessSource === "connected") {
      existing.connectedCount += 1;
    } else {
      existing.publicCount += 1;
    }
    existing.repos.push(repo);
    groups.set(key, existing);
  }

  return Array.from(groups.values()).sort((left, right) => {
    const leftConnected = left.connectedCount > 0 ? 0 : 1;
    const rightConnected = right.connectedCount > 0 ? 0 : 1;
    if (leftConnected !== rightConnected) return leftConnected - rightConnected;

    const leftOrg = left.ownerType === "organization" || left.ownerType === "project" ? 0 : 1;
    const rightOrg = right.ownerType === "organization" || right.ownerType === "project" ? 0 : 1;
    if (leftOrg !== rightOrg) return leftOrg - rightOrg;

    return left.ownerName.localeCompare(right.ownerName);
  });
});

const organisationHasSearchContext = computed(() =>
  organisationQuery.value.trim().length > 0 || organisationLocalFilter.value.trim().length > 0,
);

const allVisibleOrganisationReposSelected = computed(() => {
  if (filteredOrganisationRepos.value.length === 0) {
    return false;
  }

  const selected = new Set(organisationSelectedRepoIds.value);
  return filteredOrganisationRepos.value.every((repo) => selected.has(repo.id));
});

const currentGitPath = computed(() => props.gitPath || git.gitPath.value || "");
const hasDetectedGit = computed(() => !!currentGitPath.value);

function clampGeneralFontSize(value: number): number {
  if (!Number.isFinite(value)) return 18;
  return Math.max(10, Math.min(40, Math.round(value)));
}

function setCommitFontFromSlider(event: Event): void {
  const raw = Number((event.target as HTMLInputElement).value);
  const index = Math.max(0, Math.min(commitFontScaleOrder.length - 1, Number.isFinite(raw) ? Math.round(raw) : 2));
  fontSize.value = commitFontScaleOrder[index];
}

function setGeneralFontFromSlider(event: Event): void {
  generalFontSizePx.value = clampGeneralFontSize(Number((event.target as HTMLInputElement).value));
}

function normalizeAutoFetchIntervalMinutes(value: string | null): number {
  const parsed = Number.parseInt(value || "", 10);
  if (!Number.isFinite(parsed)) {
    return 3;
  }
  return Math.max(1, Math.min(60, parsed));
}

function normalizeBackgroundMaintenanceIntervalMinutes(value: number): number {
  if (!Number.isFinite(value)) {
    return 10;
  }
  return Math.max(2, Math.min(60, Math.round(value)));
}

function normalizeBackgroundLargeChangeThreshold(value: number): number {
  if (!Number.isFinite(value)) {
    return 40;
  }
  return Math.max(8, Math.min(500, Math.round(value)));
}

function setBackgroundMaintenanceInterval(event: Event): void {
  backgroundMaintenanceIntervalMinutes.value = normalizeBackgroundMaintenanceIntervalMinutes(
    Number((event.target as HTMLInputElement).value),
  );
}

function setBackgroundLargeChangeThreshold(event: Event): void {
  backgroundLargeChangeThreshold.value = normalizeBackgroundLargeChangeThreshold(
    Number((event.target as HTMLInputElement).value),
  );
}

function applyBackgroundMaintenanceSettingsToRefs(settings: BackgroundMaintenanceSettings): void {
  backgroundHealthRefreshEnabled.value = settings.healthRefreshEnabled;
  backgroundRemoteHygieneEnabled.value = settings.remoteHygieneEnabled;
  backgroundFocusSyncEnabled.value = settings.focusSyncEnabled;
  backgroundIdleOnlyEnabled.value = settings.idleOnlyEnabled;
  backgroundStaleWorkReminderEnabled.value = settings.staleWorkReminderEnabled;
  backgroundBehindBranchReminderEnabled.value = settings.behindBranchReminderEnabled;
  backgroundLargeChangeReminderEnabled.value = settings.largeChangeReminderEnabled;
  backgroundLargeChangeThreshold.value = settings.largeChangeThreshold;
  backgroundConflictReminderEnabled.value = settings.conflictReminderEnabled;
  backgroundCommitDetailsPreloadEnabled.value = settings.commitDetailsPreloadEnabled;
  backgroundMaintenanceIntervalMinutes.value = settings.intervalMinutes;
}

function applyBackgroundMaintenancePreset(preset: BackgroundMaintenancePreset): void {
  const currentInterval = normalizeBackgroundMaintenanceIntervalMinutes(backgroundMaintenanceIntervalMinutes.value);
  const currentThreshold = normalizeBackgroundLargeChangeThreshold(backgroundLargeChangeThreshold.value);
  const base: BackgroundMaintenanceSettings = {
    ...DEFAULT_BACKGROUND_MAINTENANCE_SETTINGS,
    intervalMinutes: currentInterval,
    largeChangeThreshold: currentThreshold,
  };

  const presets: Record<BackgroundMaintenancePreset, BackgroundMaintenanceSettings> = {
    quiet: {
      ...base,
      healthRefreshEnabled: true,
      focusSyncEnabled: true,
      idleOnlyEnabled: true,
      staleWorkReminderEnabled: true,
      conflictReminderEnabled: true,
      intervalMinutes: Math.max(15, currentInterval),
      largeChangeThreshold: Math.max(60, currentThreshold),
    },
    guard: {
      ...base,
      healthRefreshEnabled: true,
      remoteHygieneEnabled: true,
      focusSyncEnabled: true,
      idleOnlyEnabled: true,
      staleWorkReminderEnabled: true,
      behindBranchReminderEnabled: true,
      largeChangeReminderEnabled: true,
      conflictReminderEnabled: true,
      intervalMinutes: Math.max(10, currentInterval),
      largeChangeThreshold: currentThreshold,
    },
    speed: {
      ...base,
      healthRefreshEnabled: true,
      focusSyncEnabled: true,
      idleOnlyEnabled: true,
      commitDetailsPreloadEnabled: true,
      intervalMinutes: Math.max(15, currentInterval),
    },
    off: {
      ...DEFAULT_BACKGROUND_MAINTENANCE_SETTINGS,
      intervalMinutes: currentInterval,
      largeChangeThreshold: currentThreshold,
    },
  };

  applyBackgroundMaintenanceSettingsToRefs(presets[preset]);
  const presetLabels: Record<BackgroundMaintenancePreset, string> = {
    quiet: "Quiet",
    guard: "Guard",
    speed: "Speed",
    off: "Off",
  };
  toast.success(`Background preset applied: ${presetLabels[preset]}`);
}

function handleBackgroundMaintenanceSettingsEvent(event: Event): void {
  if (event instanceof CustomEvent) {
    applyBackgroundMaintenanceSettingsToRefs(event.detail as BackgroundMaintenanceSettings);
    return;
  }

  applyBackgroundMaintenanceSettingsToRefs(getStoredBackgroundMaintenanceSettings());
}

function readDefaultOffFlag(storageKey: string): boolean {
  return localStorage.getItem(storageKey) === "true";
}

function emitAutoFetchSettingsChanged() {
  globalThis.dispatchEvent(
    new CustomEvent("gitswamp:auto-fetch-settings-changed", {
      detail: {
        enabled: autoFetchEnabled.value,
        intervalMinutes: autoFetchIntervalMinutes.value,
      },
    }),
  );
}

function readOrganisationProfilesFromStorage(): OrganisationProfile[] {
  const raw = localStorage.getItem(OPTIONS_ORGANISATION_PROFILES_KEY);
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map((item) => {
        const provider = String(item?.provider || "") as OrganisationProvider;
        if (!["github", "gitlab", "bitbucket", "azure"].includes(provider)) {
          return null;
        }

        return {
          id: String(item?.id || ""),
          provider,
          organisation: String(item?.organisation || ""),
          team: String(item?.team || ""),
          repositoryFilter: String(item?.repositoryFilter || ""),
        } satisfies OrganisationProfile;
      })
      .filter((item): item is OrganisationProfile => !!item && item.id.length > 0);
  } catch {
    return [];
  }
}

function persistOrganisationProfiles(): void {
  localStorage.setItem(OPTIONS_ORGANISATION_PROFILES_KEY, JSON.stringify(organisationProfiles.value));
}

function addOrganisationProfile(): void {
  const organisation = organisationFormName.value.trim();
  const team = organisationFormTeam.value.trim();
  const repositoryFilter = organisationFormRepoFilter.value.trim();

  if (!organisation) {
    toast.error("Organisation name is required.");
    return;
  }

  const profile: OrganisationProfile = {
    id: `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`,
    provider: organisationFormProvider.value,
    organisation,
    team,
    repositoryFilter,
  };

  organisationProfiles.value = [profile, ...organisationProfiles.value].slice(0, 40);
  persistOrganisationProfiles();

  organisationFormName.value = "";
  organisationFormTeam.value = "";
  organisationFormRepoFilter.value = "";
  toast.success("Organisation profile saved.");
}

function saveCurrentOrganisationProfile(): void {
  const terms = organisationSearchTerms();
  const firstGroup = organisationResultGroups.value[0];
  const provider = firstGroup?.provider || (organisationProvider.value === "all" ? "github" : organisationProvider.value);
  const organisation = (firstGroup?.ownerName || terms[0] || organisationFormName.value).trim();

  if (!organisation) {
    toast.warning("Search an organisation or enter its name before saving a profile.");
    return;
  }

  organisationFormProvider.value = provider;
  organisationFormName.value = organisation;
  organisationFormTeam.value = firstGroup ? "" : terms.slice(1).join(" ");
  organisationFormRepoFilter.value = organisationLocalFilter.value.trim();
  addOrganisationProfile();
}

function removeOrganisationProfile(profileId: string): void {
  organisationProfiles.value = organisationProfiles.value.filter((item) => item.id !== profileId);
  persistOrganisationProfiles();
}

function useOrganisationProfile(profile: OrganisationProfile): void {
  organisationProvider.value = profile.provider;
  organisationQuery.value = [profile.organisation, profile.team, profile.repositoryFilter].filter(Boolean).join(" ").trim();
  organisationLocalFilter.value = profile.repositoryFilter.trim();
  organisationVisibilityFilter.value = "all";
  void searchOrganisationRepos();
}

function toggleOrganisationGroup(group: OrganisationRepoGroup): void {
  const selected = new Set(organisationSelectedRepoIds.value);
  const groupIds = group.repos.map((repo) => repo.id);
  const allSelected = groupIds.every((repoId) => selected.has(repoId));

  for (const repoId of groupIds) {
    if (allSelected) {
      selected.delete(repoId);
    } else {
      selected.add(repoId);
    }
  }

  organisationSelectedRepoIds.value = Array.from(selected);
}

function isOrganisationGroupSelected(group: OrganisationRepoGroup): boolean {
  if (group.repos.length === 0) return false;
  const selected = new Set(organisationSelectedRepoIds.value);
  return group.repos.every((repo) => selected.has(repo.id));
}

function getOrganisationProviderToken(provider: OrganisationProvider): string | null {
  if (provider === "github") {
    return currentGithubToken() || null;
  }
  if (provider === "gitlab") {
    return git.providerTokens.value.gitlab || null;
  }
  if (provider === "bitbucket") {
    return git.providerTokens.value.bitbucket || null;
  }
  if (provider === "azure") {
    return git.providerTokens.value.azure || null;
  }
  return null;
}

function stripGitSuffix(url: string): string {
  return url.replace(/\.git$/i, "");
}

function dedupeOrganisationRepos(items: OrganisationRepoCandidate[]): OrganisationRepoCandidate[] {
  const merged = new Map<string, OrganisationRepoCandidate>();

  for (const repo of items) {
    const existing = merged.get(repo.id);
    if (!existing) {
      merged.set(repo.id, repo);
      continue;
    }

    if (repo.stars > existing.stars) {
      merged.set(repo.id, repo);
    }
  }

  return Array.from(merged.values());
}

function getOrganisationRepoSortRank(repo: OrganisationRepoCandidate, terms: string[]): number {
  const normalizedFullName = repo.fullName.toLowerCase();

  if (terms.length === 0) {
    return repo.accessSource === "connected" ? 2 : 5;
  }

  if (terms.some((term) => repo.ownerName.toLowerCase() === term)) {
    return 0;
  }

  if (terms.every((term) => repo.ownerName.toLowerCase().includes(term))) {
    return 1;
  }

  if (terms.every((term) => repo.repoName.toLowerCase().includes(term) || normalizedFullName.includes(term))) {
    return 2;
  }

  if (organisationRepoMatchesTerms(repo, terms)) {
    return 3;
  }

  return 6;
}

function sortOrganisationRepos(items: OrganisationRepoCandidate[], query: string): OrganisationRepoCandidate[] {
  const terms = organisationSearchTerms(query);
  return [...items].sort((left, right) => {
    const leftRank = getOrganisationRepoSortRank(left, terms);
    const rightRank = getOrganisationRepoSortRank(right, terms);
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }

    if (left.accessSource !== right.accessSource) {
      return left.accessSource === "connected" ? -1 : 1;
    }

    const leftRole = organisationViewerRoleRank(left.viewerRole);
    const rightRole = organisationViewerRoleRank(right.viewerRole);
    if (leftRole !== rightRole) {
      return leftRole - rightRole;
    }

    const leftOrgRank = left.ownerType === "organization" || left.ownerType === "project" ? 0 : 1;
    const rightOrgRank = right.ownerType === "organization" || right.ownerType === "project" ? 0 : 1;
    if (leftOrgRank !== rightOrgRank) {
      return leftOrgRank - rightOrgRank;
    }

    if (left.provider !== right.provider) {
      return left.provider.localeCompare(right.provider);
    }

    if (right.stars !== left.stars) {
      return right.stars - left.stars;
    }

    return left.fullName.localeCompare(right.fullName);
  });
}

function organisationViewerRoleRank(role: OrganisationViewerRole): number {
  switch (role) {
    case "owner":
      return 0;
    case "admin":
      return 1;
    case "maintain":
      return 2;
    case "write":
      return 3;
    case "read":
      return 4;
    default:
      return 5;
  }
}

function organisationViewerRoleLabel(role: OrganisationViewerRole): string {
  switch (role) {
    case "owner":
      return "owner";
    case "admin":
      return "admin";
    case "maintain":
      return "maintainer";
    case "write":
      return "contributor";
    case "read":
      return "member";
    default:
      return "public";
  }
}

/**
 * Collapses the result badges into a single, small label. A repository can be
 * one of: yours (personal/direct access), an organisation/project repo you have
 * access to, or a public search result.
 */
function organisationRepoBadge(repo: OrganisationRepoCandidate): {
  label: string;
  className: string;
  title: string;
} {
  if (repo.accessSource === "public") {
    return {
      label: "public",
      className: "bg-[var(--secondary)] text-[var(--muted-foreground)]",
      title: "Public repository found through search.",
    };
  }

  if (repo.ownerType === "organization" || repo.ownerType === "project") {
    return {
      label: "organization",
      className: "bg-[#3b82f6]/15 text-[#3b82f6]",
      title: "Organisation or project repository you have access to.",
    };
  }

  return {
    label: "mine",
    className: "bg-[#10b981]/15 text-[#10b981]",
    title: "Your personal repository or one you have direct access to.",
  };
}

function organisationViewerRoleFromGithub(repo: GithubRepo): OrganisationViewerRole {
  const owner = (repo.owner_login || "").toLowerCase();
  const viewer = (repo.viewer_login || "").toLowerCase();
  if (owner && viewer && owner === viewer) {
    return "owner";
  }

  const permission = (repo.viewer_permission || "").toLowerCase();
  if (permission === "admin") return "admin";
  if (permission === "maintain") return "maintain";
  if (permission === "push" || permission === "write") return "write";
  if (permission === "triage" || permission === "read") return "read";
  return repo.is_public_search_result ? "public" : "read";
}

function mappedOrganisationReposFromGithub(items: GithubRepo[]): OrganisationRepoCandidate[] {
  return items.map((repo) => ({
    id: `github:${repo.full_name}`,
    provider: "github",
    fullName: repo.full_name,
    ownerName: repo.owner_login || organisationOwnerFromFullName(repo.full_name),
    repoName: organisationRepoNameFromFullName(repo.full_name),
    ownerType: normaliseOrganisationOwnerType(repo.owner_type),
    accessSource: repo.is_public_search_result ? "public" : "connected",
    cloneUrlHttps: repo.clone_url,
    cloneUrlSsh: `git@github.com:${repo.full_name}.git`,
    webUrl: `https://github.com/${repo.full_name}`,
    description: repo.description,
    isPrivate: repo.is_private,
    stars: repo.stars,
    viewerRole: organisationViewerRoleFromGithub(repo),
  }));
}

function mappedOrganisationReposFromGitlab(items: GitlabRepo[]): OrganisationRepoCandidate[] {
  return items.map((repo) => ({
    id: `gitlab:${repo.full_name}`,
    provider: "gitlab",
    fullName: repo.full_name,
    ownerName: organisationOwnerFromFullName(repo.full_name),
    repoName: organisationRepoNameFromFullName(repo.full_name),
    ownerType: "organization",
    accessSource: "connected",
    cloneUrlHttps: repo.clone_url_https,
    cloneUrlSsh: repo.clone_url_ssh,
    webUrl: `https://gitlab.com/${repo.path_with_namespace}`,
    description: repo.description,
    isPrivate: repo.is_private,
    stars: repo.stars,
    viewerRole: "write",
  }));
}

function mappedOrganisationReposFromBitbucket(items: BitbucketRepo[]): OrganisationRepoCandidate[] {
  return items.map((repo) => ({
    id: `bitbucket:${repo.full_name}`,
    provider: "bitbucket",
    fullName: repo.full_name,
    ownerName: organisationOwnerFromFullName(repo.full_name),
    repoName: organisationRepoNameFromFullName(repo.full_name),
    ownerType: "organization",
    accessSource: "connected",
    cloneUrlHttps: repo.clone_url_https,
    cloneUrlSsh: repo.clone_url_ssh,
    webUrl: `https://bitbucket.org/${repo.full_name}`,
    description: repo.description,
    isPrivate: repo.is_private,
    stars: repo.stars,
    viewerRole: "write",
  }));
}

function mappedOrganisationReposFromAzure(items: AzureRepo[]): OrganisationRepoCandidate[] {
  return items.map((repo) => ({
    id: `azure:${repo.full_name}`,
    provider: "azure",
    fullName: repo.full_name,
    ownerName: organisationOwnerFromFullName(repo.full_name),
    repoName: organisationRepoNameFromFullName(repo.full_name),
    ownerType: "project",
    accessSource: "connected",
    cloneUrlHttps: repo.clone_url_https,
    cloneUrlSsh: repo.clone_url_ssh,
    webUrl: stripGitSuffix(repo.clone_url_https),
    description: repo.description,
    isPrivate: repo.is_private,
    stars: repo.stars,
    viewerRole: "write",
  }));
}

async function searchSingleOrganisationProvider(provider: OrganisationProvider, query: string): Promise<OrganisationRepoCandidate[]> {
  const token = getOrganisationProviderToken(provider);
  if (!token) {
    throw new Error(`${provider.toUpperCase()} token is not configured. Add it in Integrations first.`);
  }

  if (provider === "github") {
    const repos = await invoke<GithubRepo[]>("search_github_repos", { token, query, includePublic: true });
    return mappedOrganisationReposFromGithub(repos);
  }

  if (provider === "gitlab") {
    const repos = await invoke<GitlabRepo[]>("search_gitlab_repos", {
      domain: "gitlab.com",
      token,
      query,
    });
    return mappedOrganisationReposFromGitlab(repos);
  }

  if (provider === "bitbucket") {
    const repos = await invoke<BitbucketRepo[]>("search_bitbucket_repos", { token, query });
    return mappedOrganisationReposFromBitbucket(repos);
  }

  const domain = normalizeAzureDomainInput(azureDomainInput.value || git.providerTokens.value["azure-domain"] || "");
  if (!domain) {
    throw new Error("Azure domain is not configured. Save it in Integrations first.");
  }

  const repos = await invoke<AzureRepo[]>("search_azure_repos", {
    domain,
    token,
    query,
  });
  return mappedOrganisationReposFromAzure(repos);
}

async function searchAllOrganisationProviders(query: string): Promise<OrganisationRepoCandidate[]> {
  const providers: OrganisationProvider[] = ["github", "gitlab", "bitbucket", "azure"];
  const activeProviders = providers.filter((provider) => {
    if (provider === "azure") {
      const hasToken = !!getOrganisationProviderToken("azure");
      const domain = normalizeAzureDomainInput(azureDomainInput.value || git.providerTokens.value["azure-domain"] || "");
      return hasToken && !!domain;
    }
    return !!getOrganisationProviderToken(provider);
  });

  if (!activeProviders.length) {
    throw new Error("No provider credentials are configured. Add at least one provider token in Integrations first.");
  }

  const settled = await Promise.allSettled(activeProviders.map((provider) => searchSingleOrganisationProvider(provider, query)));
  const combined: OrganisationRepoCandidate[] = [];
  const failedProviders: string[] = [];

  for (let idx = 0; idx < settled.length; idx += 1) {
    const result = settled[idx];
    const provider = activeProviders[idx];

    if (result.status === "fulfilled") {
      combined.push(...result.value);
      continue;
    }

    failedProviders.push(provider);
  }

  if (!combined.length && failedProviders.length) {
    throw new Error(`Search failed for configured providers: ${failedProviders.join(", ")}`);
  }

  if (failedProviders.length) {
    toast.warning(`Some providers failed during search: ${failedProviders.join(", ")}`);
  }

  return dedupeOrganisationRepos(combined);
}

async function searchOrganisationRepos(): Promise<void> {
  const provider = organisationProvider.value;
  const query = organisationQuery.value.trim();
  organisationLoading.value = true;
  organisationError.value = null;
  organisationSelectedRepoIds.value = [];

  try {
    const repos = provider === "all"
      ? await searchAllOrganisationProviders(query)
      : await searchSingleOrganisationProvider(provider, query);

    const sortedRepos = sortOrganisationRepos(repos, query).slice(0, 240);
    organisationRepos.value = sortedRepos;
    if (organisationAutoSelectConnected.value) {
      organisationSelectedRepoIds.value = sortedRepos
        .filter((repo) => repo.accessSource === "connected")
        .map((repo) => repo.id);
    }
  } catch (e) {
    organisationError.value = String(e);
    organisationRepos.value = [];
  } finally {
    organisationLoading.value = false;
  }
}

function toggleSelectAllOrganisationRepos(): void {
  const visibleRepoIds = filteredOrganisationRepos.value.map((repo) => repo.id);
  if (!visibleRepoIds.length) {
    return;
  }

  const selected = new Set(organisationSelectedRepoIds.value);
  if (allVisibleOrganisationReposSelected.value) {
    for (const repoId of visibleRepoIds) {
      selected.delete(repoId);
    }
  } else {
    for (const repoId of visibleRepoIds) {
      selected.add(repoId);
    }
  }

  organisationSelectedRepoIds.value = Array.from(selected);
}

function resolveOrganisationCloneUrl(repo: OrganisationRepoCandidate): string {
  if (organisationCloneProtocol.value === "ssh" && repo.cloneUrlSsh) {
    return repo.cloneUrlSsh;
  }

  return repo.cloneUrlHttps || repo.cloneUrlSsh;
}

function isSshCloneUrl(url: string): boolean {
  return url.startsWith("git@") || url.startsWith("ssh://");
}

function stripOrganisationRepoPath(value: string): string {
  return value
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "");
}

function organisationProviderFromHost(host: string): OrganisationProvider | "git" {
  const normalised = host.toLowerCase().replace(/^www\./, "");
  if (normalised === "github.com") return "github";
  if (normalised === "gitlab.com") return "gitlab";
  if (normalised === "bitbucket.org") return "bitbucket";
  if (normalised === "dev.azure.com" || normalised.endsWith(".visualstudio.com")) return "azure";
  return "git";
}

function organisationManualRepoPath(provider: OrganisationProvider | "git", rawPath: string): string {
  const path = stripOrganisationRepoPath(rawPath);
  // GitHub and Bitbucket web links can include /tree/main, /issues, etc.
  // Only the first two segments identify the repository there.
  if (provider === "github" || provider === "bitbucket") {
    const segments = path.split("/").filter(Boolean);
    if (segments.length >= 2) {
      return `${segments[0]}/${segments[1]}`;
    }
  }
  return path;
}

function buildOrganisationManualRepo(host: string, rawPath: string): OrganisationManualRepo | null {
  const normalisedHost = host.toLowerCase().replace(/^www\./, "");
  const provider = organisationProviderFromHost(normalisedHost);
  const repoPath = organisationManualRepoPath(provider, rawPath);
  if (!repoPath || !repoPath.includes("/")) {
    return null;
  }

  if (provider === "azure") {
    const base = `https://${normalisedHost}/${stripOrganisationRepoPath(repoPath)}`;
    const cloneUrlHttps = base.endsWith(".git") ? base : `${base}.git`;
    return {
      id: `manual:${cloneUrlHttps.toLowerCase()}`,
      label: repoPath,
      provider,
      cloneUrlHttps,
      cloneUrlSsh: cloneUrlHttps,
      webUrl: base,
      isPrivate: false,
    };
  }

  const cloneUrlHttps = `https://${normalisedHost}/${repoPath}.git`;
  const cloneUrlSsh = `git@${normalisedHost}:${repoPath}.git`;
  return {
    id: `manual:${cloneUrlHttps.toLowerCase()}`,
    label: repoPath,
    provider,
    cloneUrlHttps,
    cloneUrlSsh,
    webUrl: `https://${normalisedHost}/${repoPath}`,
    isPrivate: false,
  };
}

function parseOrganisationManualToken(token: string): OrganisationManualRepo | null {
  const input = token.trim();
  if (!input) return null;

  // scp-like SSH: git@github.com:owner/repo.git
  const scpMatch = input.match(/^(?:[\w.-]+@)([\w.-]+):(.+)$/);
  if (scpMatch) {
    return buildOrganisationManualRepo(scpMatch[1], scpMatch[2]);
  }

  // Full URL with a scheme (https://github.com/owner/repo, ssh://..., etc.).
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) {
    try {
      const url = new URL(input);
      return buildOrganisationManualRepo(url.hostname, url.pathname);
    } catch {
      return null;
    }
  }

  // owner/repo shorthand defaults to GitHub.
  if (/^[\w.-]+\/[\w.-]+$/.test(input)) {
    return buildOrganisationManualRepo("github.com", input);
  }

  return null;
}

function parseOrganisationManualInput(raw: string): OrganisationManualRepo[] {
  const repos: OrganisationManualRepo[] = [];

  // Primary rule: one line = one repository. This lets users paste a column
  // of links and queue them all at once, while still supporting a single line
  // that contains several whitespace-separated links.
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const single = parseOrganisationManualToken(trimmed);
    if (single) {
      repos.push(single);
      continue;
    }

    for (const token of trimmed.split(/\s+/)) {
      const parsed = parseOrganisationManualToken(token);
      if (parsed) repos.push(parsed);
    }
  }

  return repos;
}

async function addOrganisationManualRepos(): Promise<void> {
  const raw = organisationManualInput.value.trim();
  if (!raw) {
    organisationManualError.value = "Paste a repository URL or owner/repo path first.";
    return;
  }

  const parsed = parseOrganisationManualInput(raw);
  if (!parsed.length) {
    organisationManualError.value = "Could not recognise that repository. Use a git URL, a GitHub link, or owner/repo.";
    return;
  }

  const existing = new Set(organisationManualRepos.value.map((repo) => repo.id));
  const added = parsed.filter((repo) => !existing.has(repo.id));
  organisationManualRepos.value = [...organisationManualRepos.value, ...added];
  organisationManualInput.value = "";
  organisationManualError.value = added.length ? null : "Those repositories are already in the list.";

  await nextTick();
  organisationManualInputRef.value?.focus();
}

function removeOrganisationManualRepo(id: string): void {
  organisationManualRepos.value = organisationManualRepos.value.filter((repo) => repo.id !== id);
}

function clearOrganisationManualRepos(): void {
  organisationManualRepos.value = [];
  organisationManualError.value = null;
}

function resolveOrganisationManualCloneUrl(repo: OrganisationManualRepo): string {
  if (organisationCloneProtocol.value === "ssh" && repo.cloneUrlSsh) {
    return repo.cloneUrlSsh;
  }
  return repo.cloneUrlHttps || repo.cloneUrlSsh;
}

function organisationManualToken(repo: OrganisationManualRepo): string | null {
  if (repo.provider === "git") return null;
  return getOrganisationProviderToken(repo.provider);
}

async function cloneOrganisationManualRepos(): Promise<void> {
  if (!organisationManualRepos.value.length) {
    toast.warning("Add at least one repository link first.");
    return;
  }

  const destination = organisationDestination.value.trim();
  if (!destination) {
    toast.error("Choose a destination directory first.");
    return;
  }

  rememberCloneDirectory(destination);
  organisationManualBusy.value = true;
  organisationManualDone.value = 0;
  organisationManualFailed.value = 0;

  const maxWorkers = Math.min(2, organisationManualRepos.value.length);
  let pointer = 0;

  const runWorker = async () => {
    while (pointer < organisationManualRepos.value.length) {
      const repoIndex = pointer;
      pointer += 1;
      const repo = organisationManualRepos.value[repoIndex];

      try {
        const cloneUrl = resolveOrganisationManualCloneUrl(repo);
        if (!cloneUrl) {
          throw new Error("Missing clone URL");
        }
        const token = isSshCloneUrl(cloneUrl) ? null : organisationManualToken(repo);

        await invoke<string>("clone_repo", {
          url: cloneUrl,
          path: destination,
          shallow: false,
          token: token || null,
        });
      } catch {
        organisationManualFailed.value += 1;
      } finally {
        organisationManualDone.value += 1;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: maxWorkers }, () => runWorker()));
    if (organisationManualFailed.value === 0) {
      toast.success(`Cloned ${organisationManualDone.value} repositories.`);
      if (organisationClearSelectionAfterClone.value) {
        organisationManualRepos.value = [];
      }
    } else {
      toast.warning(`Clone finished with failures (${organisationManualFailed.value}/${organisationManualDone.value}).`);
    }
  } finally {
    organisationManualBusy.value = false;
  }
}

async function copyOrganisationCloneUrl(repo: OrganisationRepoCandidate): Promise<void> {
  const cloneUrl = resolveOrganisationCloneUrl(repo);
  if (!cloneUrl) {
    toast.error("Clone URL is not available for this repository.");
    return;
  }

  try {
    await navigator.clipboard.writeText(cloneUrl);
    toast.success("Clone URL copied.");
  } catch {
    toast.error("Failed to copy clone URL.");
  }
}

function openOrganisationRepository(repo: OrganisationRepoCandidate): void {
  if (!repo.webUrl) {
    toast.error("Web URL is not available for this repository.");
    return;
  }

  if (confirmExternalRepositoryLinks.value && !window.confirm(`Open ${repo.fullName} in your browser?`)) {
    return;
  }

  openUrl(repo.webUrl).catch(() => {
    toast.error("Failed to open repository URL.");
  });
}

async function browseOrganisationDestination(): Promise<void> {
  const selected = await openDialog({
    directory: true,
    multiple: false,
    title: "Select base folder for batch clone",
  });

  if (selected && !Array.isArray(selected)) {
    organisationDestination.value = selected;
    rememberCloneDirectory(selected);
    if (organisationRememberDestination.value) {
      localStorage.setItem(OPTIONS_ORGANISATION_DESTINATION_KEY, selected);
    }
  }
}

async function cloneSelectedOrganisationRepos(): Promise<void> {
  const selectedRepos = organisationRepos.value.filter((repo) => organisationSelectedRepoIds.value.includes(repo.id));
  if (!selectedRepos.length) {
    toast.warning("Select at least one repository for cloning.");
    return;
  }

  const destination = organisationDestination.value.trim();
  if (!destination) {
    toast.error("Choose a destination directory first.");
    return;
  }

  rememberCloneDirectory(destination);
  organisationCloneBusy.value = true;
  organisationCloneDone.value = 0;
  organisationCloneFailed.value = 0;

  const maxWorkers = Math.min(2, selectedRepos.length);
  let pointer = 0;

  const runWorker = async () => {
    while (pointer < selectedRepos.length) {
      const repoIndex = pointer;
      pointer += 1;
      const repo = selectedRepos[repoIndex];

      try {
        const cloneUrl = resolveOrganisationCloneUrl(repo);
        if (!cloneUrl) {
          throw new Error("Missing clone URL");
        }

        const token = isSshCloneUrl(cloneUrl) ? null : getOrganisationProviderToken(repo.provider);

        await invoke<string>("clone_repo", {
          url: cloneUrl,
          path: destination,
          shallow: false,
          token: token || null,
        });
      } catch {
        organisationCloneFailed.value += 1;
      } finally {
        organisationCloneDone.value += 1;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: maxWorkers }, () => runWorker()));
    if (organisationCloneFailed.value === 0) {
      toast.success(`Batch clone finished. ${organisationCloneDone.value} repositories cloned.`);
      if (organisationClearSelectionAfterClone.value) {
        organisationSelectedRepoIds.value = [];
      }
    } else {
      toast.warning(`Batch clone finished with failures (${organisationCloneFailed.value}/${organisationCloneDone.value}).`);
    }
  } finally {
    organisationCloneBusy.value = false;
  }
}

async function refreshGitPath(silent = false): Promise<void> {
  gitPathBusy.value = true;
  try {
    const path = (await invoke<string>("get_git_path")).trim();
    git.gitPath.value = path;
    if (!silent && path) {
      toast.success("Git installation detected.");
    }
    if (!silent && !path) {
      toast.warning("Git was not detected. Download or install Git from this section.");
    }
  } catch (e) {
    if (!silent) {
      toast.error("Unable to detect Git path: " + String(e));
    }
  } finally {
    gitPathBusy.value = false;
  }
}

function openGitDownload(): void {
  openUrl("https://git-scm.com/downloads").catch(() => {
    toast.error("Failed to open Git download page.");
  });
}

async function installGit(): Promise<void> {
  installGitBusy.value = true;
  try {
    const message = await invoke<string>("install_git");
    toast.success(message || "Git installation flow started.");
    await refreshGitPath(true);
  } catch (e) {
    toast.error("Git installation failed: " + String(e));
  } finally {
    installGitBusy.value = false;
  }
}

const githubTokenInput = ref("");
const gitlabTokenInput = ref("");
const bitbucketTokenInput = ref("");
const bitbucketUsernameInput = ref("");
const azureTokenInput = ref("");
const azureDomainInput = ref("");
const gitlabSelfTokenInput = ref("");
const gitlabSelfDomainInput = ref("");

const githubOauthBusy = ref(false);
const githubTokenBusy = ref(false);
const githubSshBusy = ref(false);
const githubKeysBusy = ref(false);
const githubUser = ref<string | null>(null);
const githubSshKeys = ref<GithubSshKey[]>([]);
const githubOauthCode = ref("");
const githubOauthUri = ref("");

const githubSshEmailInput = ref("");
const githubSshKeyNameInput = ref("gitswamp_github");
const githubGeneratedKeyTitleInput = ref("GitSwamp GitHub Key");
const githubExistingKeyTitleInput = ref("GitSwamp Existing Key");

const gitlabTokenBusy = ref(false);
const bitbucketTokenBusy = ref(false);
const bitbucketVerifyBusy = ref(false);
const bitbucketVerifyMessage = ref("");
const bitbucketSshBusy = ref(false);
const bitbucketKeysBusy = ref(false);
const bitbucketSshKeys = ref<BitbucketSshKey[]>([]);
const bitbucketSshEmailInput = ref("");
const bitbucketSshKeyNameInput = ref("gitswamp_bitbucket");
const bitbucketGeneratedKeyTitleInput = ref("GitSwamp Bitbucket Key");
const bitbucketExistingKeyTitleInput = ref("GitSwamp Existing Key");
const azureTokenBusy = ref(false);
const gitlabSelfTokenBusy = ref(false);
const gitlabSelfSshBusy = ref(false);
const gitlabSelfEmailInput = ref("");
const gitlabSelfKeyNameInput = ref("gitswamp");

const hasGithubToken = computed(() => !!(git.providerTokens.value.github || git.githubToken.value));
const hasGitlabToken = computed(() => !!git.providerTokens.value.gitlab);
const hasBitbucketToken = computed(() => !!git.providerTokens.value.bitbucket);
const hasAzureToken = computed(() => !!git.providerTokens.value.azure);

const gitlabSelfState = computed(() => {
  const raw = git.providerTokens.value["gitlab-self"] || "";
  const separator = raw.indexOf("|");
  if (separator <= 0) {
    return { domain: "", token: "" };
  }

  return {
    domain: raw.slice(0, separator).trim(),
    token: raw.slice(separator + 1).trim(),
  };
});

const hasGitlabSelfToken = computed(() => !!gitlabSelfState.value.token);

function applySettings() {
  document.documentElement.style.setProperty("--font-size", `${generalFontSizePx.value}px`);
  applyFontScaleClasses(fontSize.value);
  document.documentElement.classList.toggle("compact", compactMode.value);
  document.documentElement.classList.toggle("dummy-mode", dummyMode.value);
  document.documentElement.classList.toggle("hide-avatars", !showAvatars.value);
  document.documentElement.classList.toggle("reduced-motion", reducedMotion.value);
  document.documentElement.classList.toggle("diff-wrap-lines", wrapDiffLines.value);
  document.documentElement.classList.toggle("hide-diff-line-numbers", !showDiffLineNumbers.value);
  document.documentElement.classList.toggle("graph-animations-off", disableGraphAnimations.value);
}

function normalizeHostInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    return parsed.host.toLowerCase();
  } catch {
    const withoutProtocol = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    return (withoutProtocol.split("/")[0] || "").trim().toLowerCase();
  }
}

function normalizeAzureDomainInput(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";

  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    const host = parsed.host.toLowerCase();
    const pathSegments = parsed.pathname.split("/");
    const firstPathSegment = pathSegments.find((segment) => segment.length > 0) || "";
    if (host === "dev.azure.com") {
      const organization = firstPathSegment;
      return organization ? `${host}/${organization.toLowerCase()}` : host;
    }
    return host;
  } catch {
    const withoutProtocol = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    const parts = withoutProtocol.split("/");
    const hostPart = parts.find((segment) => segment.trim().length > 0) || "";
    if (!hostPart) return "";

    const hostPartLower = hostPart.toLowerCase();
    if (hostPartLower === "dev.azure.com") {
      const orgPart = parts.find((segment, index) => index > 0 && segment.trim().length > 0) || "";
      return orgPart ? `${hostPartLower}/${orgPart.toLowerCase()}` : hostPartLower;
    }

    return hostPartLower;
  }
}

function currentGithubToken(): string {
  return git.providerTokens.value.github || git.githubToken.value || "";
}

async function assertGitActionOk(action: () => Promise<void>) {
  git.error.value = null;
  await action();
  if (git.error.value) {
    throw new Error(git.error.value);
  }
}

async function refreshGithubUser() {
  const token = currentGithubToken();
  if (!token) {
    githubUser.value = null;
    return;
  }

  try {
    const login = await invoke<string>("verify_github_token", { token });
    githubUser.value = login || null;
  } catch {
    githubUser.value = null;
  }
}

async function refreshGithubKeys() {
  const token = currentGithubToken();
  if (!token) {
    githubSshKeys.value = [];
    return;
  }

  githubKeysBusy.value = true;
  try {
    githubSshKeys.value = await invoke<GithubSshKey[]>("list_github_ssh_keys", { token });
  } catch (e) {
    toast.error("Failed to load GitHub SSH keys: " + String(e));
  } finally {
    githubKeysBusy.value = false;
  }
}

async function saveGithubToken() {
  const token = githubTokenInput.value.trim();
  if (!token) return;

  githubTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.saveProviderToken("github", token);
      await git.reloadAuthTokens();
    });
    githubTokenInput.value = "";
    await refreshGithubUser();
    toast.success("GitHub token saved.");
  } catch (e) {
    toast.error("Failed to save GitHub token: " + String(e));
  } finally {
    githubTokenBusy.value = false;
  }
}

async function deleteGithubToken() {
  githubTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.deleteProviderToken("github");
      await git.reloadAuthTokens();
    });
    githubTokenInput.value = "";
    githubSshKeys.value = [];
    githubUser.value = null;
    toast.success("GitHub token removed.");
  } catch (e) {
    toast.error("Failed to remove GitHub token: " + String(e));
  } finally {
    githubTokenBusy.value = false;
  }
}

async function copyGithubOauthCode() {
  if (!githubOauthCode.value) return;
  try {
    await navigator.clipboard.writeText(githubOauthCode.value);
    toast.success("Code copied to clipboard.");
  } catch {
    toast.error("Could not copy the code. Select and copy it manually.");
  }
}

async function connectGithubOAuth() {
  if (githubOauthBusy.value) return;

  githubOauthBusy.value = true;
  githubOauthCode.value = "";
  githubOauthUri.value = "";

  try {
    const device = await invoke<GithubDeviceAuth>("github_oauth_start");
    githubOauthCode.value = device.user_code;
    githubOauthUri.value = device.verification_uri || "https://github.com/login/device";

    try {
      await navigator.clipboard.writeText(device.user_code);
    } catch {
      // Clipboard access is best-effort; the code is also shown in the UI.
    }

    await openUrl(githubOauthUri.value).catch(() => {});
    toast.info(`Enter code ${device.user_code} on GitHub to authorize.`);

    const intervalMs = Math.max(device.interval || 5, 5) * 1000;
    const expiresAt = Date.now() + (device.expires_in || 900) * 1000;
    let token: string | null = null;

    while (Date.now() < expiresAt) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
      token = await invoke<string | null>("github_oauth_poll", { deviceCode: device.device_code });
      if (token) {
        break;
      }
    }

    if (!token) {
      throw new Error("Timed out waiting for GitHub authorization.");
    }

    const oauthToken = token;
    await assertGitActionOk(async () => {
      await git.saveProviderToken("github", oauthToken);
      await git.reloadAuthTokens();
    });

    githubTokenInput.value = "";
    await refreshGithubUser();
    toast.success("Connected to GitHub via OAuth.");
  } catch (e) {
    toast.error("GitHub OAuth failed: " + String(e));
  } finally {
    githubOauthBusy.value = false;
    githubOauthCode.value = "";
    githubOauthUri.value = "";
  }
}

async function generateAndAddGithubSshKey() {
  const token = currentGithubToken();
  const email = githubSshEmailInput.value.trim();
  const keyName = githubSshKeyNameInput.value.trim() || "gitswamp_github";
  const title = githubGeneratedKeyTitleInput.value.trim() || `gitswamp-${Date.now()}`;

  if (!token) {
    toast.error("Save a GitHub token or connect via OAuth first.");
    return;
  }
  if (!email) {
    toast.error("Email is required to generate an SSH key.");
    return;
  }

  githubSshBusy.value = true;
  try {
    const generated = await invoke<[string, string]>("generate_ssh_key", {
      email,
      keyName,
    });

    await invoke("add_github_ssh_key", {
      token,
      title,
      key: generated[1],
    });

    await refreshGithubKeys();
    toast.success(`SSH key generated and added to GitHub (${generated[0]}).`);
  } catch (e) {
    toast.error("Failed to generate/add GitHub SSH key: " + String(e));
  } finally {
    githubSshBusy.value = false;
  }
}

async function addExistingGithubSshKey() {
  const token = currentGithubToken();
  if (!token) {
    toast.error("Save a GitHub token or connect via OAuth first.");
    return;
  }

  try {
    const selected = await openDialog({
      multiple: false,
      title: "Select existing SSH key",
      filters: [
        { name: "SSH Keys", extensions: ["pub", "key", "pem", "txt"] },
      ],
    });

    if (!selected || Array.isArray(selected)) {
      return;
    }

    githubSshBusy.value = true;
    const key = await invoke<string>("load_ssh_public_key_from_file", {
      filePath: selected,
    });

    await invoke("add_github_ssh_key", {
      token,
      title: githubExistingKeyTitleInput.value.trim() || `gitswamp-${Date.now()}`,
      key,
    });

    await refreshGithubKeys();
    toast.success("Existing SSH key added to GitHub.");
  } catch (e) {
    toast.error("Failed to add existing GitHub SSH key: " + String(e));
  } finally {
    githubSshBusy.value = false;
  }
}

async function deleteGithubSshKey(keyId: number) {
  const token = currentGithubToken();
  if (!token) return;

  githubKeysBusy.value = true;
  try {
    await invoke("delete_github_ssh_key", {
      token,
      keyId,
    });
    await refreshGithubKeys();
    toast.success("GitHub SSH key removed.");
  } catch (e) {
    toast.error("Failed to remove GitHub SSH key: " + String(e));
  } finally {
    githubKeysBusy.value = false;
  }
}

async function saveGitlabToken() {
  const token = gitlabTokenInput.value.trim();
  if (!token) return;

  gitlabTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.saveProviderToken("gitlab", token);
      await git.reloadAuthTokens();
    });
    gitlabTokenInput.value = "";
    toast.success("GitLab token saved.");
  } catch (e) {
    toast.error("Failed to save GitLab token: " + String(e));
  } finally {
    gitlabTokenBusy.value = false;
  }
}

async function deleteGitlabToken() {
  gitlabTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.deleteProviderToken("gitlab");
      await git.reloadAuthTokens();
    });
    gitlabTokenInput.value = "";
    toast.success("GitLab token removed.");
  } catch (e) {
    toast.error("Failed to remove GitLab token: " + String(e));
  } finally {
    gitlabTokenBusy.value = false;
  }
}

async function saveGitlabSelfToken() {
  const token = gitlabSelfTokenInput.value.trim();
  const domain = normalizeHostInput(gitlabSelfDomainInput.value);
  if (!token || !domain) {
    toast.error("Domain and token are required for GitLab self-managed.");
    return;
  }

  gitlabSelfTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.saveProviderToken("gitlab-self", `${domain}|${token}`);
      await git.reloadAuthTokens();
    });
    gitlabSelfDomainInput.value = domain;
    gitlabSelfTokenInput.value = "";
    toast.success("GitLab self-managed token saved.");
  } catch (e) {
    toast.error("Failed to save GitLab self-managed token: " + String(e));
  } finally {
    gitlabSelfTokenBusy.value = false;
  }
}

async function deleteGitlabSelfToken() {
  gitlabSelfTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.deleteProviderToken("gitlab-self");
      await git.reloadAuthTokens();
    });
    gitlabSelfTokenInput.value = "";
    toast.success("GitLab self-managed token removed.");
  } catch (e) {
    toast.error("Failed to remove GitLab self-managed token: " + String(e));
  } finally {
    gitlabSelfTokenBusy.value = false;
  }
}

async function generateAndPushGitlabSelfKey() {
  const token = gitlabSelfTokenInput.value.trim();
  const domain = normalizeHostInput(gitlabSelfDomainInput.value);
  const email = gitlabSelfEmailInput.value.trim();
  const keyName = gitlabSelfKeyNameInput.value.trim() || "gitswamp";

  if (!token || !domain || !email) {
    toast.error("Domain, token and email are required.");
    return;
  }

  gitlabSelfSshBusy.value = true;
  try {
    const generated = await invoke<[string, string]>("generate_ssh_key", {
      email,
      keyName,
    });

    await invoke("add_gitlab_ssh_key", {
      domain,
      token,
      title: `gitswamp-${Date.now()}`,
      key: generated[1],
    });

    await assertGitActionOk(async () => {
      await git.saveProviderToken("gitlab-self", `${domain}|${token}`);
      await git.reloadAuthTokens();
    });

    gitlabSelfTokenInput.value = "";
    toast.success(`SSH key generated and pushed to GitLab self-managed (${generated[0]}).`);
  } catch (e) {
    toast.error("Failed to generate/push GitLab SSH key: " + String(e));
  } finally {
    gitlabSelfSshBusy.value = false;
  }
}

async function saveBitbucketToken() {
  const token = bitbucketTokenInput.value.trim();
  const username = bitbucketUsernameInput.value.trim();
  if (!token) return;

  const stored = username ? `${username}:${token}` : token;

  bitbucketTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.saveProviderToken("bitbucket", stored);
      await git.reloadAuthTokens();
    });
    bitbucketTokenInput.value = "";
    bitbucketVerifyMessage.value = "";
    toast.success(
      username
        ? "Bitbucket API token saved (username + token for Git)."
        : "Bitbucket API token saved (used as Bearer token).",
    );
  } catch (e) {
    toast.error("Failed to save Bitbucket credential: " + String(e));
  } finally {
    bitbucketTokenBusy.value = false;
  }
}

async function verifyBitbucketToken() {
  const stored = git.providerTokens.value.bitbucket;
  const typed = bitbucketTokenInput.value.trim();
  const typedUser = bitbucketUsernameInput.value.trim();
  const token = stored ? stored : typedUser ? `${typedUser}:${typed}` : typed;
  if (!token) {
    toast.error("Save a Bitbucket API token first.");
    return;
  }

  bitbucketVerifyBusy.value = true;
  bitbucketVerifyMessage.value = "";
  try {
    const account = await invoke<string>("verify_bitbucket_token", { token });
    bitbucketVerifyMessage.value = `Credential valid — connected as ${account}.`;
    toast.success(`Bitbucket credential is valid (${account}).`);
  } catch (e) {
    bitbucketVerifyMessage.value = String(e);
    toast.error("Bitbucket credential check failed: " + String(e));
  } finally {
    bitbucketVerifyBusy.value = false;
  }
}

function storedBitbucketUsername(): string {
  const raw = git.providerTokens.value.bitbucket || "";
  const idx = raw.indexOf(":");
  if (idx <= 0) return "";
  const user = raw.slice(0, idx).trim();
  if (!user || raw.slice(idx + 1).length === 0) return "";
  return user;
}

async function refreshBitbucketKeys() {
  const token = git.providerTokens.value.bitbucket;
  if (!token) {
    bitbucketSshKeys.value = [];
    return;
  }

  bitbucketKeysBusy.value = true;
  try {
    bitbucketSshKeys.value = await invoke<BitbucketSshKey[]>("list_bitbucket_ssh_keys", {
      token,
    });
  } catch (e) {
    toast.error("Failed to load Bitbucket SSH keys: " + String(e));
  } finally {
    bitbucketKeysBusy.value = false;
  }
}

async function generateAndAddBitbucketSshKey() {
  const token = git.providerTokens.value.bitbucket;
  const email = bitbucketSshEmailInput.value.trim();
  const keyName = bitbucketSshKeyNameInput.value.trim() || "gitswamp_bitbucket";
  const title = bitbucketGeneratedKeyTitleInput.value.trim() || "GitSwamp Bitbucket Key";

  if (!token) {
    toast.error("Save a Bitbucket API token first.");
    return;
  }
  if (!email) {
    toast.error("Email is required to generate an SSH key.");
    return;
  }

  bitbucketSshBusy.value = true;
  try {
    const generated = await invoke<[string, string]>("generate_ssh_key", {
      email,
      keyName,
    });

    await invoke("add_bitbucket_ssh_key", {
      token,
      title,
      key: generated[1],
    });

    await refreshBitbucketKeys();
    toast.success(`SSH key generated and added to Bitbucket (${generated[0]}).`);
  } catch (e) {
    toast.error("Failed to generate/add Bitbucket SSH key: " + String(e));
  } finally {
    bitbucketSshBusy.value = false;
  }
}

async function addExistingBitbucketSshKey() {
  const token = git.providerTokens.value.bitbucket;
  if (!token) {
    toast.error("Save a Bitbucket API token first.");
    return;
  }

  try {
    const selected = await openDialog({
      multiple: false,
      title: "Select existing SSH key",
      filters: [{ name: "SSH Keys", extensions: ["pub", "key", "pem", "txt"] }],
    });

    if (!selected || Array.isArray(selected)) {
      return;
    }

    bitbucketSshBusy.value = true;
    const key = await invoke<string>("load_ssh_public_key_from_file", {
      filePath: selected,
    });

    await invoke("add_bitbucket_ssh_key", {
      token,
      title: bitbucketExistingKeyTitleInput.value.trim() || "GitSwamp Existing Key",
      key,
    });

    await refreshBitbucketKeys();
    toast.success("Existing SSH key added to Bitbucket.");
  } catch (e) {
    toast.error("Failed to add existing Bitbucket SSH key: " + String(e));
  } finally {
    bitbucketSshBusy.value = false;
  }
}

async function deleteBitbucketSshKey(keyId: string) {
  const token = git.providerTokens.value.bitbucket;
  if (!token) return;

  bitbucketKeysBusy.value = true;
  try {
    await invoke("delete_bitbucket_ssh_key", {
      token,
      keyId,
    });
    await refreshBitbucketKeys();
    toast.success("Bitbucket SSH key removed.");
  } catch (e) {
    toast.error("Failed to remove Bitbucket SSH key: " + String(e));
  } finally {
    bitbucketKeysBusy.value = false;
  }
}

async function deleteBitbucketToken() {
  bitbucketTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.deleteProviderToken("bitbucket");
      await git.reloadAuthTokens();
    });
    bitbucketTokenInput.value = "";
    bitbucketUsernameInput.value = "";
    bitbucketVerifyMessage.value = "";
    bitbucketSshKeys.value = [];
    toast.success("Bitbucket credential removed.");
  } catch (e) {
    toast.error("Failed to remove Bitbucket credential: " + String(e));
  } finally {
    bitbucketTokenBusy.value = false;
  }
}

async function saveAzureToken() {
  const token = azureTokenInput.value.trim();
  const domain = normalizeAzureDomainInput(azureDomainInput.value);
  if (!token || !domain) {
    toast.error("Azure token and domain are required (for example dev.azure.com/myorg).");
    return;
  }

  azureTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.saveProviderToken("azure", token);
      await git.saveProviderToken("azure-domain", domain);
      await git.reloadAuthTokens();
    });
    azureTokenInput.value = "";
    azureDomainInput.value = domain;
    toast.success("Azure DevOps token saved.");
  } catch (e) {
    toast.error("Failed to save Azure DevOps token: " + String(e));
  } finally {
    azureTokenBusy.value = false;
  }
}

async function deleteAzureToken() {
  azureTokenBusy.value = true;
  try {
    await assertGitActionOk(async () => {
      await git.deleteProviderToken("azure");
      await git.deleteProviderToken("azure-domain");
      await git.reloadAuthTokens();
    });
    azureTokenInput.value = "";
    toast.success("Azure DevOps token removed.");
  } catch (e) {
    toast.error("Failed to remove Azure DevOps token: " + String(e));
  } finally {
    azureTokenBusy.value = false;
  }
}

function onThemePresetChange(event: Event) {
  const selected = (event.target as HTMLSelectElement).value as AppPalettePreference;
  const selectedTheme = appThemeOptions.find((theme) => theme.id === selected);
  if (!selectedTheme) return;

  appPalette.value = selectedTheme.id;
  if (themeMode.value !== selectedTheme.mode) {
    themeMode.value = selectedTheme.mode;
  }
}

function themeLabel(theme: AppThemeOption): string {
  if (theme.group === "special") return `${theme.label} (Special)`;
  return theme.mode === "dark" ? `${theme.label} (Dark)` : `${theme.label} (Light)`;
}

function toggleThemeMode() {
  const nextMode: ThemeModePreference = themeMode.value === "dark" ? "light" : "dark";
  themeMode.value = nextMode;
  appPalette.value = nextMode === "dark" ? DEFAULT_DARK_PALETTE : DEFAULT_LIGHT_PALETTE;
}

interface OrganisationRepoGroup {
  key: string;
  provider: OrganisationProvider;
  ownerName: string;
  ownerType: "organization" | "user" | "project";
  connectedCount: number;
  publicCount: number;
  repos: OrganisationRepoCandidate[];
}

function formatGithubKeyMeta(item: GithubSshKey): string {
  const timestamp = item.created_at ? new Date(item.created_at).toLocaleDateString() : "Unknown date";
  const fp = item.fingerprint || "No fingerprint";
  return `${fp} • ${timestamp}`;
}

function formatBitbucketKeyMeta(item: BitbucketSshKey): string {
  const timestamp = item.created_on ? new Date(item.created_on).toLocaleDateString() : "Unknown date";
  const fp = item.fingerprint || "No fingerprint";
  return `${fp} • ${timestamp}`;
}

function resetOptionsScroll(): void {
  if (!optionsScrollRef.value) return;
  optionsScrollRef.value.scrollTo({ top: 0, behavior: "auto" });
}

onMounted(() => {
  themeMode.value = getStoredThemeModePreference();
  appPalette.value = getStoredAppPalettePreference();

  fontSize.value = normalizeFontSizePreference(localStorage.getItem(OPTIONS_COMMIT_FONT_SIZE_KEY));

  const savedGeneralFont = localStorage.getItem(OPTIONS_GENERAL_FONT_SIZE_KEY);
  if (savedGeneralFont === null) {
    generalFontSizePx.value = clampGeneralFontSize(Number.parseInt(fontSizes[fontSize.value], 10));
  } else {
    generalFontSizePx.value = clampGeneralFontSize(Number.parseInt(savedGeneralFont, 10));
  }

  const savedCompact = localStorage.getItem("gitswamp-compact-mode");
  if (savedCompact) compactMode.value = savedCompact === "true";

  const savedDummyMode = localStorage.getItem("gitswamp-dummy-mode");
  if (savedDummyMode) dummyMode.value = savedDummyMode === "true";

  const savedAvatars = localStorage.getItem("gitswamp-show-avatars");
  if (savedAvatars !== null) showAvatars.value = savedAvatars !== "false";

  const savedRestoreSession = localStorage.getItem("gitswamp-restore-session");
  if (savedRestoreSession !== null) restoreSession.value = savedRestoreSession !== "false";

  const savedReducedMotion = localStorage.getItem("gitswamp-reduced-motion");
  if (savedReducedMotion !== null) reducedMotion.value = savedReducedMotion === "true";

  const savedWrapDiffLines = localStorage.getItem("gitswamp-wrap-diff-lines");
  if (savedWrapDiffLines !== null) wrapDiffLines.value = savedWrapDiffLines === "true";

  const savedShowDiffLineNumbers = localStorage.getItem("gitswamp-show-diff-line-numbers");
  if (savedShowDiffLineNumbers !== null) showDiffLineNumbers.value = savedShowDiffLineNumbers !== "false";

  const savedNotifyGitkeep = localStorage.getItem("gitswamp-notify-gitkeep");
  if (savedNotifyGitkeep === null) {
    localStorage.setItem("gitswamp-notify-gitkeep", "true");
  } else {
    notifyGitkeep.value = savedNotifyGitkeep !== "false";
  }

  const savedDisableGraphAnimations = localStorage.getItem("gitswamp-disable-graph-animations");
  if (savedDisableGraphAnimations !== null) {
    disableGraphAnimations.value = savedDisableGraphAnimations === "true";
  }

  const savedSmoothGraphScroll = localStorage.getItem(OPTIONS_SMOOTH_GRAPH_SCROLL_KEY);
  if (savedSmoothGraphScroll !== null) {
    smoothGraphScroll.value = savedSmoothGraphScroll === "true";
  }

  const savedAutoFetchEnabled = localStorage.getItem(OPTIONS_AUTO_FETCH_ENABLED_KEY);
  if (savedAutoFetchEnabled !== null) {
    autoFetchEnabled.value = savedAutoFetchEnabled !== "false";
  }

  autoFetchIntervalMinutes.value = normalizeAutoFetchIntervalMinutes(localStorage.getItem(OPTIONS_AUTO_FETCH_INTERVAL_KEY));

  organisationAutoSelectConnected.value = readDefaultOffFlag(OPTIONS_ORGANISATION_AUTO_SELECT_CONNECTED_KEY);
  organisationClearSelectionAfterClone.value = readDefaultOffFlag(OPTIONS_ORGANISATION_CLEAR_AFTER_CLONE_KEY);
  organisationRememberDestination.value = readDefaultOffFlag(OPTIONS_ORGANISATION_REMEMBER_DESTINATION_KEY);
  confirmExternalRepositoryLinks.value = readDefaultOffFlag(OPTIONS_CONFIRM_EXTERNAL_REPOSITORY_LINKS_KEY);
  if (organisationRememberDestination.value) {
    const savedOrganisationDestination = localStorage.getItem(OPTIONS_ORGANISATION_DESTINATION_KEY);
    if (savedOrganisationDestination) {
      organisationDestination.value = savedOrganisationDestination;
    }
  }
  if (!organisationDestination.value.trim()) {
    // Cross-platform default instead of a hardcoded Windows-only path. Resolve
    // asynchronously so the rest of the hydration (and its watchers) stays sync.
    void defaultRepositoryDirectory().then((directory) => {
      if (directory && !organisationDestination.value.trim()) {
        organisationDestination.value = directory;
      }
    });
  }

  organisationProfiles.value = readOrganisationProfilesFromStorage();

  smartGitignoreWizardEnabled.value = getStoredSmartGitignoreWizardEnabled();
  secretDetection.value = secretDetectorEnabled();
  bugAutopsyEnabled.value = getStoredBugAutopsyEnabled();
  identityGuardEnabled.value = getStoredIdentityGuardEnabled();
  destructiveUndoEnabled.value = getStoredDestructiveUndoEnabled();
  allowEmptyCommit.value = getStoredAllowEmptyCommit();
  commitAnalyzerEnabled.value = getStoredCommitAnalyzerSettings().enabled;
  const backgroundMaintenanceSettings = getStoredBackgroundMaintenanceSettings();
  backgroundHealthRefreshEnabled.value = backgroundMaintenanceSettings.healthRefreshEnabled;
  backgroundRemoteHygieneEnabled.value = backgroundMaintenanceSettings.remoteHygieneEnabled;
  backgroundFocusSyncEnabled.value = backgroundMaintenanceSettings.focusSyncEnabled;
  backgroundIdleOnlyEnabled.value = backgroundMaintenanceSettings.idleOnlyEnabled;
  backgroundStaleWorkReminderEnabled.value = backgroundMaintenanceSettings.staleWorkReminderEnabled;
  backgroundBehindBranchReminderEnabled.value = backgroundMaintenanceSettings.behindBranchReminderEnabled;
  backgroundLargeChangeReminderEnabled.value = backgroundMaintenanceSettings.largeChangeReminderEnabled;
  backgroundLargeChangeThreshold.value = backgroundMaintenanceSettings.largeChangeThreshold;
  backgroundConflictReminderEnabled.value = backgroundMaintenanceSettings.conflictReminderEnabled;
  backgroundCommitDetailsPreloadEnabled.value = backgroundMaintenanceSettings.commitDetailsPreloadEnabled;
  backgroundMaintenanceIntervalMinutes.value = backgroundMaintenanceSettings.intervalMinutes;
  applySettings();

  azureDomainInput.value = git.providerTokens.value["azure-domain"] || "";

  if (gitlabSelfState.value.domain) {
    gitlabSelfDomainInput.value = gitlabSelfState.value.domain;
  }

  const bitbucketUser = storedBitbucketUsername();
  if (bitbucketUser) {
    bitbucketUsernameInput.value = bitbucketUser;
  }

  void refreshGitPath(true);
  void refreshGithubUser();
  globalThis.addEventListener(BACKGROUND_MAINTENANCE_EVENT, handleBackgroundMaintenanceSettingsEvent);

  queueMicrotask(() => {
    isHydrating = false;
  });
});

onUnmounted(() => {
  globalThis.removeEventListener(BACKGROUND_MAINTENANCE_EVENT, handleBackgroundMaintenanceSettingsEvent);
});

watch([
  generalFontSizePx,
  fontSize,
  compactMode,
  dummyMode,
  showAvatars,
  restoreSession,
  reducedMotion,
  wrapDiffLines,
  showDiffLineNumbers,
  notifyGitkeep,
  disableGraphAnimations,
  smoothGraphScroll,
  autoFetchEnabled,
  autoFetchIntervalMinutes,
], () => {
  if (isHydrating) {
    return;
  }
  generalFontSizePx.value = clampGeneralFontSize(generalFontSizePx.value);
  autoFetchIntervalMinutes.value = normalizeAutoFetchIntervalMinutes(String(autoFetchIntervalMinutes.value));
  applySettings();
  localStorage.setItem(OPTIONS_COMMIT_FONT_SIZE_KEY, fontSize.value);
  localStorage.setItem(OPTIONS_GENERAL_FONT_SIZE_KEY, String(generalFontSizePx.value));
  localStorage.setItem("gitswamp-compact-mode", String(compactMode.value));
  localStorage.setItem("gitswamp-dummy-mode", String(dummyMode.value));
  localStorage.setItem("gitswamp-show-avatars", String(showAvatars.value));
  localStorage.setItem("gitswamp-restore-session", String(restoreSession.value));
  localStorage.setItem("gitswamp-reduced-motion", String(reducedMotion.value));
  localStorage.setItem("gitswamp-wrap-diff-lines", String(wrapDiffLines.value));
  localStorage.setItem("gitswamp-show-diff-line-numbers", String(showDiffLineNumbers.value));
  localStorage.setItem("gitswamp-notify-gitkeep", String(notifyGitkeep.value));
  localStorage.setItem("gitswamp-disable-graph-animations", String(disableGraphAnimations.value));
  localStorage.setItem(OPTIONS_SMOOTH_GRAPH_SCROLL_KEY, String(smoothGraphScroll.value));
  localStorage.setItem(OPTIONS_AUTO_FETCH_ENABLED_KEY, String(autoFetchEnabled.value));
  localStorage.setItem(OPTIONS_AUTO_FETCH_INTERVAL_KEY, String(autoFetchIntervalMinutes.value));
  emitAutoFetchSettingsChanged();
});

watch(themeMode, (value) => {
  if (isHydrating) {
    return;
  }
  applyThemeModePreference(value);
  storeThemeModePreference(value);
});

watch(appPalette, (value) => {
  if (isHydrating) {
    return;
  }
  applyAppPalettePreference(value);
  storeAppPalettePreference(value);
});

watch(commitAnalyzerEnabled, (value) => {
  if (isHydrating) {
    return;
  }
  updateCommitAnalyzerSettings({ enabled: value });
});

watch(smartGitignoreWizardEnabled, (value) => {
  if (isHydrating) {
    return;
  }
  storeSmartGitignoreWizardEnabled(value);
});
watch(secretDetection, storeSecretDetectorEnabled);

watch(destructiveUndoEnabled, (value) => {
  if (isHydrating) {
    return;
  }
  storeDestructiveUndoEnabled(value);
});

watch(bugAutopsyEnabled, (value) => {
  if (isHydrating) {
    return;
  }
  storeBugAutopsyEnabled(value);
});

watch(identityGuardEnabled, (value) => {
  if (isHydrating) {
    return;
  }
  storeIdentityGuardEnabled(value);
});

watch(allowEmptyCommit, (value) => {
  if (isHydrating) {
    return;
  }
  storeAllowEmptyCommit(value);
});

watch([
  backgroundHealthRefreshEnabled,
  backgroundRemoteHygieneEnabled,
  backgroundFocusSyncEnabled,
  backgroundIdleOnlyEnabled,
  backgroundStaleWorkReminderEnabled,
  backgroundBehindBranchReminderEnabled,
  backgroundLargeChangeReminderEnabled,
  backgroundLargeChangeThreshold,
  backgroundConflictReminderEnabled,
  backgroundCommitDetailsPreloadEnabled,
  backgroundMaintenanceIntervalMinutes,
], () => {
  if (isHydrating) {
    return;
  }

  backgroundMaintenanceIntervalMinutes.value = normalizeBackgroundMaintenanceIntervalMinutes(backgroundMaintenanceIntervalMinutes.value);
  backgroundLargeChangeThreshold.value = normalizeBackgroundLargeChangeThreshold(backgroundLargeChangeThreshold.value);
  storeBackgroundMaintenanceSettings({
    healthRefreshEnabled: backgroundHealthRefreshEnabled.value,
    remoteHygieneEnabled: backgroundRemoteHygieneEnabled.value,
    focusSyncEnabled: backgroundFocusSyncEnabled.value,
    idleOnlyEnabled: backgroundIdleOnlyEnabled.value,
    staleWorkReminderEnabled: backgroundStaleWorkReminderEnabled.value,
    behindBranchReminderEnabled: backgroundBehindBranchReminderEnabled.value,
    largeChangeReminderEnabled: backgroundLargeChangeReminderEnabled.value,
    largeChangeThreshold: backgroundLargeChangeThreshold.value,
    conflictReminderEnabled: backgroundConflictReminderEnabled.value,
    commitDetailsPreloadEnabled: backgroundCommitDetailsPreloadEnabled.value,
    intervalMinutes: backgroundMaintenanceIntervalMinutes.value,
  });
});

watch([
  organisationAutoSelectConnected,
  organisationClearSelectionAfterClone,
  organisationRememberDestination,
  confirmExternalRepositoryLinks,
  organisationDestination,
], () => {
  if (isHydrating) {
    return;
  }

  localStorage.setItem(OPTIONS_ORGANISATION_AUTO_SELECT_CONNECTED_KEY, String(organisationAutoSelectConnected.value));
  localStorage.setItem(OPTIONS_ORGANISATION_CLEAR_AFTER_CLONE_KEY, String(organisationClearSelectionAfterClone.value));
  localStorage.setItem(OPTIONS_ORGANISATION_REMEMBER_DESTINATION_KEY, String(organisationRememberDestination.value));
  localStorage.setItem(OPTIONS_CONFIRM_EXTERNAL_REPOSITORY_LINKS_KEY, String(confirmExternalRepositoryLinks.value));

  if (organisationRememberDestination.value) {
    localStorage.setItem(OPTIONS_ORGANISATION_DESTINATION_KEY, organisationDestination.value);
  }
});

watch(
  () => [git.providerTokens.value["gitlab-self"], git.providerTokens.value["azure-domain"]],
  () => {
    if (gitlabSelfState.value.domain) {
      gitlabSelfDomainInput.value = gitlabSelfState.value.domain;
    }

    if (git.providerTokens.value["azure-domain"]) {
      azureDomainInput.value = git.providerTokens.value["azure-domain"] || "";
    }
  },
);

watch(
  () => git.providerTokens.value.bitbucket,
  () => {
    const bitbucketUser = storedBitbucketUsername();
    if (bitbucketUser) {
      bitbucketUsernameInput.value = bitbucketUser;
    }
    bitbucketVerifyMessage.value = "";
  },
);

watch(
  () => currentGithubToken(),
  () => {
    void refreshGithubUser();
  },
);

watch(
  () => props.initialSection,
  (value) => {
    if (!value) {
      return;
    }
    activeSection.value = value;
  },
);

watch(activeSection, () => {
  resetOptionsScroll();
});

watch(activePlatform, () => {
  if (activeSection.value === "integrations") {
    resetOptionsScroll();
  }
});
</script>

<template>
  <div class="fixed inset-0 z-[7600] flex items-center justify-center bg-black/60 backdrop-blur-sm" @click.self="emit('close')">
    <div class="w-[980px] max-w-[96vw] max-h-[92vh] h-[92vh] bg-[var(--card)] border border-[var(--border)] rounded-xl shadow-2xl overflow-hidden flex flex-col">
      <div class="flex items-center justify-between px-5 py-4 border-b border-[var(--border)] flex-shrink-0">
        <div class="flex items-center gap-2">
          <Settings2 class="w-4 h-4 text-[var(--primary)]" />
          <h2 class="text-sm font-semibold text-[var(--foreground)]">Options</h2>
        </div>
        <CloseIconButton title="Close options" @click="emit('close')" />
      </div>

      <div class="settings-search" @focusout="settingSearchOpen = ($event.currentTarget as HTMLElement).contains($event.relatedTarget as Node | null)">
        <div class="settings-search-field"><Search :size="16" />
          <input v-model="settingQuery" role="combobox" aria-label="Search settings" aria-autocomplete="list"
            :aria-expanded="settingSearchOpen && !!settingQuery.trim()" :aria-controls="settingSearchOpen && settingQuery.trim() ? settingsResultsId : undefined"
            :aria-activedescendant="settingSearchOpen && settingResults.length ? `${settingsResultsId}-${activeResult}` : undefined"
            placeholder="Search settings" autocomplete="off" spellcheck="false" maxlength="96" @focus="settingSearchOpen = true"
            @keydown.down.prevent="moveSettingResult(1)" @keydown.up.prevent="moveSettingResult(-1)"
            @keydown.enter.prevent="settingSearchOpen && jumpToSetting(settingResults[activeResult])" @keydown.esc.stop.prevent="settingSearchOpen = false" />
          <button v-if="settingQuery" type="button" aria-label="Clear settings search" title="Clear settings search" @mousedown.prevent @click="settingQuery = ''"><X :size="15" /></button>
        </div>
        <div v-if="settingSearchOpen && settingQuery.trim()" :id="settingsResultsId" class="settings-results" role="listbox" aria-label="Settings results">
          <div v-for="(result, index) in settingResults" :id="`${settingsResultsId}-${index}`" :key="result.id" role="option" :aria-selected="activeResult === index"
            @pointermove="activeResult = index" @mousedown.prevent @click="jumpToSetting(result)">
            <strong>{{ result.title }}</strong><small>{{ result.group }}</small>
          </div>
          <p v-if="!settingResults.length" role="status">No matching settings</p>
        </div>
      </div>

      <div class="flex flex-1 min-h-0">
        <div class="w-[170px] border-r border-[var(--border)] bg-[var(--secondary)]/35 p-2.5">
          <button
            class="w-full text-left px-2.5 py-2 rounded text-xs font-medium transition-colors mb-1"
            :class="activeSection === 'integrations'
              ? 'bg-[var(--primary)]/15 text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
            @click="activeSection = 'integrations'"
          >
            <div class="flex items-center gap-2">
              <PlugZap class="w-3.5 h-3.5" />
              Integrations
            </div>
          </button>

          <button
            class="w-full text-left px-2.5 py-2 rounded text-xs font-medium transition-colors"
            :class="activeSection === 'git'
              ? 'bg-[var(--primary)]/15 text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
            @click="activeSection = 'git'"
          >
            <div class="flex items-center gap-2">
              <GitBranch class="w-3.5 h-3.5" />
              Git Integration
            </div>
          </button>

          <button
            class="w-full text-left px-2.5 py-2 rounded text-xs font-medium transition-colors mt-1"
            :class="activeSection === 'preferences'
              ? 'bg-[var(--primary)]/15 text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
            @click="activeSection = 'preferences'"
          >
            <div class="flex items-center gap-2">
              <SlidersHorizontal class="w-3.5 h-3.5" />
              Preferences
            </div>
          </button>

          <button
            class="w-full text-left px-2.5 py-2 rounded text-xs font-medium transition-colors mt-1"
            :class="activeSection === 'advanced'
              ? 'bg-[var(--primary)]/15 text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
            @click="activeSection = 'advanced'"
          >
            <div class="flex items-center gap-2">
              <FlaskConical class="w-3.5 h-3.5" />
              Advanced
            </div>
          </button>

          <button
            class="w-full text-left px-2.5 py-2 rounded text-xs font-medium transition-colors mt-1"
            :class="activeSection === 'organisations'
              ? 'bg-[var(--primary)]/15 text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
            @click="activeSection = 'organisations'"
          >
            <div class="flex items-center gap-2">
              <Building2 class="w-3.5 h-3.5" />
              Organisations
            </div>
          </button>

          <button
            class="w-full text-left px-2.5 py-2 rounded text-xs font-medium transition-colors mt-1"
            :class="activeSection === 'updates'
              ? 'bg-[var(--primary)]/15 text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
            @click="activeSection = 'updates'"
          >
            <div class="flex items-center gap-2">
              <RefreshCw class="w-3.5 h-3.5" />
              Updates
            </div>
          </button>
        </div>

        <div class="flex-1 overflow-y-auto p-5" ref="optionsScrollRef">
          <template v-if="activeSection === 'integrations'">
            <div class="flex items-center gap-2 mb-4">
              <button
                class="px-3 py-1.5 rounded text-xs font-medium border transition-colors"
                :class="activePlatform === 'github'
                  ? 'bg-[var(--primary)]/15 border-[var(--primary)]/30 text-[var(--foreground)]'
                  : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
                @click="activePlatform = 'github'"
              >
                GitHub
              </button>
              <button
                class="px-3 py-1.5 rounded text-xs font-medium border transition-colors"
                :class="activePlatform === 'gitlab'
                  ? 'bg-[var(--primary)]/15 border-[var(--primary)]/30 text-[var(--foreground)]'
                  : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
                @click="activePlatform = 'gitlab'"
              >
                GitLab
              </button>
              <button
                class="px-3 py-1.5 rounded text-xs font-medium border transition-colors inline-flex items-center gap-1.5"
                :class="activePlatform === 'bitbucket'
                  ? 'bg-[var(--primary)]/15 border-[var(--primary)]/30 text-[var(--foreground)]'
                  : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
                @click="activePlatform = 'bitbucket'"
              >
                <BitbucketIcon class="w-3.5 h-3.5" />
                Bitbucket
              </button>
              <button
                class="px-3 py-1.5 rounded text-xs font-medium border transition-colors inline-flex items-center gap-1.5"
                :class="activePlatform === 'azure'
                  ? 'bg-[var(--primary)]/15 border-[var(--primary)]/30 text-[var(--foreground)]'
                  : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
                @click="activePlatform = 'azure'"
              >
                <AzureDevOpsIcon class="w-3.5 h-3.5" />
                Azure DevOps
              </button>
            </div>

            <div v-if="activePlatform === 'github'" class="space-y-4">
              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div class="flex items-center justify-between gap-3">
                  <div>
                    <div data-option="github-oauth" class="text-xs font-semibold text-[var(--foreground)]">Account Connection</div>
                    <div class="text-[10px] text-[var(--muted-foreground)] mt-0.5">
                      Sign in with GitHub in your browser using a one-time device code, or paste a token.
                    </div>
                  </div>
                  <div class="flex items-center gap-2">
                    <AppButton
                      class="text-xs h-8 bg-[var(--primary)] text-white hover:opacity-90"
                      :disabled="githubOauthBusy"
                      @click="connectGithubOAuth"
                    >
                      <Loader2 v-if="githubOauthBusy" class="w-3.5 h-3.5 mr-1 animate-spin" />
                      <ExternalLink v-else class="w-3.5 h-3.5 mr-1" />
                      Connect via OAuth
                    </AppButton>
                  </div>
                </div>

                <div class="text-[11px]" :class="hasGithubToken ? 'text-[#10b981]' : 'text-[#f59e0b]'">
                  {{ hasGithubToken ? `Connected${githubUser ? ` as ${githubUser}` : ''}` : 'Not connected' }}
                </div>

                <div v-if="githubOauthCode" class="border border-[var(--primary)]/40 bg-[var(--primary)]/10 rounded p-3 space-y-2">
                  <div class="text-[11px] text-[var(--foreground)]">
                    Enter this code on GitHub to authorize:
                  </div>
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-mono text-lg tracking-[0.2em] text-[var(--foreground)]">{{ githubOauthCode }}</span>
                    <button
                      class="text-[10px] px-2 py-1 rounded border border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]"
                      @click="copyGithubOauthCode"
                    >
                      Copy
                    </button>
                    <button
                      class="text-[10px] px-2 py-1 rounded border border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]"
                      @click="openUrl(githubOauthUri).catch(() => {})"
                    >
                      Open GitHub
                    </button>
                  </div>
                  <div class="flex items-center gap-2 text-[10px] text-[var(--muted-foreground)]">
                    <Loader2 class="w-3 h-3 animate-spin" />
                    Waiting for authorization... this panel closes automatically when done.
                  </div>
                </div>

                <div class="flex items-center gap-2">
                  <input
                    data-option="github-token" v-model="githubTokenInput"
                    type="password"
                    placeholder="Paste GitHub token (optional fallback)"
                    class="flex-1 px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <AppButton
                    class="h-8 text-xs bg-[var(--primary)] text-white hover:opacity-90"
                    :disabled="githubTokenBusy || !githubTokenInput.trim()"
                    @click="saveGithubToken"
                  >
                    <Loader2 v-if="githubTokenBusy" class="w-3.5 h-3.5 animate-spin" />
                    <template v-else>{{ hasGithubToken ? 'Replace Token' : 'Save Token' }}</template>
                  </AppButton>
                  <AppButton
                    class="h-8 text-xs bg-[#ef4444]/20 text-[#ef4444] hover:bg-[#ef4444]/30"
                    :disabled="githubTokenBusy || !hasGithubToken"
                    @click="deleteGithubToken"
                  >
                    <Trash2 class="w-3.5 h-3.5" />
                  </AppButton>
                </div>
                <div class="text-[10px] text-[var(--muted-foreground)]">
                  Token is stored encrypted and never shown again in the UI.
                </div>
              </div>

              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div>
                  <div data-option="github-ssh" class="text-xs font-semibold text-[var(--foreground)]">SSH Keys</div>
                  <div class="text-[10px] text-[var(--muted-foreground)] mt-0.5">
                    Generate a new SSH key and add it to GitHub, or import an existing key.
                  </div>
                </div>

                <div class="space-y-2 max-w-[760px]">
                  <div class="text-[10px] uppercase tracking-wide text-[var(--muted-foreground)]">Key Generation</div>
                  <input
                    v-model="githubSshEmailInput"
                    placeholder="Email for generated SSH key"
                    class="w-full px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <input
                    v-model="githubSshKeyNameInput"
                    placeholder="Key file name (default gitswamp_github)"
                    class="w-full px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />

                  <div class="text-[10px] uppercase tracking-wide text-[var(--muted-foreground)] pt-1">Titles on GitHub</div>
                  <input
                    v-model="githubGeneratedKeyTitleInput"
                    placeholder="Title for generated key"
                    class="w-full px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <input
                    v-model="githubExistingKeyTitleInput"
                    placeholder="Title for imported existing key"
                    class="w-full px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                </div>

                <div class="flex items-center gap-2 flex-wrap">
                  <AppButton
                    class="h-8 text-xs bg-[var(--primary)] text-white hover:opacity-90"
                    :disabled="githubSshBusy"
                    @click="generateAndAddGithubSshKey"
                  >
                    <Loader2 v-if="githubSshBusy" class="w-3.5 h-3.5 mr-1 animate-spin" />
                    <KeyRound v-else class="w-3.5 h-3.5 mr-1" />
                    Generate and Add
                  </AppButton>
                  <AppButton
                    class="h-8 text-xs bg-[var(--secondary)] text-[var(--foreground)] hover:opacity-90"
                    :disabled="githubSshBusy"
                    @click="addExistingGithubSshKey"
                  >
                    <KeyRound class="w-3.5 h-3.5 mr-1" />
                    Add Existing SSH Key
                  </AppButton>
                </div>

                <div class="text-[10px] text-[var(--muted-foreground)]">
                  Tip: if key creation returns 404, reconnect OAuth with scope <span class="font-mono">admin:public_key</span> or replace token with the same scope.
                </div>

                <div class="border border-[var(--border)] rounded p-2.5 bg-[var(--card)]/50">
                  <div class="flex items-center justify-between mb-2">
                    <div class="text-[11px] font-medium text-[var(--foreground)]">Registered GitHub SSH Keys</div>
                    <button
                      class="text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] inline-flex items-center gap-1"
                      @click="refreshGithubKeys"
                    >
                      <RefreshCw class="w-3 h-3" />
                      Refresh
                    </button>
                  </div>

                  <div v-if="githubKeysBusy" class="text-[11px] text-[var(--muted-foreground)] py-2">
                    Loading keys...
                  </div>
                  <div v-else-if="!githubSshKeys.length" class="text-[11px] text-[var(--muted-foreground)] py-2">
                    No SSH keys found for this account.
                  </div>
                  <div v-else class="space-y-2 max-h-[200px] overflow-y-auto pr-1">
                    <div v-for="item in githubSshKeys" :key="item.id" class="border border-[var(--border)] rounded p-2">
                      <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0">
                          <div class="text-[11px] font-medium text-[var(--foreground)] truncate">{{ item.title }}</div>
                          <div class="text-[10px] text-[var(--muted-foreground)] mt-0.5 truncate">{{ formatGithubKeyMeta(item) }}</div>
                        </div>
                        <button
                          class="text-[#ef4444] hover:text-[#f87171] p-1 rounded hover:bg-[#ef4444]/10"
                          @click="deleteGithubSshKey(item.id)"
                          title="Delete key"
                        >
                          <Trash2 class="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div v-else-if="activePlatform === 'gitlab'" class="space-y-4">
              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div data-option="gitlab-token" class="text-xs font-semibold text-[var(--foreground)]">GitLab.com Token</div>
                <div class="text-[11px]" :class="hasGitlabToken ? 'text-[#10b981]' : 'text-[#f59e0b]'">
                  {{ hasGitlabToken ? 'Configured' : 'Not configured' }}
                </div>
                <div class="flex items-center gap-2">
                  <input
                    v-model="gitlabTokenInput"
                    type="password"
                    placeholder="GitLab personal access token"
                    class="flex-1 px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <AppButton class="h-8 text-xs bg-[var(--primary)] text-white" :disabled="gitlabTokenBusy || !gitlabTokenInput.trim()" @click="saveGitlabToken">
                    <Loader2 v-if="gitlabTokenBusy" class="w-3.5 h-3.5 animate-spin" />
                    <template v-else>{{ hasGitlabToken ? 'Replace' : 'Save' }}</template>
                  </AppButton>
                  <AppButton class="h-8 text-xs bg-[#ef4444]/20 text-[#ef4444]" :disabled="gitlabTokenBusy || !hasGitlabToken" @click="deleteGitlabToken">
                    <Trash2 class="w-3.5 h-3.5" />
                  </AppButton>
                </div>
              </div>

              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div data-option="gitlab-domain" class="text-xs font-semibold text-[var(--foreground)]">GitLab Self-Managed</div>
                <div class="text-[11px]" :class="hasGitlabSelfToken ? 'text-[#10b981]' : 'text-[#f59e0b]'">
                  {{ hasGitlabSelfToken ? `Configured (${gitlabSelfState.domain})` : 'Not configured' }}
                </div>

                <div class="grid grid-cols-2 gap-2">
                  <input
                    v-model="gitlabSelfDomainInput"
                    placeholder="gitlab.company.com"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <input
                    v-model="gitlabSelfTokenInput"
                    type="password"
                    placeholder="Self-managed token"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                </div>

                <div class="flex items-center gap-2">
                  <AppButton class="h-8 text-xs bg-[var(--primary)] text-white" :disabled="gitlabSelfTokenBusy || !gitlabSelfTokenInput.trim() || !gitlabSelfDomainInput.trim()" @click="saveGitlabSelfToken">
                    <Loader2 v-if="gitlabSelfTokenBusy" class="w-3.5 h-3.5 animate-spin" />
                    <template v-else>{{ hasGitlabSelfToken ? 'Replace' : 'Save' }}</template>
                  </AppButton>
                  <AppButton class="h-8 text-xs bg-[#ef4444]/20 text-[#ef4444]" :disabled="gitlabSelfTokenBusy || !hasGitlabSelfToken" @click="deleteGitlabSelfToken">
                    <Trash2 class="w-3.5 h-3.5" />
                  </AppButton>
                </div>

                <div class="border border-[var(--border)] rounded p-2.5 bg-[var(--card)]/50 space-y-2">
                  <div data-option="gitlab-ssh" class="text-[11px] font-medium text-[var(--foreground)]">Generate and Push SSH Key (self-managed)</div>
                  <div class="grid grid-cols-2 gap-2">
                    <input
                      v-model="gitlabSelfEmailInput"
                      placeholder="Email for SSH key"
                      class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                    />
                    <input
                      v-model="gitlabSelfKeyNameInput"
                      placeholder="Key file name"
                      class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                    />
                  </div>
                  <AppButton
                    class="h-8 text-xs bg-[#f59e0b] text-white hover:opacity-90"
                    :disabled="gitlabSelfSshBusy || !gitlabSelfEmailInput.trim() || !gitlabSelfTokenInput.trim() || !gitlabSelfDomainInput.trim()"
                    @click="generateAndPushGitlabSelfKey"
                  >
                    <Loader2 v-if="gitlabSelfSshBusy" class="w-3.5 h-3.5 mr-1 animate-spin" />
                    <KeyRound v-else class="w-3.5 h-3.5 mr-1" />
                    Generate and Push SSH Key
                  </AppButton>
                </div>
              </div>
            </div>

            <div v-else-if="activePlatform === 'bitbucket'" class="border border-[var(--border)] rounded-lg bg-[var(--popover)]/30 divide-y divide-[var(--border)]">

              <div class="p-3.5 space-y-3 bg-[var(--primary)]/5">
                <div class="flex items-center gap-2 flex-wrap">
                  <div class="flex items-center justify-center w-5 h-5 rounded-full bg-[var(--primary)] text-white text-[10px] font-bold">1</div>
                  <div data-option="bitbucket-token" class="text-xs font-semibold text-[var(--foreground)]">Bitbucket API Token</div>
                  <div class="ml-auto flex items-center gap-1.5">
                    <span class="text-[9px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-[var(--primary)]/15 text-[var(--primary)] font-medium">Primary</span>
                    <span class="text-[9px] uppercase tracking-wide px-1.5 py-0.5 rounded" :class="hasBitbucketToken ? 'bg-[#10b981]/10 text-[#10b981]' : 'bg-[#f59e0b]/10 text-[#f59e0b]'">
                      {{ hasBitbucketToken ? 'Configured' : 'Not set' }}
                    </span>
                  </div>
                </div>
                <div class="grid grid-cols-2 gap-2">
                  <input
                    v-model="bitbucketUsernameInput"
                    placeholder="Bitbucket username"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <input
                    v-model="bitbucketTokenInput"
                    type="password"
                    placeholder="API token"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                </div>
                <div class="flex items-center gap-2">
                  <AppButton class="h-8 text-xs bg-[var(--primary)] text-white" :disabled="bitbucketTokenBusy || !bitbucketTokenInput.trim()" @click="saveBitbucketToken">
                    <Loader2 v-if="bitbucketTokenBusy" class="w-3.5 h-3.5 animate-spin" />
                    <template v-else>{{ hasBitbucketToken ? 'Replace' : 'Save' }}</template>
                  </AppButton>
                  <AppButton
                    class="h-8 text-xs bg-[var(--secondary)] text-[var(--foreground)] hover:opacity-90"
                    :disabled="bitbucketVerifyBusy || bitbucketTokenBusy || (!hasBitbucketToken && !bitbucketTokenInput.trim())"
                    @click="verifyBitbucketToken"
                  >
                    <Loader2 v-if="bitbucketVerifyBusy" class="w-3.5 h-3.5 animate-spin" />
                    <template v-else>Test</template>
                  </AppButton>
                  <AppButton class="h-8 text-xs bg-[#ef4444]/20 text-[#ef4444]" :disabled="bitbucketTokenBusy || !hasBitbucketToken" @click="deleteBitbucketToken">
                    <Trash2 class="w-3.5 h-3.5" />
                  </AppButton>
                </div>
                <div v-if="bitbucketVerifyMessage" class="text-[10px] text-[var(--muted-foreground)] break-words">
                  {{ bitbucketVerifyMessage }}
                </div>
                <div class="text-[10px] text-[var(--muted-foreground)]">
                  Create a Bitbucket API token under Personal settings →
                  <span class="font-mono">API tokens</span>. Enter your Bitbucket username with the token
                  for Git-over-HTTPS (Basic auth), or leave the username empty to send the token as a
                  Bearer token for the API. A token needs
                  <span class="font-mono">read:repository:bitbucket</span>,
                  <span class="font-mono">read:workspace:bitbucket</span>,
                  <span class="font-mono">read:user:bitbucket</span> and, for SSH keys,
                  <span class="font-mono">account</span> scopes.
                </div>
              </div>

              <div class="p-3.5 space-y-3 bg-[var(--popover)]/30">
                <div class="flex items-center gap-2 flex-wrap">
                  <div class="flex items-center justify-center w-5 h-5 rounded-full bg-[var(--secondary)] text-[var(--muted-foreground)] text-[10px] font-bold">2</div>
                  <div data-option="bitbucket-ssh" class="text-xs font-semibold text-[var(--foreground)]">SSH Keys</div>
                  <span class="text-[9px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-[var(--secondary)] text-[var(--muted-foreground)] font-medium">Fallback</span>
                  <span class="text-[9px] uppercase tracking-wide px-1.5 py-0.5 rounded" :class="bitbucketSshKeys.length ? 'bg-[#10b981]/10 text-[#10b981]' : 'bg-[#6b7280]/10 text-[#6b7280]'">
                    {{ bitbucketSshKeys.length ? `${bitbucketSshKeys.length} key(s)` : 'No keys' }}
                  </span>
                  <div class="ml-auto flex items-center gap-2">
                    <AppButton
                      class="h-7 text-[11px] bg-[var(--primary)] text-white hover:opacity-90"
                      :disabled="bitbucketSshBusy || !hasBitbucketToken"
                      @click="generateAndAddBitbucketSshKey"
                    >
                      <Loader2 v-if="bitbucketSshBusy" class="w-3.5 h-3.5 mr-1 animate-spin" />
                      <KeyRound v-else class="w-3.5 h-3.5 mr-1" />
                      Generate and Add
                    </AppButton>
                    <AppButton
                      class="h-7 text-[11px] bg-[var(--secondary)] text-[var(--foreground)] hover:opacity-90"
                      :disabled="bitbucketSshBusy || !hasBitbucketToken"
                      @click="addExistingBitbucketSshKey"
                    >
                      <KeyRound class="w-3.5 h-3.5 mr-1" />
                      Add Existing
                    </AppButton>
                  </div>
                </div>
                <p class="text-[10px] text-[var(--muted-foreground)]">
                  Generate a new SSH key and register it with Bitbucket, or import an existing key. SSH
                  can be selected as the clone protocol.
                </p>

                <div class="text-[10px] uppercase tracking-wide text-[var(--muted-foreground)]">Key Generation</div>
                <div class="grid grid-cols-2 gap-2">
                  <input
                    v-model="bitbucketSshEmailInput"
                    placeholder="Email for generated SSH key"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <input
                    v-model="bitbucketSshKeyNameInput"
                    placeholder="Key file name (default gitswamp_bitbucket)"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                </div>
                <div class="text-[10px] uppercase tracking-wide text-[var(--muted-foreground)]">Labels on Bitbucket</div>
                <div class="grid grid-cols-2 gap-2">
                  <input
                    v-model="bitbucketGeneratedKeyTitleInput"
                    placeholder="Label for generated key"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <input
                    v-model="bitbucketExistingKeyTitleInput"
                    placeholder="Label for imported existing key"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                </div>

                <div class="text-[10px] text-[var(--muted-foreground)]">
                  Tip: manage keys manually at
                  <span class="font-mono">bitbucket.org/account/settings/ssh-keys</span> if the API
                  method fails. Adding a key requires Account Write/ssh-key scope.
                </div>

                <div class="border border-[var(--border)] rounded p-2.5 bg-[var(--card)]/50">
                  <div class="flex items-center justify-between mb-2">
                    <div class="text-[11px] font-medium text-[var(--foreground)]">Registered Bitbucket SSH Keys</div>
                    <button
                      class="text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] inline-flex items-center gap-1"
                      @click="refreshBitbucketKeys"
                    >
                      <RefreshCw class="w-3 h-3" />
                      Refresh
                    </button>
                  </div>

                  <div v-if="bitbucketKeysBusy" class="text-[11px] text-[var(--muted-foreground)] py-2">
                    Loading keys...
                  </div>
                  <div v-else-if="!bitbucketSshKeys.length" class="text-[11px] text-[var(--muted-foreground)] py-2">
                    No SSH keys found for this account.
                  </div>
                  <div v-else class="space-y-2 max-h-[160px] overflow-y-auto pr-1">
                    <div v-for="item in bitbucketSshKeys" :key="item.uuid" class="border border-[var(--border)] rounded p-2">
                      <div class="flex items-start justify-between gap-2">
                        <div class="min-w-0">
                          <div class="text-[11px] font-medium text-[var(--foreground)] truncate">{{ item.label || 'Untitled' }}</div>
                          <div class="text-[10px] text-[var(--muted-foreground)] mt-0.5 truncate">{{ formatBitbucketKeyMeta(item) }}</div>
                        </div>
                        <button
                          class="text-[#ef4444] hover:text-[#f87171] p-1 rounded hover:bg-[#ef4444]/10"
                          @click="deleteBitbucketSshKey(item.uuid)"
                          title="Delete key"
                        >
                          <Trash2 class="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div v-else class="space-y-4">
              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div data-option="azure-token" class="text-xs font-semibold text-[var(--foreground)]">Azure DevOps Token</div>
                <div class="text-[11px]" :class="hasAzureToken ? 'text-[#10b981]' : 'text-[#f59e0b]'">
                  {{ hasAzureToken ? 'Configured' : 'Not configured' }}
                </div>

                <div class="grid grid-cols-2 gap-2">
                  <input
                    v-model="azureDomainInput"
                    placeholder="dev.azure.com/myorg"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <input
                    v-model="azureTokenInput"
                    type="password"
                    placeholder="Azure PAT"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                </div>

                <div class="flex items-center gap-2">
                  <AppButton class="h-8 text-xs bg-[var(--primary)] text-white" :disabled="azureTokenBusy || !azureTokenInput.trim() || !azureDomainInput.trim()" @click="saveAzureToken">
                    <Loader2 v-if="azureTokenBusy" class="w-3.5 h-3.5 animate-spin" />
                    <template v-else>{{ hasAzureToken ? 'Replace' : 'Save' }}</template>
                  </AppButton>
                  <AppButton class="h-8 text-xs bg-[#ef4444]/20 text-[#ef4444]" :disabled="azureTokenBusy || !hasAzureToken" @click="deleteAzureToken">
                    <Trash2 class="w-3.5 h-3.5" />
                  </AppButton>
                </div>
              </div>
            </div>
          </template>

          <template v-else-if="activeSection === 'git'">
            <div class="space-y-4">
              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div class="flex items-start justify-between gap-3">
                  <div>
                    <div data-option="git-runtime" class="text-xs font-semibold text-[var(--foreground)]">Git Runtime</div>
                    <div class="text-[10px] text-[var(--muted-foreground)] mt-0.5">
                      Detect Git on your machine. If missing, download or start installation.
                    </div>
                  </div>
                  <div class="inline-flex items-center gap-1.5 text-[11px]" :class="hasDetectedGit ? 'text-[#10b981]' : 'text-[#f59e0b]'">
                    <Check v-if="hasDetectedGit" class="w-3.5 h-3.5" />
                    <X v-else class="w-3.5 h-3.5" />
                    {{ hasDetectedGit ? 'Detected' : 'Not detected' }}
                  </div>
                </div>

                <div class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs font-mono text-[var(--foreground)] break-all">
                  {{ currentGitPath || 'Git executable was not detected yet.' }}
                </div>

                <div class="flex flex-wrap items-center gap-2">
                  <AppButton
                    class="h-8 text-xs bg-[var(--secondary)] text-[var(--foreground)]"
                    :disabled="gitPathBusy"
                    @click="refreshGitPath()"
                  >
                    <Loader2 v-if="gitPathBusy" class="w-3.5 h-3.5 mr-1 animate-spin" />
                    <RefreshCw v-else class="w-3.5 h-3.5 mr-1" />
                    Refresh detection
                  </AppButton>
                  <AppButton
                    class="h-8 text-xs bg-[var(--primary)] text-white"
                    @click="openGitDownload"
                  >
                    <ExternalLink class="w-3.5 h-3.5 mr-1" />
                    Download Git
                  </AppButton>
                  <AppButton
                    class="h-8 text-xs bg-[#f59e0b] text-white"
                    :disabled="installGitBusy"
                    @click="installGit"
                  >
                    <Loader2 v-if="installGitBusy" class="w-3.5 h-3.5 mr-1 animate-spin" />
                    <GitBranch v-else class="w-3.5 h-3.5 mr-1" />
                    Install Git
                  </AppButton>
                </div>
              </div>

              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div class="text-xs font-semibold text-[var(--foreground)]">Active Repository Auto-Fetch</div>
                <div class="text-[10px] text-[var(--muted-foreground)]">
                  Lightweight background service that fetches only the active repository. Default: every 3 minutes.
                </div>

                <div class="flex items-center justify-between py-1">
                  <div>
                    <div data-option="fetch-enabled" class="text-xs font-medium text-[var(--foreground)]">Enable background auto-fetch</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Runs one timer, skips when repository is missing or when a fetch is already running.</p>
                  </div>
                  <button @click="autoFetchEnabled = !autoFetchEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="autoFetchEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="autoFetchEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="space-y-1.5">
                  <div class="flex items-center justify-between text-[11px] text-[var(--foreground)]">
                    <span>Interval (minutes)</span>
                    <span class="font-mono">{{ autoFetchIntervalMinutes }}</span>
                  </div>
                  <input
                    type="range"
                    min="1"
                    max="60"
                    step="1"
                    data-option="fetch-interval" :value="autoFetchIntervalMinutes"
                    @input="autoFetchIntervalMinutes = normalizeAutoFetchIntervalMinutes(($event.target as HTMLInputElement).value)"
                    class="w-full"
                  />
                  <div class="text-[10px] text-[var(--muted-foreground)]">1-60 minutes. Lower values increase network activity.</div>
                </div>
              </div>
            </div>
          </template>

          <template v-else-if="activeSection === 'preferences'">
            <div class="space-y-4">
              <div class="space-y-3">
                <div class="flex items-center gap-2 text-[10px] font-semibold text-[var(--muted-foreground)] uppercase tracking-wider">
                  <Monitor class="w-3 h-3" />
                  Appearance
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="theme" class="text-xs font-medium text-[var(--foreground)]">Theme</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Dark or light mode</p>
                  </div>
                  <button
                    @click="toggleThemeMode"
                    class="relative w-14 h-7 rounded-full transition-colors duration-300"
                    :class="themeMode === 'dark' ? 'bg-[var(--accent)]' : 'bg-[var(--primary)]'"
                  >
                    <div
                      class="absolute top-0.5 w-6 h-6 rounded-full bg-white shadow-md flex items-center justify-center transition-all duration-300"
                      :class="themeMode === 'dark' ? 'left-0.5' : 'left-[calc(100%-1.625rem)]'"
                    >
                      <Moon v-if="themeMode === 'dark'" class="w-3.5 h-3.5 text-[var(--accent)]" />
                      <Sun v-else class="w-3.5 h-3.5 text-[var(--primary)]" />
                    </div>
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="theme-preset" class="text-xs font-medium text-[var(--foreground)]">Theme Preset</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Grouped dark/light themes</p>
                  </div>
                  <select
                    :value="appPalette"
                    @change="onThemePresetChange"
                    class="w-[240px] px-2.5 py-1.5 text-[11px] rounded bg-[var(--input-background)] border border-[var(--border)] text-[var(--foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]"
                  >
                    <optgroup label="Dark Themes">
                      <option v-for="theme in darkThemeOptions" :key="theme.id" :value="theme.id">
                        {{ themeLabel(theme) }}
                      </option>
                    </optgroup>
                    <optgroup label="Light Themes">
                      <option v-for="theme in lightThemeOptions" :key="theme.id" :value="theme.id">
                        {{ themeLabel(theme) }}
                      </option>
                    </optgroup>
                    <optgroup label="Special Themes">
                      <option v-for="theme in specialThemeOptions" :key="theme.id" :value="theme.id">
                        {{ themeLabel(theme) }}
                      </option>
                    </optgroup>
                  </select>
                </div>

                <DesktopPetSettings />

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="general-font" class="text-xs font-medium text-[var(--foreground)]">General Font Size</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Global UI text scale for panels, labels and dialogs.</p>
                  </div>
                  <div class="w-[290px] max-w-full">
                    <div class="flex items-center justify-between text-[10px] text-[var(--muted-foreground)] mb-1">
                      <span>10px</span>
                      <span class="font-mono text-[var(--foreground)]">{{ generalFontLabel }}</span>
                      <span>40px</span>
                    </div>
                    <input
                      type="range"
                      min="10"
                      max="40"
                      step="1"
                      :value="generalFontSizePx"
                      @input="setGeneralFontFromSlider"
                      class="w-full"
                    />
                  </div>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="commit-font" class="text-xs font-medium text-[var(--foreground)]">Commit Text Size</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Changes text density in commit list and history views only.</p>
                  </div>
                  <div class="w-[290px] max-w-full">
                    <div class="flex items-center justify-between text-[10px] text-[var(--muted-foreground)] mb-1">
                      <span>Tiny</span>
                      <span class="font-mono text-[var(--foreground)]">{{ commitFontLabel }}</span>
                      <span>XXXX-Large</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="8"
                      step="1"
                      :value="commitFontSliderValue"
                      @input="setCommitFontFromSlider"
                      class="w-full"
                    />
                  </div>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="compact" class="text-xs font-medium text-[var(--foreground)]">Compact Mode</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Reduce spacing in commit list</p>
                  </div>
                  <button @click="compactMode = !compactMode" class="relative w-10 h-5 rounded-full transition-colors" :class="compactMode ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="compactMode ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="dummy" class="text-xs font-medium text-[var(--foreground)]">Dummy Mode</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Show beginner descriptions in menus</p>
                  </div>
                  <button @click="dummyMode = !dummyMode" class="relative w-10 h-5 rounded-full transition-colors" :class="dummyMode ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="dummyMode ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="avatars" class="text-xs font-medium text-[var(--foreground)]">Show Avatars</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Show user avatars in commit list</p>
                  </div>
                  <button @click="showAvatars = !showAvatars" class="relative w-10 h-5 rounded-full transition-colors" :class="showAvatars ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="showAvatars ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="github-avatars" class="text-xs font-medium text-[var(--foreground)]">Use GitHub Profile Pictures</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Show real GitHub avatars for commit authors using their email</p>
                  </div>
                  <button @click="githubAvatarsEnabled = !githubAvatarsEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="githubAvatarsEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="githubAvatarsEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="restore" class="text-xs font-medium text-[var(--foreground)]">Restore Session on Start</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Reopen last active tabs and repository</p>
                  </div>
                  <button @click="restoreSession = !restoreSession" class="relative w-10 h-5 rounded-full transition-colors" :class="restoreSession ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="restoreSession ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="motion" class="text-xs font-medium text-[var(--foreground)]">Reduced Motion</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Disable heavy animations</p>
                  </div>
                  <button @click="reducedMotion = !reducedMotion" class="relative w-10 h-5 rounded-full transition-colors" :class="reducedMotion ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="reducedMotion ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="wrap" class="text-xs font-medium text-[var(--foreground)]">Wrap Long Diff Lines</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Wrap long lines instead of horizontal scroll</p>
                  </div>
                  <button @click="wrapDiffLines = !wrapDiffLines" class="relative w-10 h-5 rounded-full transition-colors" :class="wrapDiffLines ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="wrapDiffLines ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="diff-numbers" class="text-xs font-medium text-[var(--foreground)]">Show Diff Line Numbers</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Display old/new line numbers in diff view</p>
                  </div>
                  <button @click="showDiffLineNumbers = !showDiffLineNumbers" class="relative w-10 h-5 rounded-full transition-colors" :class="showDiffLineNumbers ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="showDiffLineNumbers ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="gitkeep" class="text-xs font-medium text-[var(--foreground)]">Notify for .gitkeep Need</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Warn when empty folders are detected</p>
                  </div>
                  <button @click="notifyGitkeep = !notifyGitkeep" class="relative w-10 h-5 rounded-full transition-colors" :class="notifyGitkeep ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="notifyGitkeep ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="gitignore" class="text-xs font-medium text-[var(--foreground)]">Smart .gitignore Wizard</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Suggest generated and private untracked files for .gitignore</p>
                  </div>
                  <button @click="smartGitignoreWizardEnabled = !smartGitignoreWizardEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="smartGitignoreWizardEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="smartGitignoreWizardEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between gap-3 py-2">
                  <label for="options-secret-detection" class="text-xs font-medium text-[var(--foreground)]">Accidental Secret Detector</label>
                  <input data-option="secrets" id="options-secret-detection" v-model="secretDetection" type="checkbox" class="w-4 h-4 accent-[var(--primary)]" />
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="undo" class="text-xs font-medium text-[var(--foreground)]">Undo Destructive Actions</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Delay UI discard, delete, reset and similar actions for 5 seconds. Turn off to run them immediately. Default on.</p>
                  </div>
                  <button @click="destructiveUndoEnabled = !destructiveUndoEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="destructiveUndoEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="destructiveUndoEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="autopsy" class="text-xs font-medium text-[var(--foreground)]">Bug Autopsy</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Enable guided manual bisect from the commit info panel. Default off.</p>
                  </div>
                  <button @click="bugAutopsyEnabled = !bugAutopsyEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="bugAutopsyEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="bugAutopsyEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="identity" class="text-xs font-medium text-[var(--foreground)]">Git Identity Guard</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Warn once per session when a repository remote looks mismatched with the active Git email. Default off.</p>
                  </div>
                  <button @click="identityGuardEnabled = !identityGuardEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="identityGuardEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="identityGuardEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="analyzer" class="text-xs font-medium text-[var(--foreground)]">Commit Analyzer</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Realtime commit quality analysis</p>
                  </div>
                  <button @click="commitAnalyzerEnabled = !commitAnalyzerEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="commitAnalyzerEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="commitAnalyzerEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="empty-commit" class="text-xs font-medium text-[var(--foreground)]">Allow Empty Commit</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Let Commit Changes run with nothing staged. Default off.</p>
                  </div>
                  <button @click="allowEmptyCommit = !allowEmptyCommit" class="relative w-10 h-5 rounded-full transition-colors" :class="allowEmptyCommit ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="allowEmptyCommit ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>
              </div>

              <div class="border-t border-[var(--border)] pt-4 space-y-3">
                <div class="flex items-center gap-2 text-[10px] font-semibold text-[var(--muted-foreground)] uppercase tracking-wider">
                  <SlidersHorizontal class="w-3 h-3" />
                  Optional Helpers
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="org-auto-select" class="text-xs font-medium text-[var(--foreground)]">Auto-select Connected Organisation Repos</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">After organisation search, select only repositories you already have access to. Default off.</p>
                  </div>
                  <button @click="organisationAutoSelectConnected = !organisationAutoSelectConnected" class="relative w-10 h-5 rounded-full transition-colors" :class="organisationAutoSelectConnected ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="organisationAutoSelectConnected ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="org-clear" class="text-xs font-medium text-[var(--foreground)]">Clear Organisation Selection After Clone</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">When a batch clone fully succeeds, clear the selected repository checkboxes. Default off.</p>
                  </div>
                  <button @click="organisationClearSelectionAfterClone = !organisationClearSelectionAfterClone" class="relative w-10 h-5 rounded-full transition-colors" :class="organisationClearSelectionAfterClone ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="organisationClearSelectionAfterClone ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="org-remember" class="text-xs font-medium text-[var(--foreground)]">Remember Organisation Clone Folder</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Keep the last batch-clone destination for the next app session. Default off.</p>
                  </div>
                  <button @click="organisationRememberDestination = !organisationRememberDestination" class="relative w-10 h-5 rounded-full transition-colors" :class="organisationRememberDestination ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="organisationRememberDestination ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="org-links" class="text-xs font-medium text-[var(--foreground)]">Confirm External Repository Links</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Ask before opening organisation repository pages in the browser. Default off.</p>
                  </div>
                  <button @click="confirmExternalRepositoryLinks = !confirmExternalRepositoryLinks" class="relative w-10 h-5 rounded-full transition-colors" :class="confirmExternalRepositoryLinks ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="confirmExternalRepositoryLinks ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>
              </div>

              <div class="border-t border-[var(--border)] pt-4">
                <div class="flex items-center gap-2 text-[10px] font-semibold text-[var(--muted-foreground)] uppercase tracking-wider mb-3">
                  <Layout class="w-3 h-3" />
                  System
                </div>

                <div>
                  <div data-option="git-executable" class="text-xs font-medium text-[var(--foreground)] mb-1.5">Git Executable</div>
                  <div class="flex items-center gap-2 px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs font-mono text-[var(--primary)]">
                    {{ props.gitPath || git.gitPath.value || 'Detecting...' }}
                  </div>
                </div>
              </div>
            </div>
          </template>

          <template v-else-if="activeSection === 'advanced'">
            <div class="space-y-4">
              <div class="space-y-3">
                <div class="flex items-center gap-2 text-[10px] font-semibold text-[var(--muted-foreground)] uppercase tracking-wider">
                  <FlaskConical class="w-3 h-3" />
                  Graph Behavior
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="graph-animation" class="text-xs font-medium text-[var(--foreground)]">Disable Commit Graph Animations</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Disables graph motion except the current HEAD branch ring.</p>
                  </div>
                  <button @click="disableGraphAnimations = !disableGraphAnimations" class="relative w-10 h-5 rounded-full transition-colors" :class="disableGraphAnimations ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="disableGraphAnimations ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="graph-scroll" class="text-xs font-medium text-[var(--foreground)]">Smooth Scroll in Graph</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Used when jumping to commit/search/home/end. Default is off.</p>
                  </div>
                  <button @click="smoothGraphScroll = !smoothGraphScroll" class="relative w-10 h-5 rounded-full transition-colors" :class="smoothGraphScroll ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="smoothGraphScroll ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>
              </div>

              <div class="border-t border-[var(--border)] pt-4 space-y-3">
                <div class="flex items-center justify-between gap-3">
                  <div>
                    <div class="flex items-center gap-2 text-[10px] font-semibold text-[var(--muted-foreground)] uppercase tracking-wider">
                      <PlugZap class="w-3 h-3" />
                      Background Maintenance
                    </div>
                    <div class="text-[10px] text-[var(--muted-foreground)] mt-1">{{ backgroundMaintenanceEnabledCount }} active</div>
                  </div>
                  <div class="flex items-center gap-2">
                    <span class="text-[10px] text-[var(--muted-foreground)]">Every</span>
                    <input
                      type="number"
                      min="2"
                      max="60"
                      step="1"
                      data-option="maintenance-interval" :value="backgroundMaintenanceIntervalMinutes"
                      @input="setBackgroundMaintenanceInterval"
                      class="w-16 px-2 py-1.5 text-[11px] rounded bg-[var(--input-background)] border border-[var(--border)] text-[var(--foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]"
                    />
                    <span class="text-[10px] text-[var(--muted-foreground)]">min</span>
                  </div>
                </div>

                <div class="grid grid-cols-4 gap-2">
                  <button
                    type="button"
                    class="px-2.5 py-1.5 text-[11px] rounded border border-[var(--border)] bg-[var(--secondary)] text-[var(--foreground)] hover:border-[var(--primary)]/35"
                    data-option="maintenance-presets" title="Quiet preset: lightweight refresh and only calm safety reminders."
                    @click="applyBackgroundMaintenancePreset('quiet')"
                  >
                    Quiet
                  </button>
                  <button
                    type="button"
                    class="px-2.5 py-1.5 text-[11px] rounded border border-[var(--border)] bg-[var(--secondary)] text-[var(--foreground)] hover:border-[var(--primary)]/35"
                    title="Guard preset: sync, branch, conflict and review-size reminders."
                    @click="applyBackgroundMaintenancePreset('guard')"
                  >
                    Guard
                  </button>
                  <button
                    type="button"
                    class="px-2.5 py-1.5 text-[11px] rounded border border-[var(--border)] bg-[var(--secondary)] text-[var(--foreground)] hover:border-[var(--primary)]/35"
                    title="Speed preset: preloads small commit details cache without remote work."
                    @click="applyBackgroundMaintenancePreset('speed')"
                  >
                    Speed
                  </button>
                  <button
                    type="button"
                    class="px-2.5 py-1.5 text-[11px] rounded border border-[var(--border)] bg-[var(--background)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    title="Turn all background maintenance helpers off."
                    @click="applyBackgroundMaintenancePreset('off')"
                  >
                    Off
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="health" class="text-xs font-medium text-[var(--foreground)]">Silent Repository Health Refresh</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Quietly refresh status, branches, tags and stashes while the app is visible. Default off.</p>
                  </div>
                  <button @click="backgroundHealthRefreshEnabled = !backgroundHealthRefreshEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="backgroundHealthRefreshEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="backgroundHealthRefreshEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="hygiene" class="text-xs font-medium text-[var(--foreground)]">Remote Hygiene Pulse</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Run silent fetch/prune on a low-frequency pulse or when returning to the app. Default off.</p>
                  </div>
                  <button @click="backgroundRemoteHygieneEnabled = !backgroundRemoteHygieneEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="backgroundRemoteHygieneEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="backgroundRemoteHygieneEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="focus-sync" class="text-xs font-medium text-[var(--foreground)]">Focus Sync Pulse</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">When you return to GitSwamp, quickly refresh status and lightweight repo metadata. Default off.</p>
                  </div>
                  <button @click="backgroundFocusSyncEnabled = !backgroundFocusSyncEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="backgroundFocusSyncEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="backgroundFocusSyncEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="idle" class="text-xs font-medium text-[var(--foreground)]">Idle-only Background Work</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Run maintenance only after a short quiet moment, so typing and scrolling stay untouched. Default off.</p>
                  </div>
                  <button @click="backgroundIdleOnlyEnabled = !backgroundIdleOnlyEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="backgroundIdleOnlyEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="backgroundIdleOnlyEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="stale" class="text-xs font-medium text-[var(--foreground)]">Stale Work Reminder</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">If the same uncommitted work sits for 30 minutes, show a quiet review/stash reminder. Default off.</p>
                  </div>
                  <button @click="backgroundStaleWorkReminderEnabled = !backgroundStaleWorkReminderEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="backgroundStaleWorkReminderEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="backgroundStaleWorkReminderEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="behind" class="text-xs font-medium text-[var(--foreground)]">Behind Branch Reminder</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">After background refresh, warn when the current branch is behind its upstream. Default off.</p>
                  </div>
                  <button @click="backgroundBehindBranchReminderEnabled = !backgroundBehindBranchReminderEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="backgroundBehindBranchReminderEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="backgroundBehindBranchReminderEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>

                <div class="flex items-center justify-between py-2 gap-4">
                  <div>
                    <div data-option="worktree-reminder" class="text-xs font-medium text-[var(--foreground)]">Large Worktree Reminder</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Warn when changed files pass the threshold, before a commit becomes hard to review. Default off.</p>
                  </div>
                  <div class="flex items-center gap-2">
                    <input
                      type="number"
                      min="8"
                      max="500"
                      step="1"
                      :value="backgroundLargeChangeThreshold"
                      @input="setBackgroundLargeChangeThreshold"
                      class="w-16 px-2 py-1.5 text-[11px] rounded bg-[var(--input-background)] border border-[var(--border)] text-[var(--foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]"
                    />
                    <button @click="backgroundLargeChangeReminderEnabled = !backgroundLargeChangeReminderEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="backgroundLargeChangeReminderEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                      <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="backgroundLargeChangeReminderEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                    </button>
                  </div>
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="conflict" class="text-xs font-medium text-[var(--foreground)]">Conflict Reminder Pulse</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">If background status sees unresolved conflicts, surface a small resolver reminder. Default off.</p>
                  </div>
                  <button @click="backgroundConflictReminderEnabled = !backgroundConflictReminderEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="backgroundConflictReminderEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="backgroundConflictReminderEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>
                <div class="flex items-center justify-between gap-3 py-2">
                  <label for="visualise-operations" class="text-xs font-medium text-[var(--foreground)]">Visualise operations</label>
                  <input data-option="visualise" id="visualise-operations" v-model="visualiseOperations" type="checkbox" class="w-4 h-4 accent-[var(--primary)]" />
                </div>

                <div class="flex items-center justify-between py-2">
                  <div>
                    <div data-option="preloader" class="text-xs font-medium text-[var(--foreground)]">Commit Detail Preloader</div>
                    <p class="text-[10px] text-[var(--muted-foreground)] mt-0.5">Warm the existing tiny commit-file cache for the newest commits so first click feels instant. Default off.</p>
                  </div>
                  <button @click="backgroundCommitDetailsPreloadEnabled = !backgroundCommitDetailsPreloadEnabled" class="relative w-10 h-5 rounded-full transition-colors" :class="backgroundCommitDetailsPreloadEnabled ? 'bg-[var(--primary)]' : 'bg-[var(--muted)]'">
                    <div class="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-all" :class="backgroundCommitDetailsPreloadEnabled ? 'left-[calc(100%-1.125rem)]' : 'left-0.5'" />
                  </button>
                </div>
              </div>

              <div class="text-[10px] leading-relaxed text-[var(--muted-foreground)] border border-[var(--border)] rounded-lg p-3 bg-[var(--popover)]/40">
                Background maintenance is skipped while another Git operation is running, while the app is hidden, or when no repository is open.
              </div>
            </div>
          </template>

          <template v-else-if="activeSection === 'organisations'">
            <div class="space-y-4">
              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div class="flex items-center gap-2 text-[10px] font-semibold text-[var(--muted-foreground)] uppercase tracking-wider">
                      <Users class="w-3.5 h-3.5" />
                      Organisation Repositories
                    </div>
                    <p class="mt-1 text-[11px] text-[var(--muted-foreground)]">
                      Search an organisation, team, project, or repo. Connected/private repositories are ranked first, public matches come after.
                    </p>
                  </div>
                  <div class="text-[10px] text-[var(--muted-foreground)]">
                    {{ selectedOrganisationCount }} selected, {{ organisationRepos.length }} loaded
                  </div>
                </div>

                <div class="flex gap-1.5 p-1 rounded-lg bg-[var(--secondary)]/60 border border-[var(--border)]">
                  <button
                    type="button"
                    class="flex-1 px-3 py-1.5 rounded text-xs font-medium transition-colors"
                    :class="organisationCloneMode === 'search'
                      ? 'bg-[var(--primary)] text-white'
                      : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'"
                    @click="organisationCloneMode = 'search'"
                  >
                    Browse providers
                  </button>
                  <button
                    type="button"
                    class="flex-1 px-3 py-1.5 rounded text-xs font-medium transition-colors"
                    :class="organisationCloneMode === 'links'
                      ? 'bg-[var(--primary)] text-white'
                      : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'"
                    @click="organisationCloneMode = 'links'"
                  >
                    Paste links
                  </button>
                </div>

                <div class="flex items-center gap-2">
                  <input
                    data-option="org-folder" v-model="organisationDestination"
                    type="text"
                    placeholder="Destination folder for batch clone"
                    class="flex-1 px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                  <AppButton class="h-8 text-xs bg-[var(--secondary)] text-[var(--foreground)]" @click="browseOrganisationDestination">
                    Browse
                  </AppButton>
                </div>

                <template v-if="organisationCloneMode === 'search'">
                <div data-option="org-provider" class="flex items-center gap-2 flex-wrap">
                  <button
                    v-for="provider in ['github', 'gitlab', 'bitbucket', 'azure', 'all'] as const"
                    :key="provider"
                    class="px-3 py-1.5 rounded text-xs font-medium border transition-colors capitalize"
                    :class="organisationProvider === provider
                      ? 'bg-[var(--primary)]/15 border-[var(--primary)]/30 text-[var(--foreground)]'
                      : 'border-[var(--border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--secondary)]'"
                    @click="organisationProvider = provider"
                  >
                    {{ provider === 'all' ? 'all providers' : provider }}
                  </button>
                </div>

                <div class="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2">
                  <input
                    data-option="org-search" v-model="organisationQuery"
                    type="text"
                    placeholder="Type org, team, project or repo, e.g. acme frontend api"
                    class="flex-1 px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                    @keydown.enter.prevent="searchOrganisationRepos"
                  />
                  <AppButton
                    class="h-8 text-xs bg-[var(--primary)] text-white"
                    :disabled="organisationLoading"
                    @click="searchOrganisationRepos"
                  >
                    <Loader2 v-if="organisationLoading" class="w-3.5 h-3.5 animate-spin" />
                    <template v-else>Search</template>
                  </AppButton>
                  <AppButton
                    class="h-8 text-xs bg-[var(--secondary)] text-[var(--foreground)]"
                    :disabled="!organisationHasSearchContext"
                    @click="saveCurrentOrganisationProfile"
                  >
                    Save search
                  </AppButton>
                </div>

                <div class="grid grid-cols-[minmax(140px,0.7fr)_minmax(140px,0.7fr)_minmax(0,1fr)] gap-2">
                  <select
                    data-option="org-protocol" v-model="organisationCloneProtocol"
                    class="px-2.5 py-2 text-[11px] rounded bg-[var(--input-background)] border border-[var(--border)] text-[var(--foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]"
                  >
                    <option value="https">Clone via HTTPS</option>
                    <option value="ssh">Clone via SSH</option>
                  </select>
                  <select
                    data-option="org-visibility" v-model="organisationVisibilityFilter"
                    class="px-2.5 py-2 text-[11px] rounded bg-[var(--input-background)] border border-[var(--border)] text-[var(--foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]"
                  >
                    <option value="all">Visibility: all</option>
                    <option value="private">Visibility: private</option>
                    <option value="public">Visibility: public</option>
                  </select>
                  <input
                    data-option="org-filter" v-model="organisationLocalFilter"
                    type="text"
                    placeholder="Filter loaded results without searching again"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                  />
                </div>

                <div v-if="organisationError" class="text-[11px] text-[#ef4444]">{{ organisationError }}</div>

                <div class="flex items-center justify-between">
                  <button
                    class="text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                    :disabled="!filteredOrganisationRepos.length"
                    @click="toggleSelectAllOrganisationRepos"
                  >
                    {{ allVisibleOrganisationReposSelected ? 'Clear visible selection' : 'Select visible' }}
                  </button>
                  <div class="text-[11px] text-[var(--muted-foreground)]">
                    {{ selectedOrganisationCount }} selected / {{ filteredOrganisationRepos.length }} visible ({{ organisationRepos.length }} loaded)
                  </div>
                </div>

                <div class="border border-[var(--border)] rounded p-2.5 max-h-[280px] overflow-y-auto bg-[var(--card)]/50">
                  <div v-if="!filteredOrganisationRepos.length && !organisationLoading" class="text-[11px] text-[var(--muted-foreground)] py-2">
                    No repositories match the current search. Try the organisation name first, then narrow with the local filter.
                  </div>
                  <div v-else class="space-y-3">
                    <div
                      v-for="group in organisationResultGroups"
                      :key="group.key"
                      class="rounded border border-[var(--border)] bg-[var(--background)]/55"
                    >
                      <div class="flex items-center justify-between gap-2 border-b border-[var(--border)] px-2.5 py-2">
                        <div class="min-w-0">
                          <div class="flex items-center gap-1.5">
                            <span class="text-[11px] font-semibold text-[var(--foreground)] truncate">{{ group.ownerName }}</span>
                            <span class="px-1.5 py-0.5 rounded bg-[var(--secondary)] text-[9px] uppercase tracking-wide text-[var(--muted-foreground)]">{{ group.provider }}</span>
                            <span class="px-1.5 py-0.5 rounded bg-[var(--primary)]/12 text-[9px] uppercase tracking-wide text-[var(--primary)]">{{ group.ownerType }}</span>
                          </div>
                          <div class="mt-0.5 text-[10px] text-[var(--muted-foreground)]">
                            {{ group.connectedCount }} connected, {{ group.publicCount }} public, {{ group.repos.length }} repositories
                          </div>
                        </div>
                        <button
                          type="button"
                          class="text-[10px] px-2 py-1 rounded bg-[var(--secondary)] text-[var(--foreground)] hover:opacity-90"
                          @click="toggleOrganisationGroup(group)"
                        >
                          {{ isOrganisationGroupSelected(group) ? 'Clear group' : 'Select group' }}
                        </button>
                      </div>

                      <div class="divide-y divide-[var(--border)]/70">
                        <label
                          v-for="repo in group.repos"
                          :key="repo.id"
                          class="flex items-start gap-2 p-2 hover:bg-[var(--secondary)]/35"
                        >
                          <input
                            v-model="organisationSelectedRepoIds"
                            type="checkbox"
                            :value="repo.id"
                            class="mt-0.5"
                          />
                          <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-1.5 min-w-0">
                              <div class="text-[11px] font-medium text-[var(--foreground)] truncate">{{ repo.repoName }}</div>
                              <span
                                class="shrink-0 px-1 py-0 rounded text-[8px] uppercase tracking-wide leading-none"
                                :class="organisationRepoBadge(repo).className"
                                :title="organisationRepoBadge(repo).title"
                              >
                                {{ organisationRepoBadge(repo).label }}
                              </span>
                            </div>
                            <div class="text-[10px] text-[var(--muted-foreground)] truncate">{{ repo.description || repo.fullName }}</div>
                            <div class="flex items-center gap-1.5 mt-1">
                              <button class="text-[10px] px-2 py-0.5 rounded bg-[var(--secondary)] text-[var(--foreground)]" type="button" @click.prevent="copyOrganisationCloneUrl(repo)">Copy URL</button>
                              <button class="text-[10px] px-2 py-0.5 rounded bg-[var(--secondary)] text-[var(--foreground)]" type="button" @click.prevent="openOrganisationRepository(repo)">Open</button>
                            </div>
                          </div>
                          <div class="text-[10px] text-[var(--muted-foreground)] whitespace-nowrap">★ {{ repo.stars }}</div>
                        </label>
                      </div>
                    </div>
                  </div>
                </div>

                <div class="flex items-center gap-2">
                  <AppButton
                    class="h-8 text-xs bg-[#10b981] text-white"
                    :disabled="organisationCloneBusy || selectedOrganisationCount === 0"
                    @click="cloneSelectedOrganisationRepos"
                  >
                    <Loader2 v-if="organisationCloneBusy" class="w-3.5 h-3.5 mr-1 animate-spin" />
                    Clone selected ({{ organisationCloneProtocol.toUpperCase() }})
                  </AppButton>
                  <div class="text-[10px] text-[var(--muted-foreground)]" v-if="organisationCloneBusy">
                    Progress: {{ organisationCloneDone }}/{{ selectedOrganisationCount }} (failed: {{ organisationCloneFailed }})
                  </div>
                </div>
                </template>

                <template v-else>
                  <div class="rounded-lg border border-[var(--border)] bg-[var(--card)]/50 p-3 space-y-2">
                    <p class="text-[11px] text-[var(--muted-foreground)]">
                      Paste a GitHub/GitLab/Bitbucket/Azure repository link, a git URL, or <code>owner/repo</code>.
                      Add one at a time and press Enter, or paste a column of links — each line becomes one repository.
                    </p>
                    <div class="flex items-start gap-2">
                      <textarea
                        ref="organisationManualInputRef"
                        v-model="organisationManualInput"
                        rows="2"
                        data-option="org-manual-input"
                        placeholder="https://github.com/acme/api&#10;https://github.com/acme/web&#10;acme/cli"
                        class="flex-1 px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40 resize-none font-mono"
                        @keydown.enter.prevent="addOrganisationManualRepos"
                      ></textarea>
                      <AppButton
                        class="h-8 text-xs bg-[var(--primary)] text-white"
                        :disabled="!organisationManualInput.trim()"
                        @click="addOrganisationManualRepos"
                      >
                        Add
                      </AppButton>
                    </div>
                    <div class="flex items-center justify-between gap-2">
                      <div v-if="organisationManualError" class="text-[11px] text-[#ef4444]">{{ organisationManualError }}</div>
                      <span v-else class="text-[10px] text-[var(--muted-foreground)]">{{ organisationManualRepos.length }} queued</span>
                      <button
                        v-if="organisationManualRepos.length"
                        type="button"
                        class="text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                        @click="clearOrganisationManualRepos"
                      >
                        Clear all
                      </button>
                    </div>
                  </div>

                  <div class="border border-[var(--border)] rounded p-2.5 max-h-[280px] overflow-y-auto bg-[var(--card)]/50">
                    <div v-if="!organisationManualRepos.length" class="text-[11px] text-[var(--muted-foreground)] py-2">
                      No repositories queued yet. Paste a link above and press Add or Enter.
                    </div>
                    <div v-else class="space-y-2">
                      <div
                        v-for="repo in organisationManualRepos"
                        :key="repo.id"
                        class="flex items-center justify-between gap-2 border border-[var(--border)] rounded p-2 bg-[var(--background)]/55"
                      >
                        <div class="min-w-0">
                          <div class="flex items-center gap-1.5 min-w-0">
                            <span class="text-[11px] font-medium text-[var(--foreground)] truncate">{{ repo.label }}</span>
                            <span class="px-1.5 py-0.5 rounded bg-[var(--secondary)] text-[9px] uppercase tracking-wide text-[var(--muted-foreground)]">{{ repo.provider }}</span>
                          </div>
                          <div class="text-[10px] text-[var(--muted-foreground)] truncate">{{ resolveOrganisationManualCloneUrl(repo) }}</div>
                        </div>
                        <button
                          type="button"
                          class="text-[10px] px-2 py-1 rounded bg-[#ef4444]/20 text-[#ef4444] shrink-0"
                          @click="removeOrganisationManualRepo(repo.id)"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>

                  <div class="flex flex-wrap items-center gap-2">
                    <select
                      v-model="organisationCloneProtocol"
                      class="px-2.5 py-2 text-[11px] rounded bg-[var(--input-background)] border border-[var(--border)] text-[var(--foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]"
                    >
                      <option value="https">Clone via HTTPS</option>
                      <option value="ssh">Clone via SSH</option>
                    </select>
                    <AppButton
                      class="h-8 text-xs bg-[#10b981] text-white"
                      :disabled="organisationManualBusy || organisationManualRepos.length === 0"
                      @click="cloneOrganisationManualRepos"
                    >
                      <Loader2 v-if="organisationManualBusy" class="w-3.5 h-3.5 mr-1 animate-spin" />
                      Clone all ({{ organisationManualRepos.length }})
                    </AppButton>
                    <div class="text-[10px] text-[var(--muted-foreground)]" v-if="organisationManualBusy">
                      Progress: {{ organisationManualDone }}/{{ organisationManualRepos.length }} (failed: {{ organisationManualFailed }})
                    </div>
                  </div>
                </template>
              </div>

              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div data-option="org-profiles" class="text-[10px] font-semibold text-[var(--muted-foreground)] uppercase tracking-wider">Organisation Profiles</div>
                    <p class="mt-1 text-[11px] text-[var(--muted-foreground)]">
                      A profile is a saved organisation search. Use it when you often clone from the same organisation, team, project, or repo prefix.
                    </p>
                  </div>
                  <AppButton
                    class="h-8 text-xs bg-[var(--secondary)] text-[var(--foreground)]"
                    :disabled="!organisationHasSearchContext"
                    @click="saveCurrentOrganisationProfile"
                  >
                    Save current search
                  </AppButton>
                </div>

                <div class="grid grid-cols-4 gap-2">
                  <select
                    v-model="organisationFormProvider"
                    class="px-2.5 py-2 text-[11px] rounded bg-[var(--input-background)] border border-[var(--border)] text-[var(--foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]"
                  >
                    <option value="github">GitHub</option>
                    <option value="gitlab">GitLab</option>
                    <option value="bitbucket">Bitbucket</option>
                    <option value="azure">Azure</option>
                  </select>
                  <input
                    v-model="organisationFormName"
                    type="text"
                    placeholder="Organisation or project"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                    @keydown.enter.prevent="addOrganisationProfile"
                  />
                  <input
                    v-model="organisationFormTeam"
                    type="text"
                    placeholder="Team, optional"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                    @keydown.enter.prevent="addOrganisationProfile"
                  />
                  <input
                    v-model="organisationFormRepoFilter"
                    type="text"
                    placeholder="Repo filter, optional"
                    class="px-3 py-2 bg-[var(--input-background)] border border-[var(--border)] rounded text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--ring)]/40"
                    @keydown.enter.prevent="addOrganisationProfile"
                  />
                </div>

                <div class="flex items-center gap-2">
                  <AppButton class="h-8 text-xs bg-[var(--primary)] text-white" @click="addOrganisationProfile">
                    Save profile
                  </AppButton>
                </div>

                <div class="border border-[var(--border)] rounded p-2.5 max-h-[180px] overflow-y-auto bg-[var(--card)]/50">
                  <div v-if="!organisationProfiles.length" class="text-[11px] text-[var(--muted-foreground)] py-2">
                    No saved organisation profiles yet. Save the current search after you find a useful organisation.
                  </div>
                  <div v-else class="space-y-2">
                    <div v-for="profile in organisationProfiles" :key="profile.id" class="flex items-center justify-between gap-2 border border-[var(--border)] rounded p-2">
                      <div class="min-w-0">
                        <div class="text-[11px] font-medium text-[var(--foreground)] truncate">{{ profile.organisation }} <span class="text-[var(--muted-foreground)]">({{ profile.provider }})</span></div>
                        <div class="text-[10px] text-[var(--muted-foreground)] truncate">
                          Search: {{ [profile.organisation, profile.team, profile.repositoryFilter].filter(Boolean).join(' ') }}
                        </div>
                      </div>
                      <div class="flex items-center gap-1">
                        <button class="text-[10px] px-2 py-1 rounded bg-[var(--secondary)] text-[var(--foreground)]" @click="useOrganisationProfile(profile)">Use</button>
                        <button class="text-[10px] px-2 py-1 rounded bg-[#ef4444]/20 text-[#ef4444]" @click="removeOrganisationProfile(profile.id)">Delete</button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </template>

          <template v-else-if="activeSection === 'updates'">
            <div class="space-y-4">
              <div class="border border-[var(--border)] rounded-lg p-3.5 bg-[var(--popover)]/50 space-y-3">
                <div class="flex items-start justify-between gap-3">
                  <div>
                    <div data-option="updates" class="flex items-center gap-2 text-xs font-semibold text-[var(--foreground)]">
                      <RefreshCw class="w-3.5 h-3.5" />
                      Application updates
                    </div>
                    <p class="mt-1 text-[10px] leading-relaxed text-[var(--muted-foreground)]">
                      Check manually for a newer GitSwamp release. Linux automatic replacement works
                      when the app is running from an AppImage; a .deb installation must be updated manually.
                    </p>
                  </div>
                </div>

                <AppUpdatePanel v-if="appUpdate.isVisible.value" />
                <div v-else-if="updateStatus === 'none'" class="text-[10px] text-[var(--muted-foreground)]">
                  GitSwamp is up to date.
                </div>
                <div v-else-if="updateStatus === 'error'" class="text-[10px] text-[var(--destructive)]">
                  {{ updateError }}
                </div>

                <div class="flex gap-2">
                  <AppButton
                    size="sm"
                    :disabled="updateStatus === 'checking' || updateStatus === 'installing'"
                    @click="appUpdate.check(true)"
                  >
                    <Loader2 v-if="updateStatus === 'checking'" class="w-3 h-3 animate-spin" />
                    <RefreshCw v-else class="w-3 h-3" />
                    {{ updateStatus === 'checking' ? 'Checking…' : 'Check for updates' }}
                  </AppButton>
                  <AppButton
                    v-if="updateInfo && !appUpdate.isVisible.value"
                    size="sm"
                    variant="secondary"
                    @click="appUpdate.openReleasePage"
                  >
                    <ExternalLink class="w-3 h-3" />
                    Manual download
                  </AppButton>
                </div>
              </div>
            </div>
          </template>
        </div>
      </div>

      <div class="px-5 py-3 border-t border-[var(--border)] flex items-center justify-between text-[10px] text-[var(--muted-foreground)]">
        <div class="inline-flex items-center gap-1.5">
          <Shield class="w-3 h-3" />
          Integration tokens are encrypted at rest and never shown in plain text after saving.
        </div>
        <div class="inline-flex items-center gap-1.5 text-[#10b981]" v-if="hasGithubToken">
          <Check class="w-3 h-3" />
          GitHub ready
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-search { position: relative; z-index: 2; padding: 9px 18px; border-bottom: 1px solid var(--border); }
.settings-search-field { display: flex; align-items: center; gap: 8px; width: 100%; border: 1px solid var(--border); border-radius: 6px; padding: 0 9px; background: var(--input-background); color: var(--muted-foreground); }
.settings-search-field:focus-within { border-color: var(--primary); }
.settings-search-field input { min-width: 0; flex: 1; height: 34px; font-size: 13px; color: var(--foreground); background: transparent; outline: none; }
.settings-search-field button { flex-shrink: 0; padding: 3px; border-radius: 4px; }
.settings-search-field button:hover { color: var(--foreground); background: var(--secondary); }
.settings-results { position: absolute; top: calc(100% - 5px); inset-inline-start: 18px; width: clamp(min(320px, calc(100% - 36px)), calc(50% - 18px), calc(100% - 36px)); max-height: min(310px, 60vh); overflow: auto; background: var(--popover); color: var(--foreground); border: 1px solid var(--border); border-radius: 7px; box-shadow: 0 7px 24px #0004; }
.settings-results [role="option"] { min-height: 37px; padding: 6px 9px; display: flex; align-items: center; flex-wrap: wrap; gap: 3px 10px; justify-content: space-between; cursor: pointer; }
.settings-results strong { font-size: 12px; font-weight: 600; }
.settings-results small, .settings-results p { color: var(--muted-foreground); font-size: 11px; }
.settings-results p { padding: 8px; }
.settings-results [aria-selected="true"] { background: var(--secondary); }
.option-highlight { outline: 2px solid var(--primary); outline-offset: 2px; border-radius: 3px; }
</style>
