import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { enableAutoUnmount, mount } from "@vue/test-utils";
import { defineComponent, h, nextTick } from "vue";
import { useGithubAvatars } from "@/app/preferences/useGithubAvatars";
import {
  GITHUB_AVATARS_STORAGE_KEY,
  storeGithubAvatarsEnabled,
} from "@/shared/config/githubAvatarPreferences";

enableAutoUnmount(afterEach);

beforeEach(() => {
  localStorage.clear();
});

function mountAvatars() {
  let enabled!: ReturnType<typeof useGithubAvatars>;
  const wrapper = mount(defineComponent({
    setup() {
      enabled = useGithubAvatars();
      return () => h("div");
    },
  }));
  return { wrapper, enabled };
}

describe("useGithubAvatars", () => {
  it("starts disabled when nothing is stored", () => {
    expect(mountAvatars().enabled.value).toBe(false);
  });

  it("reads the stored preference on creation", () => {
    localStorage.setItem(GITHUB_AVATARS_STORAGE_KEY, "true");
    expect(mountAvatars().enabled.value).toBe(true);
  });

  it("reacts to preference change events", async () => {
    const { enabled } = mountAvatars();
    storeGithubAvatarsEnabled(true);
    await nextTick();
    expect(enabled.value).toBe(true);

    storeGithubAvatarsEnabled(false);
    await nextTick();
    expect(enabled.value).toBe(false);
  });

  it("stops listening after unmount", async () => {
    const { wrapper, enabled } = mountAvatars();
    wrapper.unmount();
    storeGithubAvatarsEnabled(true);
    await nextTick();
    expect(enabled.value).toBe(false);
  });
});
