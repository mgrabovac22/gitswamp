import { computed, ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useManualBisect } from "@/features/repository/manual-bisect/useManualBisect";
import type { CommitInfo } from "@/types";

const toast = vi.hoisted(() => ({
  info: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn(),
  action: vi.fn(), loading: vi.fn(), remove: vi.fn(),
}));

vi.mock("@/shared/notifications/useToast", () => ({ useToast: () => toast }));

function commit(index: number): CommitInfo {
  return {
    sha: `sha-${index}`,
    short_sha: `s${index}`,
    message: `Subject ${index}\n\nBody`,
    author_name: "Jane",
    author_email: "jane@example.invalid",
    timestamp: index,
    time_ago: `${index} days ago`,
    parent_shas: [],
    refs: [],
  };
}

function fixture(commits = Array.from({ length: 7 }, (_, index) => commit(index))) {
  const hasWorkingChanges = ref(false);
  const hasConflicts = ref(false);
  const gitError = ref<string | null>(null);
  const currentBranch = ref("main");
  const checkoutCommit = vi.fn(async () => {});
  const checkoutBranch = vi.fn(async () => {});
  const ensureCommitLoaded = vi.fn(async () => true);
  const selectCommit = vi.fn();
  const bisect = useManualBisect({
    commits: ref(commits),
    displayedCommits: ref(commits),
    currentBranch,
    hasWorkingChanges: computed(() => hasWorkingChanges.value),
    hasConflicts: computed(() => hasConflicts.value),
    gitError,
    checkoutCommit,
    checkoutBranch,
    ensureCommitLoaded,
    selectCommit,
  });
  return {
    bisect, commits, hasWorkingChanges, hasConflicts, gitError, currentBranch,
    checkoutCommit, checkoutBranch, ensureCommitLoaded, selectCommit,
  };
}

beforeEach(() => {
  Object.values(toast).forEach(fn => fn.mockReset());
});

describe("starting a Bug Autopsy session", () => {
  it("rejects conflicts and working changes", () => {
    const f = fixture();
    f.hasConflicts.value = true;
    f.bisect.start("sha-2");
    expect(toast.error).toHaveBeenCalledWith("Resolve conflicts before starting Bug Autopsy.");

    f.hasConflicts.value = false;
    f.hasWorkingChanges.value = true;
    f.bisect.start("sha-2");
    expect(toast.error).toHaveBeenCalledWith("Commit, stash, or discard working changes before Bug Autopsy checkout steps.");
    expect(f.bisect.session.value).toBeNull();
  });

  it("rejects commits that are not loaded", () => {
    const f = fixture();
    f.bisect.start("missing");
    expect(toast.error).toHaveBeenCalledWith("Selected commit is not loaded in the current graph.");
    expect(f.bisect.session.value).toBeNull();
  });

  it("creates a select-good session with computed details", () => {
    const f = fixture();
    f.bisect.start("sha-2");
    const session = f.bisect.session.value!;
    expect(session).toMatchObject({
      phase: "select-good",
      badSha: "sha-2",
      originalBranch: "main",
      lowIndex: 0,
      highIndex: 0,
      currentIndex: null,
      currentSha: null,
      culpritSha: null,
      step: 0,
      tested: [],
    });
    expect(session.range).toEqual([{ sha: "sha-2", shortSha: "s2", message: "Subject 2", timeAgo: "2 days ago" }]);
    expect(f.bisect.detailsState.value).toEqual({
      phase: "select-good",
      badSha: "sha-2",
      goodSha: "sha-2",
      currentSha: null,
      culpritSha: null,
    });
    expect(f.bisect.remaining.value).toBe(0);
    expect(f.bisect.currentCommit.value).toBeNull();
    expect(f.bisect.badBound.value?.shortSha).toBe("s2");
    expect(f.bisect.goodBound.value).toBeNull();
    expect(f.bisect.culprit.value).toBeNull();
    expect(toast.info).toHaveBeenCalledWith(expect.stringContaining("Bug Autopsy started"));
  });

  it("has null details before a session starts", () => {
    const f = fixture();
    expect(f.bisect.detailsState.value).toBeNull();
    expect(f.bisect.remaining.value).toBe(0);
    expect(f.bisect.badBound.value).toBeNull();
  });

  it("uses fallback text when a commit message is empty", () => {
    const commits = [{ ...commit(0), message: "   \n\n" } as CommitInfo];
    const f = fixture(commits);
    f.bisect.start("sha-0");
    expect(f.bisect.session.value?.range[0].message).toBe("No commit message");
  });
});

describe("selecting a good commit", () => {
  it("requires both commits to be loaded", () => {
    const f = fixture();
    f.bisect.start("sha-2");
    f.bisect.selectGood("missing");
    expect(toast.error).toHaveBeenCalledWith("Both commits must be loaded in the current graph.");
  });

  it("requires the good commit to be older than the broken one", () => {
    const f = fixture();
    f.bisect.start("sha-2");
    f.bisect.selectGood("sha-0");
    expect(toast.error).toHaveBeenCalledWith("Pick an older commit below the broken commit, one that still worked.");
    expect(f.bisect.session.value?.phase).toBe("select-good");
  });

  it("builds the range, advances to the midpoint and checks it out", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    await f.bisect.selectGood("sha-5");

    const session = f.bisect.session.value!;
    expect(session).toMatchObject({
      phase: "testing",
      lowIndex: 0,
      highIndex: 3,
      currentIndex: 1,
      currentSha: "sha-3",
      step: 1,
    });
    expect(session.range.map(entry => entry.sha)).toEqual(["sha-2", "sha-3", "sha-4", "sha-5"]);
    expect(f.checkoutCommit).toHaveBeenCalledWith("sha-3");
    expect(f.ensureCommitLoaded).toHaveBeenCalledWith("sha-3");
    expect(f.selectCommit).toHaveBeenCalledWith(f.commits[3]);
    expect(f.bisect.busy.value).toBe(false);
    expect(f.bisect.remaining.value).toBe(4);
    expect(f.bisect.currentCommit.value?.sha).toBe("sha-3");
    expect(f.bisect.goodBound.value?.sha).toBe("sha-5");
    expect(f.bisect.badBound.value?.sha).toBe("sha-2");
  });

  it("ignores selectGood outside the select-good phase", async () => {
    const f = fixture();
    await f.bisect.selectGood("sha-5");
    expect(f.bisect.session.value).toBeNull();
  });
});

describe("marking test results", () => {
  it("ignores marks without an active commit", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    await f.bisect.mark("good");
    expect(f.bisect.session.value?.tested).toEqual([]);
  });

  it("narrows the range on good results and completes at the bad bound", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    await f.bisect.selectGood("sha-6");
    await f.bisect.mark("good");

    let session = f.bisect.session.value!;
    expect(session.tested).toEqual([{ sha: "sha-4", result: "good" }]);
    expect(session).toMatchObject({ lowIndex: 0, highIndex: 2, currentIndex: 1, currentSha: "sha-3", step: 2 });
    expect(f.checkoutCommit).toHaveBeenLastCalledWith("sha-3");

    await f.bisect.mark("bad");
    session = f.bisect.session.value!;
    expect(session).toMatchObject({ phase: "complete", culpritSha: "sha-3", currentIndex: null, currentSha: null });
    expect(f.bisect.culprit.value?.sha).toBe("sha-3");
    expect(f.bisect.detailsState.value?.culpritSha).toBe("sha-3");
    expect(toast.success).toHaveBeenCalledWith("Bug Autopsy found sha-3 as the likely breaking commit.");
    expect(f.selectCommit).toHaveBeenCalledWith(f.commits[3]);

    await f.bisect.mark("good");
    expect(f.bisect.session.value?.tested).toHaveLength(2);
  });

  it("moves the low bound on bad results", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    await f.bisect.selectGood("sha-5");
    await f.bisect.mark("bad");
    expect(f.bisect.session.value).toMatchObject({ lowIndex: 1, highIndex: 3, currentIndex: 2, currentSha: "sha-4" });
    expect(f.bisect.session.value?.tested).toEqual([{ sha: "sha-3", result: "bad" }]);
  });

  it("completes immediately when the range has only two entries", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    await f.bisect.selectGood("sha-3");
    const session = f.bisect.session.value!;
    expect(session.phase).toBe("complete");
    expect(session.culpritSha).toBe("sha-2");
  });
});

describe("checkout failures and retries", () => {
  it("reports checkout failure and restores the previous step", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    f.checkoutCommit.mockImplementationOnce(async () => { f.gitError.value = "checkout failed"; });
    await f.bisect.selectGood("sha-5");

    expect(f.gitError.value).toBe("checkout failed");
    expect(f.bisect.session.value).toMatchObject({
      currentIndex: 1,
      currentSha: null,
      step: 0,
    });
    expect(toast.error).toHaveBeenCalledWith(
      "Bug Autopsy could not checkout the next commit. Clean the working tree, then try again.",
    );
    expect(f.bisect.busy.value).toBe(false);
  });

  it("retries a failed checkout when no current sha is set", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    f.checkoutCommit.mockImplementationOnce(async () => { f.gitError.value = "nope"; });
    await f.bisect.selectGood("sha-5");

    await f.bisect.retryCheckout();
    expect(f.checkoutCommit).toHaveBeenLastCalledWith("sha-3");
    expect(f.bisect.session.value?.currentSha).toBe("sha-3");
  });

  it("ignores retries outside a failed testing state", async () => {
    const f = fixture();
    await f.bisect.retryCheckout();
    expect(f.checkoutCommit).not.toHaveBeenCalled();

    f.bisect.start("sha-2");
    f.bisect.session.value!.currentIndex = 0;
    f.bisect.session.value!.currentSha = "sha-2";
    await f.bisect.retryCheckout();
    expect(f.checkoutCommit).not.toHaveBeenCalled();
  });

  it("still focuses the midpoint when ensureCommitLoaded reports false but the commit is loaded", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    f.ensureCommitLoaded.mockResolvedValueOnce(false);
    await f.bisect.selectGood("sha-5");
    expect(f.selectCommit).toHaveBeenCalledWith(f.commits[3]);
  });
});

describe("culprit checkout and return to branch", () => {
  it("checks out the culprit and selects it", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    await f.bisect.selectGood("sha-3");
    await f.bisect.checkoutCulprit();
    expect(f.checkoutCommit).toHaveBeenLastCalledWith("sha-2");
    expect(f.selectCommit).toHaveBeenCalledWith(f.commits[2]);
    expect(f.bisect.busy.value).toBe(false);
  });

  it("does nothing when there is no culprit", async () => {
    const f = fixture();
    await f.bisect.checkoutCulprit();
    expect(f.checkoutCommit).not.toHaveBeenCalled();
  });

  it("returns to the original branch", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    await f.bisect.returnToOriginalBranch();
    expect(f.checkoutBranch).toHaveBeenCalledWith("main");
    expect(f.bisect.busy.value).toBe(false);
  });

  it("reports a missing original branch and releases busy after failure", async () => {
    const missing = fixture();
    await missing.bisect.returnToOriginalBranch();
    expect(toast.info).toHaveBeenCalledWith("No original branch was recorded for this session.");

    const f = fixture();
    f.bisect.start("sha-2");
    f.checkoutBranch.mockRejectedValueOnce("branch failed");
    await expect(f.bisect.returnToOriginalBranch()).rejects.toBe("branch failed");
    expect(f.bisect.busy.value).toBe(false);
  });

  it("releases busy when culprit checkout fails", async () => {
    const f = fixture();
    f.bisect.start("sha-2");
    await f.bisect.selectGood("sha-3");
    f.checkoutCommit.mockRejectedValueOnce("culprit failed");
    await expect(f.bisect.checkoutCulprit()).rejects.toBe("culprit failed");
    expect(f.bisect.busy.value).toBe(false);
  });
});

describe("cancelling and closing", () => {
  it("cancels and resets busy", () => {
    const f = fixture();
    f.bisect.start("sha-2");
    f.bisect.busy.value = true;
    f.bisect.cancel();
    expect(f.bisect.session.value).toBeNull();
    expect(f.bisect.busy.value).toBe(false);
    expect(toast.info).toHaveBeenCalledWith("Bug Autopsy cancelled.");
  });

  it("closes the session silently", () => {
    const f = fixture();
    f.bisect.start("sha-2");
    f.bisect.close();
    expect(f.bisect.session.value).toBeNull();
    expect(toast.info).not.toHaveBeenCalledWith("Bug Autopsy cancelled.");
  });
});
