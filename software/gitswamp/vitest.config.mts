import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

const core = [
  "src/app/refresh/RepositoryRefreshCoordinator.ts",
  "src/domain/git/composables/gitStatusActions.ts",
  "src/domain/git/composables/gitStatusOptimisticUpdates.ts",
  "src/features/repository/HistoryPatchDialog.vue",
  "src/features/repository/remote/branchOptions.ts",
  "src/features/repository/tabs/useRepositoryTabs.ts",
  "src/features/repository/workflow/branchWorkflow.ts",
  "src/features/toolbox/diffTool.ts",
  "src/shared/config/code-view/syntaxQueue.ts",
  "src/shared/config/diffViewCache.ts",
  "src/shared/notifications/destructiveScheduler.ts",
  "src/shared/notifications/useRepositoryOperationNotice.ts",
  "src/view/repository/RepositoryActionDialogs.vue",
];

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: ["tests/frontend/**/*.spec.{ts,mjs}"],
    environment: "happy-dom",
    coverage: {
      provider: "istanbul",
      all: true,
      include: ["src/**/*.{ts,vue}"],
      exclude: ["src/**/*.d.ts"],
      reporter: process.env.GITSWAMP_COVERAGE_COMPACT === "1"
        ? ["text-summary", "json-summary"]
        : ["text-summary", "html", "json-summary"],
      thresholds: {
        ...(process.env.GITSWAMP_COVERAGE_GLOBAL === "1" ? { lines: 80 } : {}),
        ...Object.fromEntries(core.map(file => [file, { lines: 80, branches: 80 }])),
      },
    },
  },
});
