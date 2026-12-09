import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSyntaxQueue } from "@/shared/config/code-view/syntaxQueue";

type Batch = { generation: number; path: string; lines: string[] };

function fixture() {
  const create = () => ({
    onmessage: null as ((event: MessageEvent) => void) | null,
    onerror: null as ((event: ErrorEvent) => void) | null,
    postMessage: vi.fn<(message: Batch) => void>(),
    terminate: vi.fn(),
  });
  const workers: ReturnType<typeof create>[] = [];
  const changed = vi.fn();
  const start = vi.fn(() => {
    const worker = create();
    workers.push(worker);
    return worker;
  });
  const reply = (worker: number, batch: Batch, results: [string, string][]) => {
    workers[worker].onmessage?.(new MessageEvent("message", { data: { generation: batch.generation, results } }));
  };
  return { queue: createSyntaxQueue(start, changed), start, changed, workers, reply };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Off-thread syntax queue", () => {
  it("does not create a worker just to open or leave an empty view", async () => {
    const f = fixture();
    f.queue.reset("a.ts");
    await vi.runAllTimersAsync();
    f.queue.dispose();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.queue.get("line")).toBeUndefined();
  });

  it("deduplicates lines, limits each batch to 64 and keeps just one in flight", async () => {
    const f = fixture();
    const lines = Array.from({ length: 65 }, (_, i) => `line ${i}`);
    f.queue.reset("a.ts");
    for (const line of lines) f.queue.get(line);
    f.queue.get(lines[0]);
    expect(f.start).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const worker = f.workers[0];
    const first = worker.postMessage.mock.calls[0][0];
    expect(first.lines).toEqual(lines.slice(0, 64));
    await vi.advanceTimersByTimeAsync(10);
    expect(worker.postMessage).toHaveBeenCalledOnce();
    f.reply(0, first, [[lines[0], "highlighted"]]);
    expect(f.queue.get(lines[0])).toBe("highlighted");
    await vi.runAllTimersAsync();
    expect(worker.postMessage.mock.calls[1][0].lines).toEqual([lines[64]]);
    expect(f.changed).toHaveBeenCalledOnce();
  });

  it("ignores stale replies and stale errors after choosing a different file", async () => {
    const f = fixture();
    f.queue.reset("before.ts");
    f.queue.get("line");
    await vi.advanceTimersByTimeAsync(1);
    const first = f.workers[0].postMessage.mock.calls[0][0];
    f.queue.reset("after.rs");
    f.workers[0].onerror?.(new ErrorEvent("error"));
    f.reply(0, first, [["line", "obsolete"]]);
    expect(f.queue.get("line")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.workers[0].terminate).toHaveBeenCalledOnce();
    expect(f.workers[1].postMessage.mock.calls[0][0].path).toBe("after.rs");
    expect(f.changed).not.toHaveBeenCalled();
  });

  it("falls back to plain text when the worker cannot be created", async () => {
    const changed = vi.fn();
    const start = vi.fn(() => { throw new Error("Worker unavailable"); });
    const queue = createSyntaxQueue(start, changed);
    queue.get("one");
    await vi.runAllTimersAsync();
    expect(queue.get("two")).toBeUndefined();
    await vi.runAllTimersAsync();
    expect(start).toHaveBeenCalledOnce();
    expect(changed).not.toHaveBeenCalled();
  });

  it("cancels the queued UI notification when disposed", async () => {
    const f = fixture();
    f.queue.get("line");
    await vi.advanceTimersByTimeAsync(1);
    f.reply(0, f.workers[0].postMessage.mock.calls[0][0], [["line", "highlighted"]]);
    f.queue.dispose();
    await vi.runAllTimersAsync();
    expect(f.changed).not.toHaveBeenCalled();
    expect(f.workers[0].terminate).toHaveBeenCalledOnce();
  });
});
