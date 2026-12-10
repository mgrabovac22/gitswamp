import { enableAutoUnmount, flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import OrganisationBatchClone from "@/features/repository/batch-clone/OrganisationBatchClone.vue";
import { clearProviderSearchCache } from "@/features/repository/batch-clone/providerSearch";

const events = vi.hoisted(() => ({
  progress: null as null | ((event: { payload: { url: string; percent: number } }) => void),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, handler: typeof events.progress) => {
    events.progress = handler;
    return () => {
      events.progress = null;
    };
  }),
}));
vi.mock("@tauri-apps/api/path", () => ({
  homeDir: async () => "/home/ana",
  join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => {}) }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }));
vi.mock("@/shared/notifications/useToast", () => ({ useToast: () => toast }));

const command = vi.mocked(invoke);
const dialogOpen = vi.mocked(openDialog);
const openLink = vi.mocked(openUrl);

const POSIX = !globalThis.navigator.userAgent.toLowerCase().includes("windows");
const BASE = POSIX ? "/home/ana/Repos" : "C:\\Repos";
const SEP = POSIX ? "/" : "\\";
const FOREIGN = POSIX ? "C:\\Repozitoriji" : "/home/ana/Repos";

const githubRepos = [
  { full_name: "acme/api", clone_url: "https://github.com/acme/api.git", description: "Public API", is_private: true, stars: 4, owner_login: "acme", owner_type: "Organization", viewer_permission: "admin" },
  { full_name: "acme/web", clone_url: "https://github.com/acme/web.git", description: "Website", is_private: false, stars: 12, owner_login: "acme", owner_type: "Organization", viewer_permission: "push" },
  { full_name: "ana/notes", clone_url: "https://github.com/ana/notes.git", description: "", is_private: false, stars: 0, owner_login: "ana", owner_type: "User", viewer_login: "ana" },
];
const gitlabRepos = [
  { full_name: "group/sub/tool", path_with_namespace: "group/sub/tool", clone_url_ssh: "git@gitlab.com:group/sub/tool.git", clone_url_https: "https://gitlab.com/group/sub/tool.git", description: "Tool", is_private: true, stars: 1 },
];

let tokens: Record<string, string | null> = {};
let cloneImpl: (args: { url: string; path: string }) => Promise<string> = async ({ url, path }) => `${path}/${url}`;

function mountBatch(props: Record<string, unknown> = {}) {
  const wrapper: VueWrapper = mount(OrganisationBatchClone, {
    props: {
      destination: BASE,
      tokenFor: (provider: string) => tokens[provider] ?? null,
      azureDomain: "",
      ...props,
      "onUpdate:destination": (value: string) => wrapper.setProps({ destination: value }),
    },
  });
  return wrapper;
}

function button(wrapper: VueWrapper, text: string) {
  const buttons = wrapper.findAll("button");
  const found = buttons.find(item => item.text().trim() === text) ?? buttons.find(item => item.text().includes(text));
  if (!found) throw new Error(`Missing button: ${text}`);
  return found;
}

function linkInputs(wrapper: VueWrapper) {
  return wrapper.findAll('ol[aria-label="Repository links"] input');
}

function cloneCalls() {
  return command.mock.calls.filter(([name]) => name === "clone_repo").map(([, args]) => args as Record<string, unknown>);
}

async function paste(input: ReturnType<VueWrapper["get"]>, text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  input.element.dispatchEvent(event);
  await nextTick();
  return event;
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  localStorage.clear();
  clearProviderSearchCache();
  command.mockReset();
  dialogOpen.mockReset();
  openLink.mockClear();
  Object.values(toast).forEach(fn => fn.mockReset());
  events.progress = null;
  tokens = { github: "gh-token", gitlab: "gl-token" };
  cloneImpl = async ({ url, path }) => `${path}${SEP}${url.split("/").pop()}`;
  command.mockImplementation(async (name: string, args?: unknown) => {
    if (name === "search_github_repos") return githubRepos as never;
    if (name === "search_gitlab_repos") return gitlabRepos as never;
    if (name === "clone_repo") return cloneImpl(args as { url: string; path: string }) as never;
    return [] as never;
  });
});

describe("OrganisationBatchClone", () => {
  it("lists every connected account's repositories and clones the admin ones into owner folders", async () => {
    const wrapper = mountBatch();
    await flushPromises();

    expect(wrapper.get('[data-tab="mine"]').attributes("aria-selected")).toBe("true");
    expect(command).toHaveBeenCalledWith("search_github_repos", { token: "gh-token", query: "", includePublic: false, refresh: false });
    expect(command).toHaveBeenCalledWith("search_gitlab_repos", { domain: "gitlab.com", token: "gl-token", query: "" });
    expect(wrapper.text()).toContain("group/sub");
    expect(wrapper.text()).toContain("4 shown of 4");

    await button(wrapper, "Select where I'm admin").trigger("click");
    expect(wrapper.text()).toContain("Clone selected (2)");

    await wrapper.findAll("label").find(label => label.text().includes("Folder per organisation"))!.get("input").setValue(true);
    // Your own repositories rank first, so the preview shows ana/notes.
    expect(wrapper.text()).toContain(`Clones into ${BASE}${SEP}ana${SEP}notes`);

    await button(wrapper, "Clone selected (2)").trigger("click");
    await flushPromises();

    const calls = cloneCalls();
    expect(calls).toHaveLength(2);
    expect(calls).toContainEqual({ url: "https://github.com/acme/api.git", path: `${BASE}${SEP}acme`, shallow: false, folderName: null, token: "gh-token" });
    expect(calls).toContainEqual({ url: "https://github.com/ana/notes.git", path: `${BASE}${SEP}ana`, shallow: false, folderName: null, token: "gh-token" });
    expect(toast.success).toHaveBeenCalledWith("Batch clone finished: 2 cloned.");
    expect(wrapper.text()).toContain("2 / 2 finished");
    expect(localStorage.getItem("gitswamp-clone-path")).toBe(BASE);
    expect(JSON.parse(localStorage.getItem("gitswamp-batch-clone-settings")!)).toMatchObject({ groupByOwner: true });

    await button(wrapper, "Dismiss").trigger("click");
    expect(wrapper.text()).not.toContain("finished");
  });

  it("explains when no provider is connected", async () => {
    tokens = {};
    const wrapper = mountBatch();
    await flushPromises();
    expect(wrapper.text()).toContain("Connect GitHub, GitLab, Bitbucket or Azure DevOps in Integrations");
    expect(command).not.toHaveBeenCalled();
    expect(wrapper.findAll('[data-option="org-provider"] button').filter(chip => chip.attributes("disabled") !== undefined)).toHaveLength(4);

    await button(wrapper, "GitLab").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("Select at least one repository.");
  });

  it("searches an organisation after a pause or on Enter, filters by role and reuses saved searches", async () => {
    localStorage.setItem("gitswamp-batch-clone-tab", "search");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const wrapper = mountBatch();
      await flushPromises();
      expect(wrapper.text()).toContain("Type an organisation or repository name to search.");

      const input = wrapper.get('input[data-testid="org-search-input"]');
      await input.setValue("a");
      await vi.advanceTimersByTimeAsync(700);
      expect(command).not.toHaveBeenCalled();

      await input.setValue("acme");
      await vi.advanceTimersByTimeAsync(599);
      expect(command).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await flushPromises();
      expect(command).toHaveBeenCalledWith("search_github_repos", { token: "gh-token", query: "acme", includePublic: true, refresh: false });
      expect(command).not.toHaveBeenCalledWith("search_gitlab_repos", expect.anything());

      await wrapper.get('select[data-option="org-role"]').setValue("admin");
      expect(wrapper.text()).toContain("2 shown of 3");
      await button(wrapper, "Select visible").trigger("click");
      expect(wrapper.text()).toContain("Clone selected (2)");
      await button(wrapper, "Clear visible").trigger("click");
      expect(wrapper.text()).toContain("Clone selected (0)");

      await wrapper.get('input[data-option="org-filter"]').setValue("notes");
      await button(wrapper, "Save search").trigger("click");
      expect(toast.success).toHaveBeenCalledWith("Search saved.");
      await button(wrapper, "Save search").trigger("click");
      expect(toast.info).toHaveBeenCalledWith("That search is already saved.");

      await wrapper.get('input[data-testid="org-search-input"]').trigger("keydown", { key: "Enter" });
      await flushPromises();
      // Same query and token: served from the cache, no second request.
      expect(command.mock.calls.filter(([name]) => name === "search_github_repos")).toHaveLength(1);

      await wrapper.get('[data-tab="profiles"]').trigger("click");
      expect(wrapper.text()).toContain("filter “notes”");
      await button(wrapper, "Open").trigger("click");
      await flushPromises();
      expect(wrapper.get('[data-tab="search"]').attributes("aria-selected")).toBe("true");
      expect((wrapper.get('input[data-option="org-filter"]').element as HTMLInputElement).value).toBe("notes");

      await wrapper.get('[data-tab="profiles"]').trigger("click");
      await button(wrapper, "Delete").trigger("click");
      expect(wrapper.text()).toContain("No saved searches yet.");
      expect(JSON.parse(localStorage.getItem("gitswamp-organisation-profiles")!)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("adds saved searches from the form and refuses an empty organisation", async () => {
    localStorage.setItem("gitswamp-batch-clone-tab", "profiles");
    const wrapper = mountBatch();
    await button(wrapper, "Save").trigger("click");
    expect(toast.error).toHaveBeenCalledWith("Organisation name is required.");

    await wrapper.get('input[placeholder="Organisation or project"]').setValue("contoso");
    await wrapper.get('input[placeholder="Team (optional)"]').setValue("platform");
    await wrapper.get('input[placeholder="Organisation or project"]').trigger("keydown", { key: "Enter" });
    expect(wrapper.text()).toContain("contoso platform");
    expect((wrapper.get('input[placeholder="Organisation or project"]').element as HTMLInputElement).value).toBe("");
  });

  it("edits pasted links row by row and clones them over SSH with retry for failures", async () => {
    localStorage.setItem("gitswamp-batch-clone-tab", "links");
    const wrapper = mountBatch({ clearAfterClone: true });

    expect(wrapper.text()).toContain("Add at least one repository link.");
    const first = wrapper.get('input[data-option="org-manual-input"]');
    await first.trigger("keydown", { key: "Enter" });
    expect(linkInputs(wrapper)).toHaveLength(1);

    await first.setValue("https://github.com/acme/api/tree/main");
    await first.trigger("keydown", { key: "Enter" });
    expect(linkInputs(wrapper)).toHaveLength(2);

    const pasted = await paste(linkInputs(wrapper)[1]!, "acme/cli\ngit@github.com:acme/api.git\nnope!");
    expect(pasted.defaultPrevented).toBe(true);
    expect(linkInputs(wrapper).map(input => (input.element as HTMLInputElement).value)).toEqual([
      "https://github.com/acme/api/tree/main",
      "acme/cli",
      "git@github.com:acme/api.git",
      "nope!",
      "",
    ]);
    expect(wrapper.text()).toContain("2 ready · 1 invalid");
    expect(wrapper.text()).toContain("Already in the list");
    expect(wrapper.text()).toContain("Not a repository link");

    // A single-line paste is left to the browser.
    expect((await paste(linkInputs(wrapper)[4]!, "acme/one")).defaultPrevented).toBe(false);

    await linkInputs(wrapper)[4]!.trigger("keydown", { key: "Backspace" });
    expect(linkInputs(wrapper)).toHaveLength(4);
    await wrapper.get('button[aria-label="Remove link 4"]').trigger("click");
    await wrapper.get('button[aria-label="Remove link 3"]').trigger("click");
    expect(wrapper.text()).toContain("2 ready");
    expect(wrapper.text()).toContain("Clone 2 repositories");

    await wrapper.findAll('[role="radio"]').find(radio => radio.text() === "ssh")!.trigger("click");
    cloneImpl = async ({ url }) => {
      if (url.includes("cli")) throw new Error("Authentication failed for 'git@github.com'");
      return `${BASE}${SEP}api`;
    };
    await button(wrapper, "Clone 2 repositories").trigger("click");
    await flushPromises();

    expect(cloneCalls().map(call => [call.url, call.token])).toEqual([
      ["git@github.com:acme/api.git", null],
      ["git@github.com:acme/cli.git", null],
    ]);
    expect(wrapper.text()).toContain("1 cloned · 1 failed");
    expect(wrapper.text()).toContain("Authentication failed. Check the provider token");
    expect(toast.warning).toHaveBeenCalledWith("Batch clone finished: 1 cloned, 1 failed.");
    // Nothing is cleared while something still failed.
    expect(linkInputs(wrapper)).toHaveLength(2);

    cloneImpl = async () => `${BASE}${SEP}cli`;
    await button(wrapper, "Retry failed").trigger("click");
    await flushPromises();
    expect(cloneCalls()).toHaveLength(3);
    expect(cloneCalls()[2]!.url).toBe("git@github.com:acme/cli.git");
    expect(wrapper.text()).toContain("2 cloned");
    expect(linkInputs(wrapper)).toHaveLength(1);
    expect((linkInputs(wrapper)[0]!.element as HTMLInputElement).value).toBe("");
  });

  it("marks existing folders as skipped and clears all links on request", async () => {
    localStorage.setItem("gitswamp-batch-clone-tab", "links");
    const wrapper = mountBatch();
    await wrapper.get('input[data-option="org-manual-input"]').setValue("acme/api");
    await button(wrapper, "Add another link").trigger("click");
    await linkInputs(wrapper)[1]!.setValue("https://gitlab.com/group/sub/tool");
    cloneImpl = async ({ url }) => {
      if (url.includes("gitlab")) throw new Error("destination path 'tool' already exists and is not an empty directory");
      return "done";
    };
    await button(wrapper, "Clone 2 repositories").trigger("click");
    await flushPromises();
    expect(cloneCalls()).toContainEqual(expect.objectContaining({ url: "https://gitlab.com/group/sub/tool.git", token: "gl-token" }));
    expect(wrapper.text()).toContain("1 skipped");
    expect(toast.success).toHaveBeenCalledWith("Batch clone finished: 1 cloned, 1 already present.");

    await button(wrapper, "Clear all").trigger("click");
    expect(linkInputs(wrapper)).toHaveLength(1);
  });

  it("pastes from the clipboard into the link rows", async () => {
    localStorage.setItem("gitswamp-batch-clone-tab", "links");
    const readText = vi.fn(async () => "acme/one\nacme/two");
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { readText, writeText: vi.fn(async () => {}) } });
    const wrapper = mountBatch();

    await button(wrapper, "Paste from clipboard").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("2 ready");

    readText.mockResolvedValueOnce("   ");
    await button(wrapper, "Paste from clipboard").trigger("click");
    await flushPromises();
    expect(toast.info).toHaveBeenCalledWith("The clipboard is empty.");

    readText.mockResolvedValueOnce("acme/three");
    await button(wrapper, "Paste from clipboard").trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("3 ready");

    readText.mockRejectedValueOnce(new Error("denied"));
    await button(wrapper, "Paste from clipboard").trigger("click");
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith("Clipboard access was denied. Paste with Ctrl+V instead.");
  });

  it("picks the destination with Browse or Default and warns about another OS's path", async () => {
    localStorage.setItem("gitswamp-batch-clone-tab", "links");
    const wrapper = mountBatch({ destination: FOREIGN });
    expect(wrapper.text()).toContain("belongs to another operating system");

    await button(wrapper, "Default").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:destination")!.at(-1)).toEqual(["/home/ana/Repozitoriji"]);

    dialogOpen.mockResolvedValueOnce(BASE);
    await button(wrapper, "Browse").trigger("click");
    await flushPromises();
    expect(wrapper.emitted("update:destination")!.at(-1)).toEqual([BASE]);
    expect(wrapper.text()).not.toContain("belongs to another operating system");

    await wrapper.setProps({ destination: "  " });
    expect(wrapper.text()).toContain("Choose a destination folder first.");
    expect(button(wrapper, "Clone 0 repositories").attributes("disabled")).toBeDefined();
  });

  it("moves between tabs with the arrow, Home and End keys", async () => {
    localStorage.setItem("gitswamp-batch-clone-tab", "links");
    const wrapper = mountBatch();
    const tab = (id: string) => wrapper.get(`[data-tab="${id}"]`);
    await tab("links").trigger("keydown", { key: "ArrowRight" });
    expect(tab("profiles").attributes("aria-selected")).toBe("true");
    await tab("profiles").trigger("keydown", { key: "ArrowRight" });
    expect(tab("mine").attributes("aria-selected")).toBe("true");
    await tab("mine").trigger("keydown", { key: "ArrowLeft" });
    expect(tab("profiles").attributes("aria-selected")).toBe("true");
    await tab("profiles").trigger("keydown", { key: "Home" });
    expect(tab("mine").attributes("aria-selected")).toBe("true");
    await tab("mine").trigger("keydown", { key: "End" });
    expect(tab("profiles").attributes("aria-selected")).toBe("true");
    await tab("profiles").trigger("keydown", { key: "Tab" });
    expect(tab("profiles").attributes("aria-selected")).toBe("true");
    await tab("search").trigger("focus");
    expect(localStorage.getItem("gitswamp-batch-clone-tab")).toBe("search");
  });

  it("shows clone progress reported by the backend", async () => {
    localStorage.setItem("gitswamp-batch-clone-tab", "links");
    let finish: (value: string) => void = () => {};
    cloneImpl = () => new Promise(resolve => {
      finish = resolve;
    });
    const wrapper = mountBatch();
    await wrapper.get('input[data-option="org-manual-input"]').setValue("acme/api");
    await button(wrapper, "Clone 1 repository").trigger("click");
    await flushPromises();
    expect(events.progress).toBeTypeOf("function");

    events.progress!({ payload: { url: "https://github.com/acme/api.git/", percent: 42 } });
    await nextTick();
    expect(wrapper.text()).toContain("42%");
    events.progress!({ payload: { url: "https://github.com/other/x.git", percent: 90 } });
    await nextTick();
    expect(wrapper.text()).not.toContain("90%");

    finish(`${BASE}${SEP}api`);
    await flushPromises();
    expect(wrapper.text()).toContain("1 / 1 finished");
    expect(events.progress).toBeNull();
  });

  it("copies clone URLs and asks before opening external links when configured", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(globalThis.navigator, "clipboard", { configurable: true, value: { writeText, readText: vi.fn() } });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const wrapper = mountBatch({ confirmExternalLinks: true });
    await flushPromises();

    await wrapper.findAll('button[aria-label="Copy clone URL"]')[0]!.trigger("click");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\//));
    expect(toast.success).toHaveBeenCalledWith("Clone URL copied.");

    await wrapper.findAll('button[aria-label="Open in browser"]')[0]!.trigger("click");
    expect(confirm).toHaveBeenCalled();
    expect(openLink).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await wrapper.findAll('button[aria-label="Open in browser"]')[0]!.trigger("click");
    expect(openLink).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\//));
    confirm.mockRestore();
  });

  it("reloads my repositories without the cache and reports partial failures", async () => {
    const wrapper = mountBatch();
    await flushPromises();
    command.mockImplementation(async (name: string) => {
      if (name === "search_gitlab_repos") throw new Error("GitLab is down");
      return githubRepos as never;
    });
    await wrapper.get('button[aria-label="Reload repositories"]').trigger("click");
    await flushPromises();
    expect(command).toHaveBeenLastCalledWith("search_gitlab_repos", expect.anything());
    expect(command).toHaveBeenCalledWith("search_github_repos", expect.objectContaining({ refresh: true }));
    expect(toast.warning).toHaveBeenCalledWith("Could not load: GitLab");

    command.mockRejectedValue(new Error("offline"));
    await wrapper.get('button[aria-label="Reload repositories"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain("Search failed for GitHub, GitLab.");
  });
});
