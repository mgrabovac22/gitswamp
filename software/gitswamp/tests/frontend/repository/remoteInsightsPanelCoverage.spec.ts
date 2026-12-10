import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RemoteInsightsPanel from "@/view/repository/RemoteInsightsPanel.vue";
import { openUrl } from "@tauri-apps/plugin-opener";

vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const openUrlMock = vi.mocked(openUrl);

const baseProps = {
  mode: "pull-request-detail" as const,
  pullRequest: null,
  issue: null,
  remoteBranches: [],
  remoteName: "origin",
  currentBranch: "main",
};

function mountPanel(overrides: Record<string, unknown> = {}) {
  return mount(RemoteInsightsPanel, {
    props: { ...baseProps, ...overrides },
    global: {
      stubs: {
        BranchCombobox: {
          props: ["label", "modelValue", "branches", "excluded", "preferred", "recommendation"],
          emits: ["update:modelValue"],
          template: `<label class="branch-combobox-stub"><span>{{ label }}</span><button type="button" class="pick" @click="$emit('update:modelValue', branches.find((b) => b !== excluded) || '')">pick</button><span class="value">{{ modelValue }}</span></label>`,
        },
        RemoteConversation: {
          props: ["client", "number", "kind", "author", "createdAt", "body"],
          template: `<div class="remote-conversation-stub" :data-kind="kind" :data-number="number">{{ body }}</div>`,
        },
      },
    },
  });
}

const samplePr = {
  number: 42,
  title: "Fix bug",
  state: "open",
  draft: false,
  merged: false,
  url: "https://github.com/acme/app/pull/42",
  description: "Details here",
  author: "octo",
  createdAt: "2026-12-07T00:00:00Z",
  sourceBranch: "feature/x",
  targetBranch: "main",
  assignees: ["alice"],
  requestedReviewers: ["bob"],
  labels: [{ name: "bug", color: "ff0000", description: "Bug" }],
  milestone: { title: "v1", openIssues: 1, closedIssues: 3 },
  linkedIssues: [{ number: 1, title: "Issue one", url: "https://github.com/acme/app/issues/1" }],
  mergeable: true,
  mergeableState: "clean",
  commitsCount: 2,
  changedFiles: 1,
  additions: 5,
  deletions: 2,
  reviewComments: 3,
  linkedCommits: [{ sha: "abcdef1234567", title: "commit msg", url: "https://github.com/acme/app/commit/abcdef1234567" }],
  files: [{ filename: "a.ts", status: "modified", additions: 5, deletions: 2, url: "https://github.com/acme/app/pull/42/files#diff-a" }],
};

const sampleIssue = {
  number: 7,
  title: "Crash on start",
  state: "open",
  url: "https://github.com/acme/app/issues/7",
  description: "Boom",
  author: "octo",
  createdAt: "2026-12-07T00:00:00Z",
  assignees: [],
  labels: [],
  milestone: null,
  linkedPullRequests: [{ number: 42, title: "Fix", url: "https://github.com/acme/app/pull/42" }],
  linkedIssues: [],
  linkedCommits: [],
};

enableAutoUnmount(afterEach);

beforeEach(() => {
  openUrlMock.mockReset().mockResolvedValue(undefined as never);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("RemoteInsightsPanel", () => {
  it("renders empty detail state and emits close", async () => {
    const wrapper = mountPanel({ mode: "pull-request-detail", pullRequest: null, detailLoading: false });
    expect(wrapper.text()).toContain("Select a pull request or issue.");
    await wrapper.find("header.toolbar button").trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);

    const loading = mountPanel({ mode: "issue-detail", issue: null, detailLoading: true });
    expect(loading.text()).toContain("Loading details");
  });

  it("renders pull request detail, switches tabs, and opens external links", async () => {
    const wrapper = mountPanel({ mode: "pull-request-detail", pullRequest: samplePr });

    expect(wrapper.text()).toContain("Fix bug");
    expect(wrapper.text()).toContain("#42");
    expect(wrapper.text()).toContain("feature/x");
    expect(wrapper.text()).toContain("main");
    expect(wrapper.text()).toContain("No conflicts reported by GitHub");
    expect(wrapper.text()).toContain("alice");
    expect(wrapper.text()).toContain("bob");
    expect(wrapper.text()).toContain("bug");
    expect(wrapper.text()).toContain("v1");

    const openOnGithub = wrapper.findAll("button").find((b) => b.text().includes("Open on GitHub"));
    expect(openOnGithub).toBeTruthy();
    await openOnGithub!.trigger("click");
    expect(openUrlMock).toHaveBeenCalledWith(samplePr.url);

    const tabs = wrapper.findAll("nav.tabs button");
    expect(tabs).toHaveLength(4);

    await tabs[1]!.trigger("click");
    expect(wrapper.text()).toContain("commit msg");
    expect(wrapper.text()).toContain("abcdef1");
    const commitBtn = wrapper.findAll("button").find((b) => b.text().includes("commit msg"));
    await commitBtn!.trigger("click");
    expect(openUrlMock).toHaveBeenCalledWith(samplePr.linkedCommits[0]!.url);

    await tabs[2]!.trigger("click");
    expect(wrapper.text()).toContain("a.ts");
    expect(wrapper.text()).toContain("+5");
    expect(wrapper.text()).toContain("−2");
    const fileBtn = wrapper.findAll("button").find((b) => b.text().includes("a.ts"));
    await fileBtn!.trigger("click");
    expect(openUrlMock).toHaveBeenCalledWith(samplePr.files[0]!.url);

    await tabs[3]!.trigger("click");
    const convos = wrapper.findAll(".remote-conversation-stub");
    expect(convos.some((n) => n.attributes("data-kind") === "review")).toBe(true);
    expect(convos.some((n) => n.attributes("data-kind") === "conversation")).toBe(true);
  });

  it("renders issue detail metadata and related work links", async () => {
    const wrapper = mountPanel({ mode: "issue-detail", issue: sampleIssue });
    expect(wrapper.text()).toContain("Crash on start");
    expect(wrapper.text()).toContain("No assignees");
    expect(wrapper.text()).toContain("No labels");
    expect(wrapper.text()).toContain("No milestone");
    expect(wrapper.text()).toContain("#42");

    const related = wrapper.findAll("button.related");
    expect(related).toHaveLength(1);
    await related[0]!.trigger("click");
    expect(openUrlMock).toHaveBeenCalledWith("https://github.com/acme/app/pull/42");
  });

  it("submits issue creation payload and toggles metadata", async () => {
    const wrapper = mountPanel({
      mode: "issue-create",
      issue: null,
      pullRequest: null,
      createOptions: {
        labels: [{ name: "bug", color: "ff0000", description: "" }],
        milestones: [{ number: 1, title: "v1", openIssues: 0, closedIssues: 0 }],
        assignees: [{ login: "alice" }],
        reviewers: [{ login: "bob" }],
      },
    });

    expect(wrapper.text()).toContain("New issue");
    const titleInput = wrapper.find('input[maxlength="256"]');
    await titleInput.setValue("New issue title");
    const desc = wrapper.find("textarea");
    await desc.setValue("Issue body");

    const assignee = wrapper.findAll(".choices label").find((l) => l.text().includes("alice"));
    await assignee!.find("input[type='checkbox']").setValue(true);
    const label = wrapper.findAll(".choices label").find((l) => l.text().includes("bug"));
    await label!.find("input[type='checkbox']").setValue(true);
    await wrapper.find("select").setValue("1");

    await wrapper.find("form").trigger("submit.prevent");
    const emitted = wrapper.emitted("createIssue");
    expect(emitted).toHaveLength(1);
    expect(emitted![0]![0]).toEqual({
      title: "New issue title",
      description: "Issue body",
      labels: ["bug"],
      assignees: ["alice"],
      milestone: 1,
    });
  });

  it("handles pull-request create flow, comparison, and submit payload", async () => {
    vi.useFakeTimers();
    const compareBranches = vi.fn(async (_base: string, _head: string) => ({ ahead: 2, behind: 1 }));
    const wrapper = mountPanel({
      mode: "pull-request-create",
      remoteBranches: [
        { name: "origin/main", is_head: false, is_remote: true, upstream: null, ahead: 0, behind: 0 },
        { name: "origin/feature", is_head: false, is_remote: true, upstream: null, ahead: 0, behind: 0 },
      ],
      remoteName: "origin",
      currentBranch: "feature",
      currentUpstream: "origin/feature",
      branchCatalog: { names: ["main", "feature"], defaultBranch: "main" },
      compareBranches,
      workflowDraft: { source: "feature", target: "main", description: "Draft body" },
      createOptions: { labels: [], milestones: [], assignees: [], reviewers: [{ login: "reviewer1" }] },
    });

    await flushPromises();
    expect(wrapper.text()).toContain("New pull request");
    const suggestedTitle = wrapper.get("input[maxlength='256']").element as HTMLInputElement;
    expect(suggestedTitle.value).toBe("Merge feature into main");

    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    expect(compareBranches).toHaveBeenCalled();
    expect(wrapper.text()).toContain("2 ahead");
    expect(wrapper.text()).toContain("1 behind");

    // edit title manually to exercise titleEdited path
    const titleInput = wrapper.find("input[maxlength='256']");
    await titleInput.setValue("My custom PR");
    const reviewer = wrapper.findAll(".choices label").find((l) => l.text().includes("reviewer1"));
    await reviewer!.find("input[type='checkbox']").setValue(true);

    await wrapper.find("form").trigger("submit.prevent");
    const emitted = wrapper.emitted("createPullRequest");
    expect(emitted).toHaveLength(1);
    expect(emitted![0]![0]).toMatchObject({
      title: "My custom PR",
      description: "Draft body",
      sourceBranch: "feature",
      targetBranch: "main",
      reviewers: ["reviewer1"],
    });
  });

  it("shows comparison unavailable and blocks submit when no commits ahead", async () => {
    vi.useFakeTimers();
    const compareBranches = vi.fn(async () => ({ ahead: 0, behind: 0 }));
    const wrapper = mountPanel({
      mode: "pull-request-create",
      branchCatalog: { names: ["main", "feature"], defaultBranch: "main" },
      compareBranches,
      workflowDraft: { source: "feature", target: "main" },
      createOptions: { labels: [], milestones: [], assignees: [], reviewers: [] },
    });

    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    expect(wrapper.text()).toContain("no commits ahead");

    const submit = wrapper.find("button.primary[type='submit']");
    expect((submit.element as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows error when comparison throws", async () => {
    vi.useFakeTimers();
    const compareBranches = vi.fn(async () => {
      throw new Error("boom");
    });
    const wrapper = mountPanel({
      mode: "pull-request-create",
      branchCatalog: { names: ["main", "feature"], defaultBranch: "main" },
      compareBranches,
      workflowDraft: { source: "feature", target: "main" },
      createOptions: { labels: [], milestones: [], assignees: [], reviewers: [] },
    });

    await vi.advanceTimersByTimeAsync(300);
    await flushPromises();
    expect(wrapper.text()).toContain("GitHub comparison unavailable");
  });
});
