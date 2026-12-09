import { describe, expect, it } from "vitest";
import { branchOnRemote, fetchedBranches, orderBranches, recommendedBase } from "@/features/repository/remote/branchOptions";
import { workflowDefaults } from "@/features/repository/workflow/branchWorkflow";
import type { BranchInfo } from "@/types";

describe("Remote branch options", () => {
  it.each([
    ["refs/remotes/origin/feature/topic", "feature/topic"],
    ["remotes/origin/main", "main"],
    ["origin/HEAD", ""],
    ["upstream/main", ""],
    ["origin-backup/main", ""],
    ["main", ""],
  ])("parses %s without falling back to another remote", (ref, expected) => {
    expect(branchOnRemote(ref, "origin")).toBe(expected);
  });

  it("deduplicates equivalent references and leaves out HEAD", () => {
    const refs = ["origin/main", "refs/remotes/origin/main", "origin/HEAD", "upstream/hidden"];
    expect(fetchedBranches(refs.map(name => ({ name }) as BranchInfo), "origin")).toEqual(["main"]);
  });

  it("pins recommendations once, excludes the source and sorts numerically", () => {
    expect(orderBranches(
      ["topic10", "topic2", "main", "master", "develop", "dev", "target", "target"],
      ["target", "main", "", "target"], "master",
    )).toEqual({ pinned: ["target", "main", "dev", "develop"], other: ["topic2", "topic10"] });
  });

  it.each([
    ["feature/auth", "dev"],
    ["fix/auth", "dev"],
    ["release/1.1", "main"],
    ["hotfix/1.0.1", "main"],
  ])("targets the correct Gitflow branch for %s", (source, branch) => {
    const workflow = workflowDefaults("gitflow", "main", "dev");
    expect(recommendedBase(source, ["main", "dev", "staging"], "staging", workflow))
      .toEqual({ branch, reason: "Repository workflow" });
  });

  it("uses the configured primary branch for a single-trunk workflow", () => {
    expect(recommendedBase("change/auth", ["main", "trunk"], "main", workflowDefaults("swamp", "trunk")))
      .toEqual({ branch: "trunk", reason: "Repository workflow" });
  });

  it("falls back to the provider default when the strategy target is absent", () => {
    const workflow = workflowDefaults("gitflow", "main", "dev");
    expect(recommendedBase("feature/new", ["main", "staging"], "staging", workflow))
      .toEqual({ branch: "staging", reason: "GitHub default" });
    expect(recommendedBase("feature/", ["main", "dev", "staging"], "staging", workflow)?.branch).toBe("staging");
  });

  it("uses a common base when there is no remote default", () => {
    expect(recommendedBase("topic", ["develop", "main"], "", workflowDefaults("manual")))
      .toEqual({ branch: "main", reason: "Common base" });
  });

  it("does not invent a target or recommend merging a branch into itself", () => {
    expect(recommendedBase("topic", ["other"], "")).toBeNull();
    expect(recommendedBase("main", ["main", "develop"], "main")).toBeNull();
  });
});
