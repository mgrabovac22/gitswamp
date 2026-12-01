import { onMounted, onUnmounted, ref } from "vue";
import {
  GITHUB_AVATARS_EVENT,
  getStoredGithubAvatarsEnabled,
} from "@/shared/config/githubAvatarPreferences";

export function useGithubAvatars() {
  const enabled = ref(getStoredGithubAvatarsEnabled());

  function sync() {
    enabled.value = getStoredGithubAvatarsEnabled();
  }

  onMounted(() => globalThis.addEventListener(GITHUB_AVATARS_EVENT, sync));
  onUnmounted(() => globalThis.removeEventListener(GITHUB_AVATARS_EVENT, sync));

  return enabled;
}
