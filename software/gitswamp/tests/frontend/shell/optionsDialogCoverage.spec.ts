import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import OptionsDialog from "@/view/shell/OptionsDialog.vue";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/path", () => ({ homeDir: async () => "C:/Users/test" }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ onCloseRequested: vi.fn() }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
vi.mock("@/shared/notifications/useToast", () => ({ useToast: () => toast }));

const updateStatus = ref("idle");
const updateInfo = ref<{ version: string; notes: string } | null>(null);
const updateError = ref<string | null>(null);
const updateVisible = ref(false);
vi.mock("@/features/updater/useAppUpdate", () => ({
  useAppUpdate: () => ({
    status: updateStatus,
    info: updateInfo,
    errorMessage: updateError,
    isVisible: updateVisible,
    check: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
    openReleasePage: vi.fn(),
  }),
}));

const gitState = {
  gitPath: ref("C:/Program Files/Git/bin/git.exe"),
  githubToken: ref(""),
  githubUser: ref<string | null>(null),
  providerTokens: ref<Record<string, string>>({
    github: "",
    gitlab: "glpat",
    "gitlab-self:gitlab.example.com": "selftok",
    bitbucket: "bbtok",
    "bitbucket-username": "bbuser",
    azure: "aztok",
    "azure-domain": "dev.azure.com/myorg",
  }),
  error: ref<string | null>(null),
  // Token writes go through the same Tauri command the real composable uses.
  saveProviderToken: async (provider: string, token: string) => {
    await invoke("save_provider_token", { provider, token });
  },
  deleteProviderToken: async (provider: string) => {
    await invoke("delete_provider_token", { provider });
  },
  reloadAuthTokens: async () => {},
};
vi.mock("@/domain/git/UseGit", () => ({ useGit: () => gitState }));

const command = vi.mocked(invoke);
const dialogOpen = vi.mocked(openDialog);
const openLink = vi.mocked(openUrl);

function mountDialog(props: { initialSection?: string; gitPath?: string } = {}) {
  return mount(OptionsDialog, {
    props: { gitPath: props.gitPath ?? "C:/Program Files/Git/bin/git.exe", initialSection: props.initialSection as never },
    global: {
      stubs: {
        AppUpdatePanel: { template: '<div data-testid="update-panel">update-panel</div>' },
        DesktopPetSettings: { template: '<div data-testid="pet-settings">pet-settings</div>' },
      },
    },
  });
}

function byText(wrapper: ReturnType<typeof mountDialog>, selector: string, text: string) {
  const found = wrapper.findAll(selector).find((n) => n.text().trim().includes(text));
  if (!found) throw new Error(`Missing ${selector} containing: ${text}`);
  return found;
}

function switchByLabel(wrapper: ReturnType<typeof mountDialog>, label: string) {
  const row = wrapper.findAll("div.flex.items-center.justify-between").find((item) => item.text().includes(label));
  if (!row) throw new Error(`Missing row: ${label}`);
  const btn = row.findAll("button").find((b) => b.classes().some((c) => c.includes("rounded-full")));
  if (!btn) throw new Error(`Missing switch for: ${label}`);
  return btn;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-app-theme");
  document.documentElement.style.removeProperty("--font-size");
  document.documentElement.style.removeProperty("--ui-font-size");
  command.mockReset();
  dialogOpen.mockReset();
  openLink.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  toast.warning.mockReset();
  toast.info.mockReset();
  updateVisible.value = false;
  gitState.gitPath.value = "C:/Program Files/Git/bin/git.exe";
  gitState.githubToken.value = "";
  gitState.githubUser.value = null;
  gitState.error.value = null;
  gitState.providerTokens.value = {
    github: "",
    gitlab: "glpat",
    "gitlab-self:gitlab.example.com": "selftok",
    bitbucket: "bbtok",
    "bitbucket-username": "bbuser",
    azure: "aztok",
    "azure-domain": "dev.azure.com/myorg",
  };
  command.mockImplementation(async (name: string) => {
    const responses: Record<string, unknown> = {
      get_git_path: "C:/Program Files/Git/bin/git.exe",
      github_get_user: { login: "octo" },
      github_list_ssh_keys: [{ id: 1, title: "Laptop", key: "ssh-ed25519 AAAA", fingerprint: "fp", created_at: "now" }],
      bitbucket_list_ssh_keys: [{ uuid: "{1}", label: "BB Key", key: "ssh-rsa AAAA", fingerprint: "bbfp", created_on: "today" }],
      search_github_repos: [
        { full_name: "acme/api", clone_url: "https://github.com/acme/api.git", description: "API", is_private: false, stars: 5, owner_login: "acme", owner_type: "Organization", is_public_search_result: false },
        { full_name: "acme/web", clone_url: "https://github.com/acme/web.git", description: "Web", is_private: true, stars: 2, owner_login: "acme", owner_type: "Organization", is_public_search_result: false },
      ],
      search_gitlab_repos: [{ full_name: "acme/gl", path_with_namespace: "acme/gl", clone_url_ssh: "git@gitlab.com:acme/gl.git", clone_url_https: "https://gitlab.com/acme/gl.git", description: "GL", is_private: true, stars: 1 }],
      search_bitbucket_repos: [{ full_name: "acme/bb", clone_url_ssh: "git@bitbucket.org:acme/bb.git", clone_url_https: "https://bitbucket.org/acme/bb.git", description: "BB", is_private: false, stars: 3 }],
      search_azure_repos: [{ full_name: "acme/az", clone_url_ssh: "git@ssh.dev.azure.com:v3/acme/az/az", clone_url_https: "https://dev.azure.com/myorg/acme/_git/az", description: "AZ", is_private: true, stars: 0 }],
      clone_repo: "C:/Repozitoriji/acme",
      save_github_token: null,
      delete_github_token: null,
      save_provider_token: null,
      delete_provider_token: null,
      verify_bitbucket_token: { username: "bbuser", display_name: "BB User" },
      generate_and_add_github_ssh_key: "ok",
      add_existing_github_ssh_key: "ok",
      delete_github_ssh_key: null,
      generate_and_add_bitbucket_ssh_key: "ok",
      add_existing_bitbucket_ssh_key: "ok",
      delete_bitbucket_ssh_key: null,
      generate_and_push_gitlab_self_ssh_key: "ok",
      check_github_oauth_status: { status: "pending" },
      start_github_oauth: { device_code: "dc", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 600, interval: 0 },
      open_url: null,
      get_available_external_tools: [],
    };
    return (responses[name] ?? null) as never;
  });
});

enableAutoUnmount(afterEach);

describe("OptionsDialog coverage", () => {
  it("opens on requested section and supports nav/search/close", async () => {
    const wrapper = mountDialog({ initialSection: "preferences" });
    expect(wrapper.text()).toContain("Appearance");

    const search = wrapper.get('input[aria-label="Search settings"]');
    await search.setValue("visualise");
    await search.trigger("keydown", { key: "ArrowDown" });
    await search.trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(wrapper.text()).toContain("Visualise operations");

    await search.setValue("zzzz-no-match");
    await flushPromises();
    expect(wrapper.text()).toContain("No matching settings");
    await wrapper.get('button[aria-label="Clear settings search"]').trigger("click");
    expect((search.element as HTMLInputElement).value).toBe("");

    updateVisible.value = true;
    await byText(wrapper, "button", "Updates").trigger("click");
    expect(wrapper.find('[data-testid="update-panel"]').exists()).toBe(true);
    await byText(wrapper, "button", "Integrations").trigger("click");
    expect(wrapper.text()).toContain("GitHub");
    await wrapper.get('button[title="Close options"]').trigger("click");
    expect(wrapper.emitted("close")).toBeTruthy();
  });

  it("handles git integration actions and auto fetch controls", async () => {
    const wrapper = mountDialog({ initialSection: "git" });
    expect(wrapper.text()).toContain("Git Runtime");

    await byText(wrapper, "button", "Refresh").trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("get_git_path");

    await byText(wrapper, "button", "Download").trigger("click");
    expect(openLink).toHaveBeenCalled();

    await byText(wrapper, "button", "Install Git").trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("install_git");
    expect(toast.success).toHaveBeenCalled();

    await switchByLabel(wrapper, "Enable background auto-fetch").trigger("click");
    await wrapper.get('input[data-option="fetch-interval"]').setValue("7");
    expect(localStorage.getItem("gitswamp-auto-fetch-enabled")).toBe("false");
    expect(localStorage.getItem("gitswamp-auto-fetch-interval-minutes")).toBe("7");

    await byText(wrapper, "button", "Advanced").trigger("click");
    expect(wrapper.text()).toContain("Graph Behavior");
  });

  it("toggles preferences, appearance, and helper switches", async () => {
    localStorage.setItem("gitswamp-font-size", "medium");
    const wrapper = mountDialog({ initialSection: "preferences" });
    await flushPromises();

    await switchByLabel(wrapper, "Dark or light mode").trigger("click");
    await flushPromises();
    expect(localStorage.getItem("gitswamp-theme-mode")).toBe("light");
    await wrapper.get("select").setValue("github-light");
    await flushPromises();
    expect(localStorage.getItem("gitswamp-theme-palette")).toBe("github-light");

    const sliders = wrapper.findAll('input[type="range"]');
    await sliders[0].setValue("22");
    await sliders[1].setValue("5");
    expect(localStorage.getItem("gitswamp-general-font-size")).toBe("22");
    expect(localStorage.getItem("gitswamp-font-size")).toBe("xlarge");

    const toggles = [
      "Compact Mode",
      "Dummy Mode",
      "Show Avatars",
      "Use GitHub Profile Pictures",
      "Restore Session on Start",
      "Reduced Motion",
      "Wrap Long Diff Lines",
      "Show Diff Line Numbers",
      "Notify for .gitkeep Need",
      "Smart .gitignore Wizard",
      "Undo Destructive Actions",
      "Bug Autopsy",
      "Git Identity Guard",
      "Commit Analyzer",
      "Allow Empty Commit",
      "Auto-select Connected Organisation Repos",
      "Clear Organisation Selection After Clone",
      "Remember Organisation Clone Folder",
      "Confirm External Repository Links",
    ];
    for (const label of toggles) {
      await switchByLabel(wrapper, label).trigger("click");
    }

    await wrapper.get('input[data-option="secrets"]').setValue(true);
    expect(localStorage.getItem("gitswamp-secret-detector-enabled")).toBe("true");
    expect(localStorage.getItem("gitswamp-compact-mode")).toBe("true");
    expect(localStorage.getItem("gitswamp-smart-gitignore-wizard-enabled")).toBe("false");
    expect(localStorage.getItem("gitswamp-identity-guard-enabled")).toBe("true");
    expect(localStorage.getItem("gitswamp-allow-empty-commit")).toBe("true");
    expect(localStorage.getItem("gitswamp-confirm-external-repository-links")).toBe("true");
  });

  it("controls advanced background maintenance settings and presets", async () => {
    const wrapper = mountDialog({ initialSection: "advanced" });
    expect(wrapper.text()).toContain("Background Maintenance");

    await wrapper.get('input[data-option="maintenance-interval"]').setValue("25");
    await byText(wrapper, "button", "Guard").trigger("click");
    await byText(wrapper, "button", "Quiet").trigger("click");
    await byText(wrapper, "button", "Speed").trigger("click");
    await byText(wrapper, "button", "Off").trigger("click");
    expect(toast.success).toHaveBeenCalled();

    const labels = [
      "Disable Commit Graph Animations",
      "Smooth Scroll in Graph",
      "Silent Repository Health Refresh",
      "Remote Hygiene Pulse",
      "Focus Sync Pulse",
      "Idle-only Background Work",
      "Stale Work Reminder",
      "Behind Branch Reminder",
      "Conflict Reminder Pulse",
      "Commit Detail Preloader",
    ];
    for (const label of labels) {
      await switchByLabel(wrapper, label).trigger("click");
    }

    await wrapper.get('input[type="number"][min="8"]').setValue("55");
    await switchByLabel(wrapper, "Large Worktree Reminder").trigger("click");
    await wrapper.get('input[data-option="visualise"]').setValue(true);
    expect(localStorage.getItem("gitswamp-visualise-operations")).toBe("true");

    const saved = localStorage.getItem("gitswamp-background-maintenance-settings");
    expect(saved).toBeTruthy();
    expect(saved).toContain("intervalMinutes");
  });

  it("exercises integrations and organisation search/clone flows", async () => {
    const wrapper = mountDialog({ initialSection: "integrations" });
    await flushPromises();

    // GitLab tab: save token
    await byText(wrapper, "button", "GitLab").trigger("click");
    expect(wrapper.find('[data-option="gitlab-token"]').exists()).toBe(true);
    await wrapper.get('input[placeholder="GitLab personal access token"]').setValue("gl-new");
    // GitLab is already connected in the fixture, so the save button reads "Replace".
    const gitlabSave = wrapper.findAll("button").find((b) => b.text() === "Save" || b.text() === "Replace");
    expect(gitlabSave).toBeTruthy();
    await gitlabSave!.trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("save_provider_token", expect.objectContaining({ provider: "gitlab", token: "gl-new" }));

    // Azure tab: save token
    await byText(wrapper, "button", "Azure DevOps").trigger("click");
    expect(wrapper.find('[data-option="azure-token"]').exists()).toBe(true);
    await wrapper.get('input[placeholder="dev.azure.com/myorg"]').setValue("dev.azure.com/org2");
    await wrapper.get('input[placeholder="Azure PAT"]').setValue("az-new");
    const azSave = wrapper.findAll("button").find((b) => b.text() === "Save" || b.text() === "Replace");
    expect(azSave).toBeTruthy();
    await azSave!.trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("save_provider_token", expect.objectContaining({ provider: "azure" }));

    // Bitbucket tab: verify
    await byText(wrapper, "button", "Bitbucket").trigger("click");
    const testBtn = wrapper.findAll("button").find((b) => b.text() === "Test");
    expect(testBtn).toBeTruthy();
    await testBtn!.trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("verify_bitbucket_token", expect.objectContaining({ token: "bbtok" }));

    // Organisations: GitHub is not connected in this fixture, so the search starts on a connected provider.
    await byText(wrapper, "button", "Organisations").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Organisation Repositories");
    await wrapper.get('[data-tab="search"]').trigger("click");
    await wrapper.get('input[data-testid="org-search-input"]').setValue("acme");
    await wrapper.get('input[data-testid="org-search-input"]').trigger("keydown", { key: "Enter" });
    await flushPromises();
    expect(command).toHaveBeenCalledWith("search_gitlab_repos", expect.objectContaining({ query: "acme" }));
    expect(command).not.toHaveBeenCalledWith("search_github_repos", expect.anything());

    // Connecting GitHub enables its chip; search, filter, select and clone from it.
    gitState.providerTokens.value = { ...gitState.providerTokens.value, github: "ghp_test" };
    await flushPromises();
    const githubChip = wrapper.findAll('[data-option="org-provider"] button').find((b) => b.text() === "GitHub");
    expect(githubChip?.attributes("disabled")).toBeUndefined();
    await githubChip!.trigger("click");
    await flushPromises();
    await wrapper.get('input[data-testid="org-search-input"]').setValue("acme");
    const searchButton = wrapper.findAll("button").find((b) => b.text() === "Search");
    expect(searchButton).toBeTruthy();
    await searchButton!.trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("search_github_repos", expect.objectContaining({ query: "acme", includePublic: true }));
    expect(wrapper.text()).toContain("acme");
    expect(wrapper.text()).toContain("api");

    await wrapper.get('input[data-option="org-filter"]').setValue("api");
    const checks = wrapper.findAll('input[type="checkbox"][aria-label^="Select "]');
    expect(checks.length).toBeGreaterThan(0);
    await checks[0].setValue(true);

    dialogOpen.mockResolvedValueOnce("C:/tmp/repos");
    await wrapper.findAll("button").find((b) => b.text() === "Browse")!.trigger("click");
    await flushPromises();
    expect((wrapper.get('input[data-option="org-folder"]').element as HTMLInputElement).value).toBe("C:/tmp/repos");

    const clone = wrapper.findAll("button").find((b) => b.text().includes("Clone selected (1)"));
    expect(clone).toBeTruthy();
    await clone!.trigger("click");
    await flushPromises();
    expect(command).toHaveBeenCalledWith("clone_repo", expect.objectContaining({ path: expect.stringContaining("C:/tmp/repos") }));

    await wrapper.findAll("button").find((b) => b.text().includes("Save search"))!.trigger("click");
    await flushPromises();
    expect(localStorage.getItem("gitswamp-organisation-profiles")).toContain("acme");
  });

  it("queues pasted repository links one row at a time in the paste links tab", async () => {
    const wrapper = mountDialog({ initialSection: "organisations" });
    await flushPromises();

    await wrapper.get('[data-tab="links"]').trigger("click");

    const first = wrapper.get('input[data-option="org-manual-input"]');
    await first.setValue("https://github.com/acme/api/");
    await first.trigger("keydown", { key: "Enter" });
    await flushPromises();

    let rows = wrapper.findAll('ol[aria-label="Repository links"] input');
    expect(rows).toHaveLength(2);
    await rows[1].setValue("https://github.com/acme/web/tree/main");
    await byText(wrapper, "button", "Add another link").trigger("click");
    rows = wrapper.findAll('ol[aria-label="Repository links"] input');
    await rows[2].setValue("acme/cli");
    await byText(wrapper, "button", "Add another link").trigger("click");
    rows = wrapper.findAll('ol[aria-label="Repository links"] input');
    await rows[3].setValue("git@github.com:acme/daemon.git");
    await flushPromises();

    const text = wrapper.text();
    expect(text).toContain("acme/api");
    expect(text).toContain("acme/web");
    expect(text).toContain("acme/cli");
    expect(text).toContain("acme/daemon");
    expect(text).toContain("4 ready");
    expect(text).toContain("Clone 4 repositories");

    await wrapper.get('button[aria-label="Remove link 4"]').trigger("click");
    expect(wrapper.text()).toContain("3 ready");
  });
});
