import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  safeGet: vi.fn(() => null as string | null),
  safeSet: vi.fn(),
  saveDialog: vi.fn(),
  openDialog: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock("@/app/storage/safeStorage", () => ({
  safeStorageGet: mocks.safeGet,
  safeStorageSet: mocks.safeSet,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  save: mocks.saveDialog,
  open: mocks.openDialog,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
}));

import {
  DESTRUCTIVE_UNDO_EVENT,
  DESTRUCTIVE_UNDO_STORAGE_KEY,
  getStoredDestructiveUndoEnabled,
  storeDestructiveUndoEnabled,
} from "@/shared/config/undoPreferences";
import {
  storeVisualiseOperations,
  VISUALISE_OPERATIONS_EVENT,
  visualiseOperationsEnabled,
} from "@/shared/config/visualiseOperationsPreferences";
import {
  GIT_OPERATION_PREVIEW_EVENT,
  GIT_PENDING_PREVIEW_SETTLED_EVENT,
  publishOperationPreview,
  publishPendingOperationPreview,
} from "@/shared/notifications/gitOperationPreview";
import {
  consumePendingHttpClientCommand,
  dispatchHttpClientCommand,
  HTTP_CLIENT_COMMAND_EVENT,
} from "@/features/repository/http-client/httpClientCommands";
import {
  openJsonFile,
  saveJsonFile,
  saveTextFile,
} from "@/features/repository/http-client/httpClientFiles";

beforeEach(() => {
  localStorage.clear();
  mocks.safeGet.mockReset();
  mocks.safeGet.mockReturnValue(null);
  mocks.safeSet.mockReset();
  mocks.saveDialog.mockReset();
  mocks.openDialog.mockReset();
  mocks.invoke.mockReset();
});

describe("undoPreferences", () => {
  it("defaults to enabled when nothing is stored", () => {
    expect(getStoredDestructiveUndoEnabled()).toBe(true);
  });

  it("reads stored values", () => {
    localStorage.setItem(DESTRUCTIVE_UNDO_STORAGE_KEY, "false");
    expect(getStoredDestructiveUndoEnabled()).toBe(false);
    localStorage.setItem(DESTRUCTIVE_UNDO_STORAGE_KEY, "true");
    expect(getStoredDestructiveUndoEnabled()).toBe(true);
    localStorage.setItem(DESTRUCTIVE_UNDO_STORAGE_KEY, "something");
    expect(getStoredDestructiveUndoEnabled()).toBe(true);
  });

  it("defaults to enabled when storage throws", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(getStoredDestructiveUndoEnabled()).toBe(true);
    spy.mockRestore();
  });

  it("stores the setting and dispatches an event", () => {
    const listener = vi.fn();
    globalThis.addEventListener(DESTRUCTIVE_UNDO_EVENT, listener);
    storeDestructiveUndoEnabled(false);
    expect(localStorage.getItem(DESTRUCTIVE_UNDO_STORAGE_KEY)).toBe("false");
    expect(listener).toHaveBeenCalledOnce();
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toBe(false);
    globalThis.removeEventListener(DESTRUCTIVE_UNDO_EVENT, listener);
  });

  it("still dispatches when storage is unavailable", () => {
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const listener = vi.fn();
    globalThis.addEventListener(DESTRUCTIVE_UNDO_EVENT, listener);
    expect(() => storeDestructiveUndoEnabled(true)).not.toThrow();
    expect(listener).toHaveBeenCalledOnce();
    globalThis.removeEventListener(DESTRUCTIVE_UNDO_EVENT, listener);
    spy.mockRestore();
  });
});

describe("visualiseOperationsPreferences", () => {
  it("is disabled unless the stored value is exactly true", () => {
    mocks.safeGet.mockReturnValueOnce("false");
    expect(visualiseOperationsEnabled()).toBe(false);
    mocks.safeGet.mockReturnValueOnce("true");
    expect(visualiseOperationsEnabled()).toBe(true);
    mocks.safeGet.mockReturnValueOnce(null);
    expect(visualiseOperationsEnabled()).toBe(false);
  });

  it("stores the flag and dispatches an event", () => {
    const listener = vi.fn();
    globalThis.addEventListener(VISUALISE_OPERATIONS_EVENT, listener);
    storeVisualiseOperations(true);
    expect(mocks.safeSet).toHaveBeenCalledWith("gitswamp-visualise-operations", "true");
    expect(listener).toHaveBeenCalledOnce();
    globalThis.removeEventListener(VISUALISE_OPERATIONS_EVENT, listener);
  });
});

describe("gitOperationPreview", () => {
  it("does nothing when visualisation is disabled", () => {
    mocks.safeGet.mockReturnValue(null);
    const listener = vi.fn();
    globalThis.addEventListener(GIT_OPERATION_PREVIEW_EVENT, listener);
    publishOperationPreview({ kind: "push", repoPath: "/r", target: "main", endpoint: { label: "origin" } });
    expect(listener).not.toHaveBeenCalled();
    globalThis.removeEventListener(GIT_OPERATION_PREVIEW_EVENT, listener);
  });

  it("publishes the request when enabled", () => {
    mocks.safeGet.mockReturnValue("true");
    const listener = vi.fn();
    globalThis.addEventListener(GIT_OPERATION_PREVIEW_EVENT, listener);
    const request = { kind: "merge" as const, repoPath: "/r", source: "a", target: "b", resultSha: "sha" };
    publishOperationPreview(request);
    expect(listener).toHaveBeenCalledOnce();
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual(request);
    globalThis.removeEventListener(GIT_OPERATION_PREVIEW_EVENT, listener);
  });

  it("publishes pending previews and returns a settle callback", () => {
    mocks.safeGet.mockReturnValue("true");
    const previewListener = vi.fn();
    const settledListener = vi.fn();
    globalThis.addEventListener(GIT_OPERATION_PREVIEW_EVENT, previewListener);
    globalThis.addEventListener(GIT_PENDING_PREVIEW_SETTLED_EVENT, settledListener);
    const undo = vi.fn();
    const settle = publishPendingOperationPreview({ kind: "branch-deleted", repoPath: "/r", target: "main" }, undo);
    expect(previewListener).toHaveBeenCalledOnce();
    expect((previewListener.mock.calls[0][0] as CustomEvent).detail.pendingUndo).toBe(undo);
    settle!();
    expect(settledListener).toHaveBeenCalledOnce();
    globalThis.removeEventListener(GIT_OPERATION_PREVIEW_EVENT, previewListener);
    globalThis.removeEventListener(GIT_PENDING_PREVIEW_SETTLED_EVENT, settledListener);
  });

  it("skips pending previews when visualisation is disabled", () => {
    mocks.safeGet.mockReturnValue("false");
    expect(publishPendingOperationPreview({ kind: "reset", repoPath: "/r", target: "main", previousSha: "a", resultSha: "b", mode: "hard" }, vi.fn())).toBeUndefined();
  });
});

describe("httpClientCommands", () => {
  it("dispatches commands and consumes matching ones", () => {
    const listener = vi.fn();
    globalThis.addEventListener(HTTP_CLIENT_COMMAND_EVENT, listener);
    dispatchHttpClientCommand("run-all", "/repo");
    expect(listener).toHaveBeenCalledOnce();
    expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ command: "run-all", repoPath: "/repo" });
    expect(consumePendingHttpClientCommand("/other")).toBeNull();
    expect(consumePendingHttpClientCommand("/repo")).toBe("run-all");
    expect(consumePendingHttpClientCommand("/repo")).toBeNull();
    globalThis.removeEventListener(HTTP_CLIENT_COMMAND_EVENT, listener);
  });

  it("treats an empty target repository as global", () => {
    dispatchHttpClientCommand("add-header");
    expect(consumePendingHttpClientCommand("/any")).toBe("add-header");
  });

  it("returns null when nothing is pending", () => {
    expect(consumePendingHttpClientCommand("/repo")).toBeNull();
  });
});

describe("httpClientFiles", () => {
  it("saves JSON with the json suffix", async () => {
    mocks.saveDialog.mockResolvedValue("C:/tmp/file.json");
    await expect(saveJsonFile("workspace", "{}")).resolves.toBe(true);
    expect(mocks.saveDialog).toHaveBeenCalledWith({
      defaultPath: "workspace.json",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    expect(mocks.invoke).toHaveBeenCalledWith("write_text_file", { path: "C:/tmp/file.json", content: "{}" });
  });

  it("keeps an existing json suffix and reports cancelation", async () => {
    mocks.saveDialog.mockResolvedValueOnce("C:/tmp/file.json");
    await saveJsonFile("file.json", "{}");
    expect(mocks.saveDialog).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: "file.json" }));
    mocks.saveDialog.mockResolvedValueOnce(null);
    await expect(saveJsonFile("other", "{}")).resolves.toBe(false);
  });

  it("opens JSON files", async () => {
    mocks.openDialog.mockResolvedValueOnce("C:/tmp/input.json");
    mocks.invoke.mockResolvedValueOnce("{\"a\":1}");
    await expect(openJsonFile()).resolves.toBe("{\"a\":1}");
    expect(mocks.invoke).toHaveBeenCalledWith("read_text_file", { path: "C:/tmp/input.json" });
  });

  it("returns null when the open dialog is cancelled or returns a non-string", async () => {
    mocks.openDialog.mockResolvedValueOnce(null);
    await expect(openJsonFile()).resolves.toBeNull();
    mocks.openDialog.mockResolvedValueOnce(["C:/tmp/a.json"]);
    await expect(openJsonFile()).resolves.toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("saves text files with filters and normalises the extension", async () => {
    mocks.saveDialog.mockResolvedValue("C:/tmp/out.cmd");
    const filters = [{ name: "Batch", extensions: ["cmd"] }];
    await expect(saveTextFile("run", "echo", filters, ".cmd")).resolves.toBe(true);
    expect(mocks.saveDialog).toHaveBeenCalledWith({ defaultPath: "run.cmd", filters });
    expect(mocks.invoke).toHaveBeenCalledWith("write_text_file", { path: "C:/tmp/out.cmd", content: "echo" });

    mocks.saveDialog.mockResolvedValueOnce("C:/tmp/run.sh");
    await saveTextFile("run.sh", "echo", filters, "sh");
    expect(mocks.saveDialog).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPath: "run.sh" }));
  });

  it("reports cancelation for text files", async () => {
    mocks.saveDialog.mockResolvedValue(null);
    await expect(saveTextFile("run", "", [], "sh")).resolves.toBe(false);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
