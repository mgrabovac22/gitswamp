import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, ref } from "vue";
import { useWindowedRows } from "@/shared/ui/useWindowedRows";

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  callback: ResizeObserverCallback;
  observed: Element[] = [];
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }

  observe(element: Element) {
    this.observed.push(element);
  }

  disconnect() {
    this.disconnected = true;
  }

  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

const originalResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
  FakeResizeObserver.instances = [];
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
});

afterEach(() => {
  globalThis.ResizeObserver = originalResizeObserver;
});

function setup(itemCount: number, rowHeight = 20) {
  const container = ref<HTMLElement | null>(null);
  const items = Array.from({ length: itemCount }, (_, index) => index);
  const scope = effectScope();
  let windowed!: ReturnType<typeof useWindowedRows<number>>;
  scope.run(() => {
    windowed = useWindowedRows(() => items, container, () => rowHeight);
  });
  return { container, windowed, scope };
}

describe("useWindowedRows", () => {
  it("returns all rows without windowing for small lists", () => {
    const { windowed } = setup(200);
    expect(windowed.value).toEqual({
      rows: Array.from({ length: 200 }, (_, index) => index),
      before: 0,
      after: 0,
      active: false,
    });
  });

  it("windows large lists based on scroll position and height", () => {
    const { windowed } = setup(300, 20);
    expect(windowed.value.active).toBe(true);
    expect(windowed.value.rows[0]).toBe(0);
    expect(windowed.value.before).toBe(0);
    expect(windowed.value.rows.length).toBe(Math.ceil(600 / 20) + 22);
    expect(windowed.value.after).toBe((300 - windowed.value.rows.length) * 20);
  });

  it("reacts to scroll and resize events", async () => {
    const { container, windowed } = setup(300, 20);
    const element = document.createElement("div");
    Object.defineProperty(element, "scrollTop", { value: 1000, writable: true });
    Object.defineProperty(element, "clientHeight", { value: 400, writable: true });
    container.value = element;
    await Promise.resolve();
    const observer = FakeResizeObserver.instances[0]!;
    observer.trigger();
    await Promise.resolve();

    expect(windowed.value.before).toBeGreaterThan(0);
    expect(windowed.value.rows.length).toBe(Math.ceil(400 / 20) + 22);
  });

  it("cleans up listeners on scope disposal", async () => {
    const { container, scope } = setup(300);
    const element = document.createElement("div");
    const removeSpy = vi.spyOn(element, "removeEventListener");
    container.value = element;
    await Promise.resolve();
    const observer = FakeResizeObserver.instances[0]!;
    scope.stop();
    expect(removeSpy).toHaveBeenCalledWith("scroll", expect.any(Function));
    expect(observer.disconnected).toBe(true);
  });
});
