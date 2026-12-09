import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import HandoffReview from "@/features/repository/workflow/HandoffReview.vue";
import TransferOperationScene from "@/features/repository/TransferOperationScene.vue";
import type { Handoff, WorkflowComparison } from "@/features/repository/workflow/branchWorkflow";

enableAutoUnmount(afterEach);

function handoff(overrides: Partial<Handoff> = {}): Handoff {
  return {
    source: "feature/login",
    target: "main",
    published: true,
    remote: "origin",
    targetFetched: true,
    sourceSync: "in-sync",
    checkpoint: null,
    ...overrides,
  };
}

function comparison(overrides: Partial<WorkflowComparison> = {}): WorkflowComparison {
  return { target: "main", ahead: 2, behind: 0, conflicts: false, ...overrides };
}

function mountReview(h: Partial<Handoff> = {}, c: Partial<WorkflowComparison> = {}, props: Record<string, unknown> = {}) {
  return mount(HandoffReview, {
    props: {
      handoff: handoff(h),
      comparison: comparison(c),
      supportsPullRequest: true,
      canFetch: true,
      busy: false,
      ...props,
    },
  });
}

describe("HandoffReview", () => {
  it("shows the ready state and route for a reviewed handoff", () => {
    const wrapper = mountReview();
    expect(wrapper.text()).toContain("Ready for pull request review");
    expect(wrapper.text()).toContain("origin/main");
    expect(wrapper.text()).toContain("2 ahead");
    expect(wrapper.find(".ready-icon").exists()).toBe(true);
  });

  it("uses the provider wording when pull requests are unsupported", () => {
    const wrapper = mountReview({}, {}, { supportsPullRequest: false });
    expect(wrapper.text()).toContain("Open the pull request with your remote provider.");
    expect(wrapper.find("footer .primary").attributes("disabled")).toBeDefined();
  });

  it("explains empty, conflicted and unreachable states", async () => {
    const empty = mountReview({}, { ahead: 0 });
    expect(empty.text()).toContain("No commits to hand off");
    empty.unmount();

    const conflicted = mountReview({}, { conflicts: true, conflictPaths: ["src/a.ts", "src/b.ts"] });
    expect(conflicted.text()).toContain("Resolve merge conflicts first");
    expect(conflicted.text()).toContain("src/a.ts");
    conflicted.unmount();

    const noRemote = mountReview({ sourceSync: "no-remote", remote: null, published: false });
    expect(noRemote.text()).toContain("Local preview only");
  });

  it("describes target and source sync states", async () => {
    const cases: Array<[Partial<Handoff>, string]> = [
      [{ targetFetched: false }, "Fetch the target branch"],
      [{ sourceSync: "not-published", published: false }, "Publish the source branch"],
      [{ sourceSync: "local-ahead" }, "Push the reviewed commits"],
      [{ sourceSync: "remote-ahead" }, "Update the local source"],
      [{ sourceSync: "different" }, "Compare the source tips"],
    ];
    for (const [overrides, expected] of cases) {
      const wrapper = mountReview(overrides);
      expect(wrapper.text()).toContain(expected);
      wrapper.unmount();
    }
  });

  it("reports an unavailable merge preview", () => {
    const wrapper = mountReview({}, { conflicts: null });
    expect(wrapper.text()).toContain("Merge preview unavailable");
  });

  it("renders checkpoint details and commits", () => {
    const wrapper = mountReview({
      checkpoint: {
        changedPaths: 4,
        testPaths: 2,
        reviewAreas: ["auth", "api"],
        commits: [{ sha: "abcdef123456", subject: "Add login" }],
      },
    });
    expect(wrapper.text()).toContain("4 changed paths");
    expect(wrapper.text()).toContain("2 test paths touched");
    expect(wrapper.text()).toContain("auth");
    expect(wrapper.text()).toContain("Add login");
  });

  it("emits refresh, fetch and back actions", async () => {
    const wrapper = mountReview();
    const buttons = wrapper.findAll("button");
    await buttons.find(button => button.text().includes("Recheck"))!.trigger("click");
    await buttons.find(button => button.text().includes("Fetch"))!.trigger("click");
    await buttons.find(button => button.text().includes("Change source"))!.trigger("click");
    expect(wrapper.emitted("refresh")).toHaveLength(1);
    expect(wrapper.emitted("fetch")).toHaveLength(1);
    expect(wrapper.emitted("back")).toHaveLength(1);
  });

  it("copies handoff notes and reports clipboard failures", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const wrapper = mountReview();
    await wrapper.findAll("button").find(button => button.text().includes("Copy notes"))!.trigger("click");
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("## Integration handoff"));
    expect(wrapper.text()).toContain("Handoff notes copied.");

    writeText.mockRejectedValue(new Error("nope"));
    await wrapper.findAll("button").find(button => button.text().includes("Copy notes"))!.trigger("click");
    await Promise.resolve();
    expect(wrapper.text()).toContain("Clipboard is unavailable.");
  });

  it("includes notes in the pull request when opted in", async () => {
    const wrapper = mountReview();
    await wrapper.find('input[type="checkbox"]').setValue(true);
    await wrapper.find("footer .primary").trigger("click");
    const event = wrapper.emitted("open")![0] as [string | undefined];
    expect(event[0]).toContain("## Integration handoff");
  });

  it("disables tools while busy", async () => {
    const wrapper = mountReview({}, {}, { busy: true });
    for (const button of wrapper.findAll("button")) {
      expect(button.attributes("disabled")).toBeDefined();
    }
  });
});

function transfer(kind: "push" | "pull" | "fetch" | "stash-save" | "stash-restore", provider?: "github" | "gitlab" | "bitbucket" | "azure") {
  return {
    kind,
    repoPath: "/repo",
    target: "main",
    endpoint: { label: "origin/main", provider },
    sha: kind === "push" || kind === "pull" ? "abcdef1234567890" : undefined,
  };
}

describe("TransferOperationScene", () => {
  it.each(["push", "pull", "fetch", "stash-save", "stash-restore"] as const)(
    "renders the %s transfer",
    (kind) => {
      const wrapper = mount(TransferOperationScene, { props: { preview: transfer(kind, "github") } });
      expect(wrapper.find(".transfer-scene").exists()).toBe(true);
      expect(wrapper.text()).toContain("Local");
      expect(wrapper.text()).toContain("main");
      if (kind === "push" || kind === "pull") {
        expect(wrapper.text()).toContain("abcdef1");
      }
      wrapper.unmount();
    },
  );

  it("marks incoming transfers and stash kinds", () => {
    const pull = mount(TransferOperationScene, { props: { preview: transfer("pull", "gitlab") } });
    expect(pull.find(".transfer-scene").classes()).toContain("incoming");
    expect(pull.find(".transfer-scene").attributes("data-provider")).toBe("gitlab");
    expect(pull.text()).toContain("GitLab");

    const stash = mount(TransferOperationScene, { props: { preview: transfer("stash-save") } });
    expect(stash.find(".transfer-scene").attributes("data-stash")).toBe("true");
    expect(stash.text()).toContain("Local archive");
  });

  it("falls back to the remote label without a provider", () => {
    const wrapper = mount(TransferOperationScene, { props: { preview: transfer("fetch") } });
    expect(wrapper.find(".transfer-scene").attributes("data-provider")).toBe("unknown");
    expect(wrapper.text()).toContain("Remote");
  });
});
