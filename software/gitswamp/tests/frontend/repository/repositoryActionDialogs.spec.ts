import { enableAutoUnmount, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import RepositoryActionDialogs from "@/view/repository/RepositoryActionDialogs.vue";

type DialogProps = InstanceType<typeof RepositoryActionDialogs>["$props"];
enableAutoUnmount(afterEach);

function mountDialogs(overrides: Partial<DialogProps>) {
  return mount(RepositoryActionDialogs, {
    props: {
      showBranchDialog: false, newBranchName: "",
      showStashDialog: false, stashMessage: "", stashIncludeUntracked: true,
      stashTrackedChangeCount: 0, stashUntrackedFileCount: 0,
      showTagDialog: false, tagName: "",
      showAnnotatedTagDialog: false, annotatedTagName: "", annotatedTagMessage: "",
      showEditMessageDialog: false, editMessageText: "",
      showRenameDialog: false, renameBranchOld: "", renameBranchNew: "",
      showRebaseConflictDialog: false, rebaseConflictSource: "", rebaseConflictTarget: "", rebaseConflictBusy: false,
      ...overrides,
    },
  });
}

type Dialog = ReturnType<typeof mountDialogs>;
function button(dialog: Dialog, label: string) {
  const found = dialog.findAll("button").find(item => item.text() === label);
  if (!found) throw new Error(`Button not found: ${label}`);
  return found;
}

describe("Repository action dialogs", () => {
  it("does not submit an untracked-only stash when the include option is disabled", async () => {
    const dialog = mountDialogs({ showStashDialog: true, stashUntrackedFileCount: 2, stashIncludeUntracked: false });
    expect(button(dialog, "Stash").attributes("disabled")).toBeDefined();
    await dialog.get("input[placeholder='Stash message (optional)...']").trigger("keyup.enter");
    expect(dialog.emitted("submit:stash")).toBeUndefined();

    await dialog.get("input[type=checkbox]").setValue(true);
    expect(dialog.emitted("update:stashIncludeUntracked")).toEqual([[true]]);
    await dialog.setProps({ stashIncludeUntracked: true });
    await button(dialog, "Stash").trigger("click");
    expect(dialog.emitted("submit:stash")).toHaveLength(1);
  });

  it("submits a tracked-only stash and sends the message to the parent", async () => {
    const dialog = mountDialogs({ showStashDialog: true, stashTrackedChangeCount: 1, stashIncludeUntracked: false });
    await dialog.get("input[type=text], input:not([type])").setValue("Local changes");
    expect(dialog.emitted("update:stashMessage")).toEqual([["Local changes"]]);
    await button(dialog, "Stash").trigger("click");
    expect(dialog.emitted("submit:stash")).toHaveLength(1);
    await button(dialog, "Cancel").trigger("click");
    expect(dialog.emitted("close:stash")).toHaveLength(1);
  });

  it.each(["", "  ", "  MAIN "])("blocks an empty or already existing branch name: %s", async newBranchName => {
    const dialog = mountDialogs({ showBranchDialog: true, newBranchName, existingBranchNames: ["main"] });
    expect(button(dialog, "Create").attributes("disabled")).toBeDefined();
    await dialog.get("input").trigger("keyup.enter");
    expect(dialog.emitted("submit:branch")).toBeUndefined();
  });

  it.each([
    ["refs/remotes/origin/develop", "origin/develop"],
    ["e5fabb834198", "e5fabb8"],
  ])("displays the branch starting point %s before emitting create", async (branchStartPoint, label) => {
    const dialog = mountDialogs({ showBranchDialog: true, newBranchName: "feature/first", branchStartPoint });
    expect(dialog.get("code").text()).toBe(label);
    await button(dialog, "Create").trigger("click");
    expect(dialog.emitted("submit:branch")).toHaveLength(1);
  });

  it("shows no starting point if one was not specified and cancels on the backdrop", async () => {
    const dialog = mountDialogs({ showBranchDialog: true });
    expect(dialog.find("code").exists()).toBe(false);
    await dialog.get(".fixed").trigger("click");
    expect(dialog.emitted("close:branch")).toHaveLength(1);
  });

  it("emits lightweight tag edits and submits the tag on Enter", async () => {
    const dialog = mountDialogs({ showTagDialog: true });
    expect(button(dialog, "Create").attributes("disabled")).toBeDefined();
    await dialog.get("input").setValue("v1.2.0");
    expect(dialog.emitted("update:tagName")).toEqual([["v1.2.0"]]);
    await dialog.setProps({ tagName: "v1.2.0" });
    await dialog.get("input").trigger("keyup.enter");
    await button(dialog, "Cancel").trigger("click");
    expect(dialog.emitted("submit:tag")).toHaveLength(1);
    expect(dialog.emitted("close:tag")).toHaveLength(1);
  });

  it("requires a name and a message before creating an annotated tag", async () => {
    const dialog = mountDialogs({ showAnnotatedTagDialog: true, annotatedTagName: "v1.2.0" });
    expect(button(dialog, "Create").attributes("disabled")).toBeDefined();
    await dialog.get("input").setValue("v1.2.1");
    await dialog.get("textarea").setValue("Release notes");
    expect(dialog.emitted("update:annotatedTagName")).toEqual([["v1.2.1"]]);
    expect(dialog.emitted("update:annotatedTagMessage")).toEqual([["Release notes"]]);
    await dialog.setProps({ annotatedTagName: "v1.2.1", annotatedTagMessage: "Release notes" });
    await button(dialog, "Create").trigger("click");
    expect(dialog.emitted("submit:annotatedTag")).toHaveLength(1);
  });

  it("blocks an empty commit message and lets the user save its replacement", async () => {
    const dialog = mountDialogs({ showEditMessageDialog: true, editMessageText: "   " });
    expect(button(dialog, "Save").attributes("disabled")).toBeDefined();
    await dialog.get("textarea").setValue("Rename exported symbol");
    expect(dialog.emitted("update:editMessageText")).toEqual([["Rename exported symbol"]]);
    await dialog.setProps({ editMessageText: "Rename exported symbol" });
    await button(dialog, "Save").trigger("click");
    expect(dialog.emitted("submit:editMessage")).toHaveLength(1);
  });

  it("shows the old branch name and emits the new value before renaming", async () => {
    const dialog = mountDialogs({ showRenameDialog: true, renameBranchOld: "old-topic" });
    expect(dialog.text()).toContain("old-topic");
    expect(button(dialog, "Rename").attributes("disabled")).toBeDefined();
    await dialog.get("input").setValue("new-topic");
    expect(dialog.emitted("update:renameBranchNew")).toEqual([["new-topic"]]);
    await dialog.setProps({ renameBranchNew: "new-topic" });
    await button(dialog, "Rename").trigger("click");
    expect(dialog.emitted("submit:rename")).toHaveLength(1);
  });

  it("temporarily disables conflict actions and the backdrop while rebase is busy", async () => {
    const dialog = mountDialogs({
      showRebaseConflictDialog: true, rebaseConflictSource: "topic", rebaseConflictTarget: "main", rebaseConflictBusy: true,
    });
    expect(dialog.text()).toContain("topic");
    for (const action of ["Abort", "Skip", "Continue"]) {
      expect(button(dialog, action).attributes("disabled")).toBeDefined();
      await button(dialog, action).trigger("click");
      expect(dialog.emitted(`submit:rebase${action}`)).toBeUndefined();
    }
    await dialog.get(".fixed").trigger("click");
    expect(dialog.emitted("close:rebaseConflict")).toBeUndefined();

    await dialog.setProps({ rebaseConflictBusy: false });
    for (const action of ["Abort", "Skip", "Continue"]) {
      await button(dialog, action).trigger("click");
      expect(dialog.emitted(`submit:rebase${action}`)).toHaveLength(1);
    }
    await dialog.get(".fixed").trigger("click");
    expect(dialog.emitted("close:rebaseConflict")).toHaveLength(1);
  });
});
