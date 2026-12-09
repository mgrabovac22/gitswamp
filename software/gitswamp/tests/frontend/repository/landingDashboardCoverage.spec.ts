import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LandingDashboard from "@/view/repository/LandingDashboard.vue";
import { openUrl } from "@tauri-apps/plugin-opener";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const openUrlMock = vi.mocked(openUrl);

const repos = [
  { name: "alpha", path: "C:/repos/alpha", branch: "main", owner: "me" },
  { name: "beta", path: "C:/repos/beta", branch: "develop" },
];

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function mountDashboard(githubToken: string | null = null, openRepos = repos.slice(0, 1), recentRepos = repos) {
  return mount(LandingDashboard, {
    props: { githubToken, openRepos, recentRepos },
  });
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  openUrlMock.mockReset().mockResolvedValue(undefined as never);
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("LandingDashboard", () => {
  it("shows local overview and emits settings when GitHub is not connected", async () => {
    const wrapper = mountDashboard(null, repos.slice(0, 1), repos);

    expect(wrapper.text()).toContain("Local workspace overview");
    expect(wrapper.text()).toContain("No active repository".replace("No active repository", "alpha"));
    expect(wrapper.text()).toContain("C:/repos/alpha");
    expect(wrapper.text()).toContain("Connect GitHub for assigned work");
    expect(wrapper.text()).toContain("Local only");
    expect(wrapper.text()).toContain("Open repositories");

    const buttons = wrapper.findAll("button");
    const settingsBtn = buttons.find((b) => b.attributes("title") === "Open settings");
    expect(settingsBtn).toBeTruthy();
    await settingsBtn!.trigger("click");
    expect(wrapper.emitted("settings")).toHaveLength(1);

    const connect = buttons.find((b) => b.text().includes("Connect GitHub for assigned work"));
    await connect!.trigger("click");
    expect(wrapper.emitted("settings")).toHaveLength(2);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it("shows empty local state when there are no repositories", () => {
    const wrapper = mountDashboard(null, [], []);
    expect(wrapper.text()).toContain("No active repository");
    expect(wrapper.text()).toContain("Browse, clone, or init a repository to start.");
    expect(wrapper.text()).toContain("0"); // open repos stat
  });

  it("loads GitHub dashboard, filters items, and opens items in browser", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === "https://api.github.com/user") {
        return jsonResponse({ login: "octocat" });
      }
      if (url.startsWith("https://api.github.com/issues?")) {
        return jsonResponse([
          {
            number: 12,
            title: "Fix login bug",
            html_url: "https://github.com/acme/app/issues/12",
            updated_at: "2026-12-07T11:30:00Z",
            repository_url: "https://api.github.com/repos/acme/app",
          },
          {
            number: 99,
            title: "Ignore PR in issues list",
            html_url: "https://github.com/acme/app/pull/99",
            updated_at: "2026-12-07T11:00:00Z",
            pull_request: { url: "x" },
            repository_url: "https://api.github.com/repos/acme/app",
          },
          { bad: true },
        ]);
      }
      if (url.startsWith("https://api.github.com/search/issues?")) {
        expect(url).toContain("author%3Aoctocat");
        return jsonResponse({
          total_count: 1,
          items: [
            {
              number: 34,
              title: "Add dashboard tests",
              html_url: "https://github.com/acme/app/pull/34",
              updated_at: "2026-12-06T12:00:00Z",
              repository: { full_name: "acme/app" },
            },
          ],
        });
      }
      throw new Error(`Unexpected url ${url}`);
    });

    const wrapper = mountDashboard("ghp_test", [], repos);
    await flushPromises();
    await flushPromises();

    expect(wrapper.text()).toContain("GitHub: @octocat");
    expect(wrapper.text()).toContain("My open pull requests");
    expect(wrapper.text()).toContain("Issues assigned to me");
    expect(wrapper.text()).toContain("#34 acme/app");
    expect(wrapper.text()).toContain("Add dashboard tests");
    expect(wrapper.text()).toContain("#12 acme/app");
    expect(wrapper.text()).toContain("Fix login bug");
    expect(wrapper.text()).not.toContain("#99");

    const inputs = wrapper.findAll("input");
    expect(inputs).toHaveLength(2);
    await inputs[0]!.setValue("missing");
    expect(wrapper.text()).toContain("No matching pull requests");
    await inputs[0]!.setValue("dashboard");
    expect(wrapper.text()).toContain("Add dashboard tests");

    await inputs[1]!.setValue("login");
    expect(wrapper.text()).toContain("Fix login bug");
    await inputs[1]!.setValue("zzz");
    expect(wrapper.text()).toContain("No matching issues");

    const prButton = wrapper.findAll("button").find((b) => b.text().includes("Add dashboard tests"));
    expect(prButton).toBeTruthy();
    await prButton!.trigger("click");
    expect(openUrlMock).toHaveBeenCalledWith("https://github.com/acme/app/pull/34");
  });

  it("handles GitHub errors and allows refresh", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(jsonResponse({ message: "bad" }, 401));

    const wrapper = mountDashboard("token-1");
    await flushPromises();
    await flushPromises();

    expect(wrapper.text()).toContain("GitHub HTTP 401");
    expect(wrapper.text()).not.toContain("@octocat");

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/user")) return jsonResponse({ login: "mona" });
      if (url.includes("/issues?")) return jsonResponse([]);
      if (url.includes("/search/issues?")) return jsonResponse({ items: [], total_count: 0 });
      throw new Error(`Unexpected ${url}`);
    });

    const refresh = wrapper.find('button[title="Refresh dashboard"]');
    expect(refresh.exists()).toBe(true);
    await refresh.trigger("click");
    await flushPromises();
    await flushPromises();

    expect(wrapper.text()).toContain("GitHub: @mona");
    expect(wrapper.text()).toContain("No open pull requests authored by you.");
    expect(wrapper.text()).toContain("No open issues assigned to you.");
  });

  it("clears dashboard when token becomes empty and shows timeout message on abort", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/user")) return jsonResponse({ login: "octo" });
      if (url.includes("/issues?")) return jsonResponse([]);
      if (url.includes("/search/issues?")) return jsonResponse({ items: [], total_count: 0 });
      throw new Error(`Unexpected ${url}`);
    });

    const wrapper = mountDashboard("token");
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain("@octo");

    await wrapper.setProps({ githubToken: "   " });
    await flushPromises();
    expect(wrapper.text()).toContain("Local workspace overview");
    expect(wrapper.text()).not.toContain("@octo");

    const abortError = Object.assign(new Error("aborted"), { name: "AbortError" });
    fetchMock.mockRejectedValueOnce(abortError);
    await wrapper.setProps({ githubToken: "token2" });
    await flushPromises();
    await flushPromises();
    expect(wrapper.text()).toContain("GitHub dashboard timed out.");
  });
});
