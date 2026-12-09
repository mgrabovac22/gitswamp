import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { CONFLICT_PREVIEW_MS, useConflictVisualisation } from "@/features/repository/useConflictVisualisation";
import { useOperationVisualisation } from "@/features/repository/useOperationVisualisation";
import { storeVisualiseOperations } from "@/shared/config/visualiseOperationsPreferences";
import {
  GIT_OPERATION_PREVIEW_EVENT,
  GIT_PENDING_PREVIEW_SETTLED_EVENT,
  type OperationPreviewRequest,
} from "@/shared/notifications/gitOperationPreview";
import { DESTRUCTIVE_ACTION_UNDONE_EVENT } from "@/shared/notifications/destructiveScheduler";
import type { FileStatusInfo } from "@/types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const ipc = vi.mocked(invoke);

function files(...paths: string[]): FileStatusInfo[] {
  return paths.map(path => ({ path })) as unknown as FileStatusInfo[];
}

function scopeRun<T>(setup: () => T) {
  const scope = effectScope();
  const value = scope.run(setup)!;
  return { scope, value };
}

function dispatch(type: string, detail?: unknown) {
  globalThis.dispatchEvent(new CustomEvent(type, { detail }));
}

beforeEach(() => {
  localStorage.clear();
  ipc.mockReset();
  ipc.mockImplementation(async () => null);
});

afterEach(() => {
  localStorage.clear();
});

describe("useConflictVisualisation", () => {
  it("exposes the preview duration constant", () => {
    expect(CONFLICT_PREVIEW_MS).toBe(3000);
  });

  it("does nothing while disabled", async () => {
    const repo = ref("/repo");
    const ready = ref(true);
    const conflicts = ref(files("a.ts"));
    const { value } = scopeRun(() => useConflictVisualisation(() => repo.value, () => ready.value, () => conflicts.value));
    await Promise.resolve();
    conflicts.value = files("a.ts", "b.ts");
    await Promise.resolve();
    expect(value.preview.value).toBeNull();
  });

  it("previews newly added conflict files", async () => {
    storeVisualiseOperations(true);
    const repo = ref("/repo");
    const ready = ref(true);
    const conflicts = ref(files());
    const { value } = scopeRun(() => useConflictVisualisation(() => repo.value, () => ready.value, () => conflicts.value));

    conflicts.value = files("a.ts");
    await Promise.resolve();
    expect(value.preview.value).toEqual({ repoPath: "/repo", paths: ["a.ts"] });

    value.close();
    expect(value.preview.value).toBeNull();

    conflicts.value = files("a.ts", "b.ts");
    await Promise.resolve();
    expect(value.preview.value).toEqual({ repoPath: "/repo", paths: ["b.ts"] });
  });

  it("does not replace an open preview with a new one", async () => {
    storeVisualiseOperations(true);
    const conflicts = ref(files());
    const { value } = scopeRun(() => useConflictVisualisation(() => "/repo", () => true, () => conflicts.value));
    conflicts.value = files("a.ts");
    await Promise.resolve();
    conflicts.value = files("a.ts", "b.ts");
    await Promise.resolve();
    expect(value.preview.value).toEqual({ repoPath: "/repo", paths: ["a.ts"] });
  });

  it("resets the baseline when the repository changes or conflicts clear", async () => {
    storeVisualiseOperations(true);
    const repo = ref("/repo");
    const conflicts = ref(files());
    const { value } = scopeRun(() => useConflictVisualisation(() => repo.value, () => true, () => conflicts.value));
    conflicts.value = files("a.ts");
    await Promise.resolve();
    expect(value.preview.value).not.toBeNull();

    repo.value = "/other";
    await Promise.resolve();
    expect(value.preview.value).toBeNull();

    conflicts.value = files();
    await Promise.resolve();
    conflicts.value = files("b.ts");
    await Promise.resolve();
    expect(value.preview.value).toEqual({ repoPath: "/other", paths: ["b.ts"] });
  });

  it("closes on undo events and when disabled at runtime", async () => {
    storeVisualiseOperations(true);
    const conflicts = ref(files());
    const { value } = scopeRun(() => useConflictVisualisation(() => "/repo", () => true, () => conflicts.value));
    conflicts.value = files("a.ts");
    await Promise.resolve();
    expect(value.preview.value).not.toBeNull();

    dispatch(DESTRUCTIVE_ACTION_UNDONE_EVENT);
    expect(value.preview.value).toBeNull();

    conflicts.value = files("a.ts", "b.ts");
    await Promise.resolve();
    expect(value.preview.value).not.toBeNull();

    storeVisualiseOperations(false);
    await Promise.resolve();
    expect(value.preview.value).toBeNull();
  });

  it("stops listening after scope disposal", async () => {
    storeVisualiseOperations(true);
    const conflicts = ref(files());
    const { value, scope } = scopeRun(() => useConflictVisualisation(() => "/repo", () => true, () => conflicts.value));
    conflicts.value = files("a.ts");
    await Promise.resolve();
    scope.stop();
    expect(value.preview.value).toBeNull();
    conflicts.value = files("a.ts", "b.ts");
    await Promise.resolve();
    expect(value.preview.value).toBeNull();
  });
});

describe("useOperationVisualisation", () => {
  const refPreview: OperationPreviewRequest = {
    kind: "branch-created",
    repoPath: "/repo",
    target: "main",
    sourceSha: "abc",
  };

  const commitPreview: OperationPreviewRequest = {
    kind: "merge",
    repoPath: "/repo",
    source: "feature",
    target: "main",
    resultSha: "result",
    beforeSha: "before",
    sourceSha: "source",
  };

  it("ignores events while disabled", async () => {
    const { value } = scopeRun(() => useOperationVisualisation(() => "/repo", () => false));
    dispatch(GIT_OPERATION_PREVIEW_EVENT, refPreview);
    await Promise.resolve();
    expect(value.preview.value).toBeNull();
  });

  it("shows non-source previews directly", async () => {
    localStorage.setItem("gitswamp-visualise-operations", "true");
    const { value } = scopeRun(() => useOperationVisualisation(() => "/repo", () => false));
    dispatch(GIT_OPERATION_PREVIEW_EVENT, refPreview);
    await Promise.resolve();
    expect(value.preview.value).toEqual(refPreview);
  });

  it("ignores previews for other repositories or while blocked", async () => {
    localStorage.setItem("gitswamp-visualise-operations", "true");
    const repo = ref("/repo");
    const blocked = ref(false);
    const { value } = scopeRun(() => useOperationVisualisation(() => repo.value, () => blocked.value));

    dispatch(GIT_OPERATION_PREVIEW_EVENT, { ...refPreview, repoPath: "/other" });
    await Promise.resolve();
    expect(value.preview.value).toBeNull();

    blocked.value = true;
    dispatch(GIT_OPERATION_PREVIEW_EVENT, refPreview);
    await Promise.resolve();
    expect(value.preview.value).toBeNull();
  });

  it("loads and merges operation summaries", async () => {
    localStorage.setItem("gitswamp-visualise-operations", "true");
    ipc.mockResolvedValue({
      before: { sha: "before", subject: "Before" },
      result: { sha: "result", subject: "Result" },
      incoming: [],
      hasMore: false,
    } as never);
    const { value } = scopeRun(() => useOperationVisualisation(() => "/repo", () => false));

    dispatch(GIT_OPERATION_PREVIEW_EVENT, commitPreview);
    await Promise.resolve();
    await Promise.resolve();

    expect(ipc).toHaveBeenCalledWith("get_operation_preview", {
      path: "/repo",
      kind: "merge",
      resultSha: "result",
      beforeSha: "before",
      sourceSha: "source",
    });
    expect(value.preview.value).toMatchObject({
      kind: "merge",
      source: "feature",
      result: { sha: "result", subject: "Result" },
    });
  });

  it("ignores missing summaries and failed loads", async () => {
    localStorage.setItem("gitswamp-visualise-operations", "true");
    const { value } = scopeRun(() => useOperationVisualisation(() => "/repo", () => false));
    dispatch(GIT_OPERATION_PREVIEW_EVENT, commitPreview);
    await Promise.resolve();
    await Promise.resolve();
    expect(value.preview.value).toBeNull();

    ipc.mockRejectedValue(new Error("boom"));
    dispatch(GIT_OPERATION_PREVIEW_EVENT, commitPreview);
    await Promise.resolve();
    await Promise.resolve();
    expect(value.preview.value).toBeNull();
  });

  it("closes pending previews when they settle or are undone", async () => {
    localStorage.setItem("gitswamp-visualise-operations", "true");
    const undo = vi.fn();
    const pending: OperationPreviewRequest = {
      kind: "branch-deleted",
      repoPath: "/repo",
      target: "old",
      pendingUndo: undo,
    };
    const { value } = scopeRun(() => useOperationVisualisation(() => "/repo", () => false));
    dispatch(GIT_OPERATION_PREVIEW_EVENT, pending);
    await Promise.resolve();
    expect(value.preview.value).toEqual(pending);

    dispatch(GIT_PENDING_PREVIEW_SETTLED_EVENT, undo);
    expect(value.preview.value).toBeNull();

    dispatch(GIT_OPERATION_PREVIEW_EVENT, pending);
    await Promise.resolve();
    dispatch(DESTRUCTIVE_ACTION_UNDONE_EVENT);
    expect(value.preview.value).toBeNull();
  });

  it("closes when the repository changes and after disposal", async () => {
    localStorage.setItem("gitswamp-visualise-operations", "true");
    const repo = ref("/repo");
    const { value, scope } = scopeRun(() => useOperationVisualisation(() => repo.value, () => false));
    dispatch(GIT_OPERATION_PREVIEW_EVENT, refPreview);
    await Promise.resolve();
    expect(value.preview.value).not.toBeNull();

    repo.value = "/other";
    expect(value.preview.value).toBeNull();

    dispatch(GIT_OPERATION_PREVIEW_EVENT, refPreview);
    await Promise.resolve();
    scope.stop();
    expect(value.preview.value).toBeNull();
  });
});
