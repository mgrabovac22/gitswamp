import { describe, expect, it } from "vitest";
import { ref } from "vue";
import {
  markFilesStaged,
  markFilesUnstaged,
  removeUnstagedFiles,
} from "@/domain/git/composables/gitStatusOptimisticUpdates";
import { statusHash } from "@/domain/git/composables/gitHelpers";
import type { GitState } from "@/domain/git/composables/gitState";
import type { FileStatusInfo } from "@/types";

function file(path: string, status = "M", staged = false, conflicted = false): FileStatusInfo {
  return { path, status, staged, conflicted } as FileStatusInfo;
}

function stateWith(files: FileStatusInfo[]) {
  const state = {
    fileStatuses: ref(files),
    lastStatusHash: ref(""),
  } as unknown as GitState;
  return state;
}

describe("gitStatusOptimisticUpdates", () => {
  it("stages an unstaged file and refreshes the status hash", () => {
    const state = stateWith([file("a.ts"), file("b.ts")]);
    markFilesStaged(state, ["a.ts"]);
    expect(state.fileStatuses.value).toEqual([file("a.ts", "M", true), file("b.ts")]);
    expect(state.lastStatusHash.value).toBe(statusHash(state.fileStatuses.value));
  });

  it("keeps the existing staged entry metadata when both sides exist", () => {
    const state = stateWith([
      file("a.ts", "M", true),
      file("a.ts", "A", false),
    ]);
    markFilesStaged(state, ["a.ts"]);
    expect(state.fileStatuses.value).toEqual([file("a.ts", "A", true)]);
  });

  it("ignores missing and conflicted files when staging", () => {
    const original = [file("a.ts"), file("c.ts", "U", false, true)];
    const state = stateWith(original);
    markFilesStaged(state, ["missing.ts", "c.ts"]);
    expect(state.fileStatuses.value).toEqual(original);
  });

  it("stages multiple files in order", () => {
    const state = stateWith([file("a.ts"), file("b.ts")]);
    markFilesStaged(state, ["a.ts", "b.ts"]);
    expect(state.fileStatuses.value.every(entry => entry.staged)).toBe(true);
  });

  it("unstages by removing the staged duplicate of an unstaged file", () => {
    const state = stateWith([
      file("a.ts", "M", true),
      file("a.ts", "M", false),
      file("b.ts", "M", true),
    ]);
    markFilesUnstaged(state, ["a.ts"]);
    expect(state.fileStatuses.value).toEqual([
      file("a.ts", "M", false),
      file("b.ts", "M", true),
    ]);
  });

  it("unstages a file that only has a staged entry", () => {
    const state = stateWith([file("a.ts", "A", true)]);
    markFilesUnstaged(state, ["a.ts"]);
    expect(state.fileStatuses.value).toEqual([file("a.ts", "A", false)]);
  });

  it("ignores conflicted files when unstaging", () => {
    const original = [file("a.ts", "U", false, true)];
    const state = stateWith(original);
    markFilesUnstaged(state, ["a.ts"]);
    expect(state.fileStatuses.value).toEqual(original);
  });

  it("removes only unstaged, non-conflicted files", () => {
    const state = stateWith([
      file("staged.ts", "M", true),
      file("unstaged.ts", "M", false),
      file("conflicted.ts", "U", false, true),
      file("other.ts", "M", false),
    ]);
    removeUnstagedFiles(state, ["unstaged.ts", "conflicted.ts", "staged.ts"]);
    expect(state.fileStatuses.value).toEqual([
      file("staged.ts", "M", true),
      file("conflicted.ts", "U", false, true),
      file("other.ts", "M", false),
    ]);
    expect(state.lastStatusHash.value).toBe(statusHash(state.fileStatuses.value));
  });
});
