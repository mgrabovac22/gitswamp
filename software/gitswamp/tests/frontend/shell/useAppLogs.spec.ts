import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { useAppLogs } from "@/features/shell/useAppLogs";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

const ipc = vi.mocked(invoke);

beforeEach(() => {
  localStorage.clear();
  ipc.mockReset();
  ipc.mockImplementation(async () => undefined);
});

describe("useAppLogs", () => {
  it("reads the initial panel visibility from storage", () => {
    expect(useAppLogs().showLogsPanel.value).toBe(false);
    localStorage.setItem("gitswamp-show-logs-panel", "true");
    expect(useAppLogs().showLogsPanel.value).toBe(true);
  });

  it("appends normalized rows to each channel and forwards them to the backend", () => {
    const logs = useAppLogs();
    logs.appendLog("app", "  hello\n   world  ");
    logs.appendLog("user", "user message");
    logs.appendLog("error", "boom");

    expect(logs.appLogs.value).toHaveLength(1);
    expect(logs.appLogs.value[0]).toMatch(/^\[.+\] hello world$/);
    expect(logs.userLogs.value[0]).toMatch(/^\[.+\] user message$/);
    expect(logs.errorLogs.value[0]).toMatch(/^\[.+\] boom$/);

    expect(ipc).toHaveBeenNthCalledWith(1, "append_app_log", {
      channel: "app",
      message: logs.appLogs.value[0],
    });
    expect(ipc).toHaveBeenNthCalledWith(2, "append_app_log", {
      channel: "user",
      message: logs.userLogs.value[0],
    });
    expect(ipc).toHaveBeenNthCalledWith(3, "append_app_log", {
      channel: "error",
      message: logs.errorLogs.value[0],
    });
  });

  it("truncates very long messages to 240 characters", () => {
    const logs = useAppLogs();
    logs.appendLog("app", "x".repeat(500));
    const row = logs.appLogs.value[0]!;
    expect(row.endsWith(`${"x".repeat(240)}...`)).toBe(true);
  });

  it("caps each channel at 400 rows", () => {
    const logs = useAppLogs();
    for (let index = 0; index < 405; index += 1) {
      logs.appendLog("app", `row ${index}`);
    }
    expect(logs.appLogs.value).toHaveLength(400);
    expect(logs.appLogs.value[0]).toContain("row 5");
    expect(logs.appLogs.value.at(-1)).toContain("row 404");
  });

  it("opens the logs panel and records a user log", () => {
    const logs = useAppLogs();
    logs.openLogsPanel();
    expect(logs.showLogsPanel.value).toBe(true);
    expect(logs.userLogs.value.at(-1)).toContain("Opened logs panel.");
  });

  it("toggles the logs panel and persists the choice", async () => {
    const logs = useAppLogs();
    logs.toggleLogsPanel();
    expect(logs.showLogsPanel.value).toBe(true);
    expect(logs.userLogs.value.at(-1)).toContain("Opened logs panel.");
    await nextTick();
    expect(localStorage.getItem("gitswamp-show-logs-panel")).toBe("true");

    logs.toggleLogsPanel();
    expect(logs.showLogsPanel.value).toBe(false);
    expect(logs.userLogs.value.at(-1)).toContain("Closed logs panel.");
    await nextTick();
    expect(localStorage.getItem("gitswamp-show-logs-panel")).toBe("false");
  });

  it("keeps logging when the backend call fails", async () => {
    ipc.mockRejectedValue(new Error("offline"));
    const logs = useAppLogs();
    expect(() => logs.appendLog("error", "still recorded")).not.toThrow();
    expect(logs.errorLogs.value.at(-1)).toContain("still recorded");
    await Promise.resolve();
  });
});
