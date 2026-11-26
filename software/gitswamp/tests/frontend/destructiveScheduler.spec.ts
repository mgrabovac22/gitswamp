import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDestructiveScheduler, DESTRUCTIVE_ACTION_UNDONE_EVENT, UNDOABLE_DESTRUCTIVE_DELAY_MS, type DestructiveAction } from "@/shared/notifications/destructiveScheduler";
import { useToast } from "@/shared/notifications/useToast";

function fixture(undoEnabled = true) {
  const context = { repo: "repo-a", ready: true };
  let undo = () => {};
  const toast = {
    ...useToast(),
    action: vi.fn<ReturnType<typeof useToast>["action"]>((_type, _title, actions) => {
      const cancel = actions[0]?.onClick;
      if (cancel) undo = () => { void cancel(); };
      return 17;
    }),
    error: vi.fn(), info: vi.fn(), remove: vi.fn(),
  };
  const scheduler = createDestructiveScheduler(() => context.repo, toast, () => undoEnabled, () => context.ready);
  const run = vi.fn();
  const schedule = (options: Partial<DestructiveAction> = {}) => scheduler.scheduleDestructiveAction({ message: "Drop stash", run, ...options });
  return { scheduler, context, toast, run, schedule, undo: () => undo() };
}

describe("Destructive operation scheduling", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs exactly once after the countdown", async () => {
    const f = fixture();
    f.schedule();

    await vi.advanceTimersByTimeAsync(UNDOABLE_DESTRUCTIVE_DELAY_MS - 1);
    expect(f.run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    f.undo();
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(f.toast.remove).toHaveBeenCalledExactlyOnceWith(17);
  });

  it("undo cancels the timer and dismisses the preview exactly once", async () => {
    const f = fixture();
    const dismiss = vi.fn();
    const onUndo = vi.fn();
    globalThis.addEventListener(DESTRUCTIVE_ACTION_UNDONE_EVENT, onUndo);
    try {
      f.schedule({ undoMessage: "Kept the stash", onPending: () => dismiss });
      f.undo();
      f.undo();
      await vi.runAllTimersAsync();

      expect(f.run).not.toHaveBeenCalled();
      expect(dismiss).toHaveBeenCalledTimes(1);
      expect(onUndo).toHaveBeenCalledTimes(1);
      expect(f.toast.info).toHaveBeenCalledExactlyOnceWith("Kept the stash", 2500);
    } finally {
      globalThis.removeEventListener(DESTRUCTIVE_ACTION_UNDONE_EVENT, onUndo);
    }
  });

  it.each(["repository changed", "operation running"])("cancels when %s", async reason => {
    const f = fixture();
    f.schedule();
    if (reason === "repository changed") f.context.repo = "repo-b";
    else f.context.ready = false;
    await vi.runAllTimersAsync();

    expect(f.run).not.toHaveBeenCalled();
    expect(f.toast.info).toHaveBeenCalledWith(expect.stringContaining("Action cancelled"));
  });

  it("cancels every pending action when the view is disposed", async () => {
    const f = fixture();
    const dismiss = vi.fn();
    f.schedule({ onPending: () => dismiss });
    f.schedule({ onPending: () => dismiss });
    f.scheduler.cancelPendingActions();
    await vi.runAllTimersAsync();

    expect(f.run).not.toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalledTimes(2);
  });

  it("runs immediately when undo is disabled", () => {
    const f = fixture(false);
    f.schedule();
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(f.toast.action).not.toHaveBeenCalled();
  });

  it("uses the default undo notice and shows supplied details in the countdown", () => {
    const f = fixture();
    f.schedule({ detail: "This removes the selected stash." });

    expect(f.toast.action).toHaveBeenCalledWith(
      "warning", "Drop stash", expect.any(Array), UNDOABLE_DESTRUCTIVE_DELAY_MS, "This removes the selected stash.",
    );
    f.undo();
    expect(f.toast.info).toHaveBeenCalledExactlyOnceWith("Action cancelled.", 2500);
  });

  it.each([
    () => { throw new Error("Index locked"); },
    () => Promise.reject("Index locked"),
  ])("reports synchronous and asynchronous failures", async run => {
    const f = fixture();
    f.schedule({ run });
    await vi.runAllTimersAsync();
    expect(f.toast.error).toHaveBeenCalledExactlyOnceWith("Index locked");
  });
});
