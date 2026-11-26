import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RepositoryRefreshCoordinator } from "@/app/refresh/RepositoryRefreshCoordinator";

describe("RepositoryRefreshCoordinator", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("debounces and deduplicates refresh requests", async () => {
    const coordinator = new RepositoryRefreshCoordinator(100);
    const runner = vi.fn();

    coordinator.request(["status", "commits"], runner);
    await vi.advanceTimersByTimeAsync(70);
    coordinator.request(["status", "tags"], runner);
    await vi.advanceTimersByTimeAsync(99);
    expect(runner).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(runner).toHaveBeenCalledExactlyOnceWith(new Set(["status", "commits", "tags"]));
  });

  it("runs work queued during an active refresh only after that refresh finishes", async () => {
    const coordinator = new RepositoryRefreshCoordinator(25);
    let finish!: () => void;
    const runner = vi.fn()
      .mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }))
      .mockResolvedValue(undefined);

    coordinator.request("status", runner);
    await vi.advanceTimersByTimeAsync(25);
    coordinator.request("branches", runner);
    await vi.advanceTimersByTimeAsync(25);
    expect(runner).toHaveBeenCalledTimes(1);

    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(runner.mock.calls).toEqual([[new Set(["status"])], [new Set(["branches"])]]);
  });

  it("cancels queued work without disabling future refreshes", async () => {
    const coordinator = new RepositoryRefreshCoordinator();
    const runner = vi.fn();

    coordinator.request("commits", runner);
    coordinator.cancel();
    await vi.runAllTimersAsync();
    await coordinator.flush(runner);
    expect(runner).not.toHaveBeenCalled();

    coordinator.request("stashes", runner);
    await vi.runAllTimersAsync();
    expect(runner).toHaveBeenCalledExactlyOnceWith(new Set(["stashes"]));
  });

  it("can process a new explicit flush after a previous runner rejected", async () => {
    const coordinator = new RepositoryRefreshCoordinator(100);
    const runner = vi.fn().mockRejectedValueOnce(new Error("Read failed")).mockResolvedValue(undefined);

    coordinator.request("status", runner);
    await expect(coordinator.flush(runner)).rejects.toThrow("Read failed");
    coordinator.request("commits", runner);
    await expect(coordinator.flush(runner)).resolves.toBeUndefined();
    coordinator.cancel();
    expect(runner.mock.calls).toEqual([[new Set(["status"])], [new Set(["commits"])]]);
  });
});
