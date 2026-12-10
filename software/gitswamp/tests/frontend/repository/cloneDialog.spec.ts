import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import CloneDialog from "@/view/repository/CloneDialog.vue";

vi.mock("@/view/repository/repositoryDirectory", () => ({
  defaultRepositoryDirectory: async () => "/repos",
  rememberCloneDirectory: vi.fn(),
}));

enableAutoUnmount(afterEach);

async function cloneForm() {
  const wrapper = mount(CloneDialog, { props: { visible: true } });
  await flushPromises();
  const source = wrapper.findAll("button").find(button => button.text().includes("With URL"))!;
  await source.trigger("click");
  const url = () => wrapper.get('input[placeholder="https://github.com/user/repo.git"]');
  const folder = () => wrapper.get('input[placeholder^="Optional"]');
  const submit = () => wrapper.findAll("button").find(button => button.text() === "Clone Repository")!;
  await url().setValue("https://github.com/owner/project/");
  await folder().setValue("project-copy");
  return { wrapper, url, folder, submit };
}

describe("Clone dialog", () => {
  it("clears the completed target and URL without forgetting the parent folder", async () => {
    const { wrapper, url, folder, submit } = await cloneForm();
    await submit().trigger("click");
    const [source, parent, shallow, customFolder, done] = wrapper.emitted("clone")![0];
    // The trailing slash pasted from the browser is dropped before cloning (issue #27).
    expect([source, parent, shallow, customFolder]).toEqual(["https://github.com/owner/project", "/repos", false, "project-copy"]);
    (done as (ok: boolean) => void)(true);
    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    expect((url().element as HTMLInputElement).value).toBe("");
    expect((folder().element as HTMLInputElement).value).toBe("");
    expect((wrapper.get("input").element as HTMLInputElement).value).toBe("/repos");
    expect(submit().attributes("disabled")).toBeDefined();
  });

  it("keeps the failed clone editable and does not launch duplicate requests", async () => {
    const { wrapper, url, folder, submit } = await cloneForm();
    await submit().trigger("click");
    await submit().trigger("click");
    expect(wrapper.emitted("clone")).toHaveLength(1);
    const done = wrapper.emitted("clone")![0][4] as (ok: boolean, error: string) => void;
    done(false, "Repository not found.");
    await nextTick();
    expect(wrapper.text()).toContain("Repository not found.");
    expect((url().element as HTMLInputElement).value).toBe("https://github.com/owner/project");
    expect((folder().element as HTMLInputElement).value).toBe("project-copy");
    expect(submit().attributes("disabled")).toBeUndefined();
    await submit().trigger("click");
    expect(wrapper.emitted("clone")).toHaveLength(2);
  });

  it("normalises browser-copied URLs and clears the URL only after a successful clone (issues #27, #28)", async () => {
    const { wrapper, url, submit } = await cloneForm();
    await url().setValue("  https://gitlab.com/group/sub/project.git//  ");
    await submit().trigger("click");
    const [source, , , , done] = wrapper.emitted("clone")![0];
    expect(source).toBe("https://gitlab.com/group/sub/project.git");
    expect((url().element as HTMLInputElement).value).toBe("https://gitlab.com/group/sub/project.git");
    (done as (ok: boolean) => void)(true);
    await nextTick();
    expect((url().element as HTMLInputElement).value).toBe("");
  });

  it("keeps SSH remotes and local paths as typed apart from surrounding whitespace", async () => {
    const { wrapper, url, submit } = await cloneForm();
    await url().setValue(" git@github.com:owner/project.git/ ");
    await submit().trigger("click");
    expect(wrapper.emitted("clone")![0][0]).toBe("git@github.com:owner/project.git");
    const done = wrapper.emitted("clone")![0][4] as (ok: boolean, error: string) => void;
    done(false, "boom");
    await nextTick();
    await url().setValue("/srv/git/project/");
    await submit().trigger("click");
    expect(wrapper.emitted("clone")![1][0]).toBe("/srv/git/project/");
  });
});
