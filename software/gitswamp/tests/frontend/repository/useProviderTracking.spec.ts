import { computed, nextTick, ref } from "vue";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useProviderTracking, type TrackingContext } from "@/features/repository/remote/useProviderTracking";

const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

function context(overrides: Partial<TrackingContext> = {}): TrackingContext {
  return {
    path: "/repo",
    remote: "origin",
    url: "https://github.com/acme/app",
    provider: "gitlab",
    credentials: { token: "t" },
    ...overrides,
  };
}

beforeEach(() => {
  invoke.mockReset();
});

describe("useProviderTracking", () => {
  it("starts empty and loads issues", async () => {
    const active = ref<TrackingContext | null>(context());
    const tracking = useProviderTracking(computed(() => active.value));
    expect(tracking.issues.value).toMatchObject({ items: [], loaded: false, loading: false, error: "" });
    invoke.mockResolvedValueOnce({ items: [{ number: 1, title: "One" }], next: "cursor" });
    await tracking.load("issue");
    expect(invoke).toHaveBeenCalledWith("remote_tracking", expect.objectContaining({ path: "/repo", remote: "origin", request: { kind: "issue", cursor: undefined } }));
    expect(tracking.issues.value).toMatchObject({ loaded: true, loading: false, next: "cursor", error: "" });
    expect(tracking.issues.value.items).toHaveLength(1);
  });

  it("does nothing without a context or for bitbucket issues", async () => {
    const active = ref<TrackingContext | null>(null);
    const tracking = useProviderTracking(computed(() => active.value));
    await tracking.load("issue");
    await tracking.load("pull-request");
    expect(invoke).not.toHaveBeenCalled();
    active.value = context({ provider: "bitbucket" });
    await tracking.load("issue");
    expect(invoke).not.toHaveBeenCalled();
    await tracking.load("pull-request");
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("skips reloads when already loaded and not forced", async () => {
    const active = ref<TrackingContext | null>(context());
    const tracking = useProviderTracking(computed(() => active.value));
    invoke.mockResolvedValue({ items: [{ number: 1 }], next: null });
    await tracking.load("pull-request");
    await tracking.load("pull-request");
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("loads more pages, merges by number and clears next at 250 items", async () => {
    const active = ref<TrackingContext | null>(context());
    const tracking = useProviderTracking(computed(() => active.value));
    invoke.mockResolvedValueOnce({ items: [{ number: 1 }, { number: 2 }], next: "page-2" });
    await tracking.load("pull-request");
    invoke.mockResolvedValueOnce({ items: [{ number: 2 }, { number: 3 }], next: "page-3" });
    await tracking.load("pull-request", true);
    expect(invoke).toHaveBeenLastCalledWith("remote_tracking", expect.objectContaining({ request: { kind: "pull-request", cursor: "page-2" } }));
    expect(tracking.pulls.value.items.map(item => item.number)).toEqual([1, 2, 3]);
    expect(tracking.pulls.value.next).toBe("page-3");

    const many = Array.from({ length: 251 }, (_, index) => ({ number: index + 1 }));
    invoke.mockResolvedValueOnce({ items: many, next: "more" });
    await tracking.load("issue");
    expect(tracking.issues.value.next).toBeNull();
  });

  it("does not load more when there is no cursor", async () => {
    const active = ref<TrackingContext | null>(context());
    const tracking = useProviderTracking(computed(() => active.value));
    invoke.mockResolvedValueOnce({ items: [{ number: 1 }], next: null });
    await tracking.load("issue");
    await tracking.load("issue", true);
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("stores errors and allows retrying", async () => {
    const active = ref<TrackingContext | null>(context());
    const tracking = useProviderTracking(computed(() => active.value));
    invoke.mockRejectedValueOnce("network down");
    await tracking.load("issue");
    expect(tracking.issues.value.error).toBe("network down");
    expect(tracking.issues.value.loading).toBe(false);
    invoke.mockResolvedValueOnce({ items: [{ number: 1 }], next: null });
    await tracking.load("issue");
    expect(tracking.issues.value.error).toBe("");
  });

  it("ignores responses that arrive after the context changed", async () => {
    const active = ref<TrackingContext | null>(context());
    const tracking = useProviderTracking(computed(() => active.value));
    let resolve: ((value: unknown) => void) | undefined;
    invoke.mockImplementationOnce(() => new Promise(resolveValue => { resolve = resolveValue; }));
    const pending = tracking.load("issue");
    active.value = context({ path: "/other" });
    resolve?.({ items: [{ number: 1 }], next: null });
    await pending;
    expect(tracking.issues.value.items).toEqual([]);
    expect(tracking.issues.value.loaded).toBe(false);
  });

  it("resets list state when the context changes", async () => {
    const active = ref<TrackingContext | null>(context());
    const tracking = useProviderTracking(computed(() => active.value));
    invoke.mockResolvedValueOnce({ items: [{ number: 1 }], next: null });
    await tracking.load("issue");
    expect(tracking.issues.value.items).toHaveLength(1);
    active.value = context({ path: "/other" });
    await nextTick();
    expect(tracking.issues.value).toMatchObject({ items: [], loaded: false, next: null });
    expect(tracking.pulls.value).toMatchObject({ items: [], loaded: false });
  });

  it("returns details for a single item", async () => {
    const active = ref<TrackingContext | null>(context());
    const tracking = useProviderTracking(computed(() => active.value));
    invoke.mockResolvedValueOnce({ items: [{ number: 7, title: "Seven" }], next: null });
    await expect(tracking.detail("issue", 7)).resolves.toMatchObject({ number: 7 });
    expect(invoke).toHaveBeenCalledWith("remote_tracking", expect.objectContaining({ request: { kind: "issue", number: 7 } }));
    invoke.mockResolvedValueOnce({ items: [], next: null });
    await expect(tracking.detail("pull-request", 8)).resolves.toBeNull();
    active.value = null;
    await expect(tracking.detail("issue", 1)).resolves.toBeNull();
  });

  it("drops details when the context changed while loading", async () => {
    const active = ref<TrackingContext | null>(context());
    const tracking = useProviderTracking(computed(() => active.value));
    let resolve: ((value: unknown) => void) | undefined;
    invoke.mockImplementationOnce(() => new Promise(resolveValue => { resolve = resolveValue; }));
    const pending = tracking.detail("issue", 1);
    active.value = context({ path: "/other" });
    resolve?.({ items: [{ number: 1 }], next: null });
    await expect(pending).resolves.toBeNull();
  });
});
