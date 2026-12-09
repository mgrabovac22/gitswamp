import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  finishSecretConfirmation,
  requestSecretConfirmation,
  secretConfirmation,
} from "@/shared/notifications/secretConfirmation";

const scan = {
  findings: [{ path: "src/a.ts", line: 2, kind: "token", tracked: true }],
  skipped: [],
  snapshot: "snap",
};

beforeEach(() => {
  if (secretConfirmation.value) finishSecretConfirmation();
});

describe("secretConfirmation", () => {
  it("stores the pending report and resolves with the chosen decision", async () => {
    const pending = requestSecretConfirmation("/repo", scan);
    expect(secretConfirmation.value).toEqual({ repoPath: "/repo", report: scan });

    finishSecretConfirmation("commit");
    await expect(pending).resolves.toBe("commit");
    expect(secretConfirmation.value).toBeNull();
  });

  it("defaults to cancel", async () => {
    const pending = requestSecretConfirmation("/repo", scan);
    finishSecretConfirmation();
    await expect(pending).resolves.toBe("cancel");
  });

  it("resolves a previous request when a new one replaces it", async () => {
    const first = requestSecretConfirmation("/first", scan);
    const second = requestSecretConfirmation("/second", scan);
    await expect(first).resolves.toBe("cancel");
    expect(secretConfirmation.value?.repoPath).toBe("/second");
    finishSecretConfirmation("ignore");
    await expect(second).resolves.toBe("ignore");
  });

  it("is safe to finish when nothing is pending", () => {
    const spy = vi.fn();
    expect(() => finishSecretConfirmation("commit")).not.toThrow();
    expect(spy).not.toHaveBeenCalled();
    expect(secretConfirmation.value).toBeNull();
  });
});
