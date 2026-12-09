import { afterEach, describe, expect, it, vi } from "vitest";
import {
  githubBranchComparison,
  githubBranches,
  githubDiscussion,
  type RemoteComment,
} from "@/features/repository/remote/githubRemote";

const context = { apiBase: "https://api.github.test", owner: "acme", repo: "app", token: "token" };

function reply(data: unknown, options: { ok?: boolean; status?: number; link?: string | null } = {}) {
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    json: async () => data,
    headers: { get: (name: string) => (name.toLowerCase() === "link" ? options.link ?? null : null) },
  } as unknown as Response;
}

function comment(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    user: { login: "ana" },
    body: "hello",
    created_at: "2024-01-01T00:00:00Z",
    html_url: "https://github.com/acme/app/pull/1#c1",
    path: "src/a.ts",
    line: 4,
    ...overrides,
  };
}

const fetchMock = vi.fn();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  fetchMock.mockReset();
});

function stubFetch() {
  vi.stubGlobal("fetch", fetchMock);
}

describe("githubDiscussion", () => {
  it("loads and maps conversation comments", async () => {
    stubFetch();
    fetchMock.mockResolvedValueOnce(reply([comment(), comment({ id: 2, line: undefined, original_line: 9, html_url: "http://insecure" }), { id: "bad" }]));
    const client = githubDiscussion(context, "k", vi.fn());
    const signal = new AbortController().signal;
    const result = await client.load(12, "conversation", 2, signal);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.test/repos/acme/app/issues/12/comments?per_page=30&page=2",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer token" }) }),
    );
    expect(result.comments).toHaveLength(2);
    expect(result.comments[0]).toMatchObject({ id: 1, author: "ana", path: "src/a.ts", line: 4 });
    expect(result.comments[1]).toMatchObject({ id: 2, line: 9, url: "" });
    expect(result.more).toBe(false);
  });

  it("uses the review route and pagination links", async () => {
    stubFetch();
    fetchMock
      .mockResolvedValueOnce(reply([comment()], { link: '<...>; rel="next"' }))
      .mockResolvedValueOnce(reply([comment()]));
    const client = githubDiscussion({ ...context, token: "" }, "k", vi.fn());
    const signal = new AbortController().signal;
    const first = await client.load(3, "review", 1, signal);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.github.test/repos/acme/app/pulls/3/comments?per_page=30&page=1",
      expect.objectContaining({ headers: expect.not.objectContaining({ Authorization: expect.any(String) }) }),
    );
    expect(first.more).toBe(true);
    const second = await client.load(3, "review", 2, signal);
    expect(second.more).toBe(false);
    expect(client.canWrite).toBe(false);
  });

  it("returns more when a full page has no link header", async () => {
    stubFetch();
    const rows = Array.from({ length: 30 }, (_, index) => comment({ id: index + 1 }));
    fetchMock.mockResolvedValueOnce(reply(rows));
    const result = await githubDiscussion(context, "k", vi.fn()).load(1, "conversation", 1, new AbortController().signal);
    expect(result.more).toBe(true);
  });

  it("rejects unexpected payloads", async () => {
    stubFetch();
    fetchMock.mockResolvedValueOnce(reply({ not: "an array" }));
    await expect(githubDiscussion(context, "k", vi.fn()).load(1, "conversation", 1, new AbortController().signal))
      .rejects.toThrow("unexpected comment list");
  });

  it("posts a comment when a token exists", async () => {
    stubFetch();
    fetchMock.mockResolvedValueOnce(reply(comment({ body: "new comment" })));
    const client = githubDiscussion(context, "k", vi.fn());
    const result: RemoteComment = await client.post(5, "new comment", new AbortController().signal);
    expect(result.body).toBe("new comment");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/issues/5/comments"),
      expect.objectContaining({ method: "POST", body: JSON.stringify({ body: "new comment" }) }),
    );
  });

  it("refuses to post without a token and reports bad responses", async () => {
    stubFetch();
    await expect(githubDiscussion({ ...context, token: "" }, "k", vi.fn()).post(1, "x", new AbortController().signal))
      .rejects.toThrow("Connect GitHub before commenting.");
    fetchMock.mockResolvedValueOnce(reply({ id: "nope" }));
    await expect(githubDiscussion(context, "k", vi.fn()).post(1, "x", new AbortController().signal))
      .rejects.toThrow("GitHub returned no comment");
  });

  it.each([
    [401, "authentication expired"],
    [403, "denied this request"],
    [404, "could not find this item"],
    [422, "rejected the comment"],
    [500, "GitHub request failed (500)"],
  ])("maps HTTP %i to a readable error", async (status, message) => {
    stubFetch();
    fetchMock.mockResolvedValueOnce(reply({}, { ok: false, status }));
    await expect(githubDiscussion(context, "k", vi.fn()).load(1, "conversation", 1, new AbortController().signal))
      .rejects.toThrow(message);
  });

  it("rethrows when the caller's signal was already aborted", async () => {
    stubFetch();
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValueOnce(new Error("aborted"));
    await expect(githubDiscussion(context, "k", vi.fn()).load(1, "conversation", 1, controller.signal))
      .rejects.toThrow("aborted");
  });

  it("times out a stalled request", async () => {
    vi.useFakeTimers();
    stubFetch();
    fetchMock.mockImplementation((_url: string, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")));
    }));
    const pending = githubDiscussion(context, "k", vi.fn()).load(1, "conversation", 1, new AbortController().signal);
    const expectation = expect(pending).rejects.toThrow("GitHub did not respond in time.");
    await vi.advanceTimersByTimeAsync(10_000);
    await expectation;
  });
});

describe("githubBranches", () => {
  it("collects branch names across pages and reads the default branch", async () => {
    stubFetch();
    fetchMock
      .mockResolvedValueOnce(reply({ default_branch: "main" }))
      .mockResolvedValueOnce(reply([{ name: "main" }, { name: "dev" }, {}], { link: '<...>; rel="next"' }))
      .mockResolvedValueOnce(reply([{ name: "dev" }, { name: "feature" }]));
    const result = await githubBranches(context, new AbortController().signal);
    expect(result.names).toEqual(["main", "dev", "feature"]);
    expect(result.defaultBranch).toBe("main");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops when page adds no new names and defaults metadata to empty", async () => {
    stubFetch();
    fetchMock
      .mockResolvedValueOnce(reply({}, { ok: false, status: 500 }))
      .mockResolvedValueOnce(reply([{ name: "main" }], { link: '<...>; rel="next"' }))
      .mockResolvedValueOnce(reply([{ name: "main" }], { link: '<...>; rel="next"' }));
    const result = await githubBranches(context, new AbortController().signal);
    expect(result.names).toEqual(["main"]);
    expect(result.defaultBranch).toBe("");
  });

  it("rejects unexpected branch payloads", async () => {
    stubFetch();
    fetchMock.mockResolvedValue(reply({}));
    await expect(githubBranches(context, new AbortController().signal)).rejects.toThrow("unexpected branch list");
  });
});

describe("githubBranchComparison", () => {
  it("reads ahead/behind counts", async () => {
    stubFetch();
    fetchMock.mockResolvedValueOnce(reply({ ahead_by: 3, behind_by: 7 }));
    await expect(githubBranchComparison(context, "main", "feature/x", new AbortController().signal))
      .resolves.toEqual({ ahead: 3, behind: 7 });
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/compare/main...feature%2Fx?per_page=1"),
      expect.any(Object),
    );
  });

  it("rejects incomplete comparisons", async () => {
    stubFetch();
    fetchMock.mockResolvedValueOnce(reply({ ahead_by: 3 }));
    await expect(githubBranchComparison(context, "a", "b", new AbortController().signal)).rejects.toThrow("Comparison unavailable.");
  });
});
