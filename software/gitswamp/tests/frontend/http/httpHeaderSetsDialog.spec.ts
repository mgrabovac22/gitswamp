import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { computed, ref } from "vue";
import HttpHeaderSetsDialog from "@/features/repository/http-client/components/HttpHeaderSetsDialog.vue";
import { emptyKeyValue } from "@/features/repository/http-client/httpClient.utils";
import type { HttpClientController } from "@/features/repository/http-client/useHttpClient";
import type { HttpHeaderDocument, HttpRequestDraft } from "@/features/repository/http-client/httpClient.types";

function document_(id: string, overrides: Partial<HttpHeaderDocument> = {}): HttpHeaderDocument {
  return {
    id,
    name: `Set ${id}`,
    description: "",
    headers: [{ ...emptyKeyValue(), key: "Accept", value: "application/json" }],
    scope: "repo",
    repoPath: "/repo",
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function makeController(initial: HttpHeaderDocument[], request: Partial<HttpRequestDraft> | null = { headerDocumentIds: [], updatedAt: 0 }) {
  const docs = ref(initial);
  const activeRequest = ref(request as HttpRequestDraft | null);
  const renameHeaderDocument = vi.fn((id: string, name: string) => {
    const target = docs.value.find((item) => item.id === id);
    if (target) target.name = name;
  });
  const deleteHeaderDocument = vi.fn((id: string) => {
    docs.value = docs.value.filter((item) => item.id !== id);
  });
  const createHeaderDocument = vi.fn(() => {
    const created = document_(`new-${docs.value.length + 1}`, { name: "New set" });
    docs.value = [...docs.value, created];
    return created;
  });
  const controller = {
    visibleHeaderDocuments: computed(() => docs.value),
    createHeaderDocument,
    deleteHeaderDocument,
    renameHeaderDocument,
    activeRequest,
  } as unknown as HttpClientController;
  return { controller, docs, activeRequest, renameHeaderDocument, deleteHeaderDocument, createHeaderDocument };
}

function mountDialog(controller: HttpClientController, open = true) {
  return mount(HttpHeaderSetsDialog, { props: { open, controller } });
}

function byText(wrapper: ReturnType<typeof mountDialog>, text: string) {
  return wrapper.findAll("button").find((button) => button.text().includes(text));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("HttpHeaderSetsDialog", () => {
  it("renders nothing when closed", () => {
    const { controller } = makeController([document_("a")]);
    const wrapper = mountDialog(controller, false);
    expect(wrapper.find(".fixed").exists()).toBe(false);
  });

  it("shows the empty state and creates a new header set", async () => {
    const { controller, docs, createHeaderDocument } = makeController([]);
    const wrapper = mountDialog(controller);
    expect(wrapper.text()).toContain("Shared header sets");
    expect(wrapper.text()).toContain("No header sets yet.");
    await byText(wrapper, "New header set")!.trigger("click");
    expect(createHeaderDocument).toHaveBeenCalledOnce();
    expect(docs.value).toHaveLength(1);
    expect(wrapper.text()).toContain("New set");
  });

  it("emits import, export and close from the header buttons", async () => {
    const { controller } = makeController([document_("a")]);
    const wrapper = mountDialog(controller);
    await byText(wrapper, "Import")!.trigger("click");
    await byText(wrapper, "Export")!.trigger("click");
    expect(wrapper.emitted("import")).toHaveLength(1);
    expect(wrapper.emitted("export")).toHaveLength(1);
    // Backdrop click closes.
    await wrapper.find(".fixed").trigger("click");
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("selects a document and renames it", async () => {
    const { controller, renameHeaderDocument } = makeController([document_("a"), document_("b")]);
    const wrapper = mountDialog(controller);
    const second = wrapper.findAll("button").find((button) => button.text().includes("Set b"));
    await second!.trigger("click");
    const nameInput = wrapper.findAll("input")[0]!;
    await nameInput.setValue("Renamed");
    expect(renameHeaderDocument).toHaveBeenCalledWith("b", "Renamed");
  });

  it("changes scope to global and clears repoPath", async () => {
    const { controller, docs } = makeController([document_("a", { repoPath: "/repo" })]);
    const wrapper = mountDialog(controller);
    await wrapper.find("select").setValue("global");
    expect(docs.value[0]).toMatchObject({ scope: "global", repoPath: "" });
    await wrapper.find("select").setValue("repo");
    expect(docs.value[0]!.scope).toBe("repo");
  });

  it("attaches and detaches a header set from the active request", async () => {
    const { controller, activeRequest } = makeController([document_("a")]);
    const wrapper = mountDialog(controller);
    expect(wrapper.text()).toContain("Attach to request");
    await byText(wrapper, "Attach to request")!.trigger("click");
    expect(activeRequest.value!.headerDocumentIds).toEqual(["a"]);
    expect(wrapper.text()).toContain("Attached");
    expect(wrapper.text()).toContain("on");
    await byText(wrapper, "Attached")!.trigger("click");
    expect(activeRequest.value!.headerDocumentIds).toEqual([]);
  });

  it("disables attaching when there is no active request", () => {
    const { controller } = makeController([document_("a")], null);
    const wrapper = mountDialog(controller);
    const attach = byText(wrapper, "Attach to request")!;
    expect((attach.element as HTMLButtonElement).disabled).toBe(true);
  });

  it("deletes a set after confirmation and selects the remaining one", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { controller, docs, deleteHeaderDocument } = makeController([document_("a"), document_("b")]);
    const wrapper = mountDialog(controller);
    await wrapper.find("button[title='Delete set']").trigger("click");
    expect(deleteHeaderDocument).toHaveBeenCalledWith("a");
    expect(docs.value.map((item) => item.id)).toEqual(["b"]);
    expect(wrapper.text()).toContain("Set b");
  });

  it("cancels deletion when confirmation is declined", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const { controller, docs, deleteHeaderDocument } = makeController([document_("a")]);
    const wrapper = mountDialog(controller);
    await wrapper.find("button[title='Delete set']").trigger("click");
    expect(deleteHeaderDocument).not.toHaveBeenCalled();
    expect(docs.value).toHaveLength(1);
  });

  it("updates the description and forwards header table edits", async () => {
    const { controller, docs } = makeController([document_("a")]);
    const wrapper = mountDialog(controller);
    const description = wrapper.find("input[placeholder='Description (optional)']");
    await description.setValue("Shared auth");
    expect(docs.value[0]!.description).toBe("Shared auth");

    const table = wrapper.findComponent({ name: "HttpKeyValueTable" });
    const headers = [{ ...emptyKeyValue(), key: "X", value: "1" }];
    await table.vm.$emit("update:modelValue", headers);
    expect(docs.value[0]!.headers).toEqual(headers);
  });

  it("resets the selected set when reopened", async () => {
    const { controller } = makeController([document_("a"), document_("b")]);
    const wrapper = mountDialog(controller, false);
    await wrapper.setProps({ open: true });
    expect(wrapper.find("input").element).toBeTruthy();
  });
});
