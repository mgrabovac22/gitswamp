import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUG_AUTOPSY_EVENT,
  BUG_AUTOPSY_STORAGE_KEY,
  getStoredBugAutopsyEnabled,
  storeBugAutopsyEnabled,
} from "@/shared/config/bugAutopsyPreferences";
import {
  IDENTITY_GUARD_EVENT,
  IDENTITY_GUARD_STORAGE_KEY,
  getStoredIdentityGuardEnabled,
  storeIdentityGuardEnabled,
} from "@/shared/config/identityGuardPreferences";
import {
  ALLOW_EMPTY_COMMIT_EVENT,
  ALLOW_EMPTY_COMMIT_STORAGE_KEY,
  getStoredAllowEmptyCommit,
  storeAllowEmptyCommit,
} from "@/shared/config/emptyCommitPreferences";
import {
  SMART_GITIGNORE_WIZARD_EVENT,
  SMART_GITIGNORE_WIZARD_STORAGE_KEY,
  getStoredSmartGitignoreWizardEnabled,
  storeSmartGitignoreWizardEnabled,
} from "@/shared/config/gitignoreWizardPreferences";
import {
  SECRET_DETECTOR_EVENT,
  secretDetectorEnabled,
  storeSecretDetectorEnabled,
} from "@/shared/config/secretDetectorPreferences";
import {
  BACKGROUND_MAINTENANCE_EVENT,
  BACKGROUND_MAINTENANCE_STORAGE_KEY,
  DEFAULT_BACKGROUND_MAINTENANCE_SETTINGS,
  getStoredBackgroundMaintenanceSettings,
  hasBackgroundMaintenanceEnabled,
  storeBackgroundMaintenanceSettings,
  updateBackgroundMaintenanceSettings,
} from "@/shared/config/backgroundMaintenancePreferences";
import {
  COMMIT_ANALYZER_SETTINGS_EVENT,
  COMMIT_ANALYZER_SETTINGS_STORAGE_KEY,
  getStoredCommitAnalyzerSettings,
  storeCommitAnalyzerSettings,
  updateCommitAnalyzerSettings,
} from "@/shared/config/commitAnalyzerPreferences";
import { DEFAULT_COMMIT_ANALYZER_SETTINGS } from "@/domain/analyzer/commitAnalyzerTypes";

function listenFor(event: string) {
  const handler = vi.fn();
  globalThis.addEventListener(event, handler as EventListener);
  return {
    handler,
    dispose: () => globalThis.removeEventListener(event, handler as EventListener),
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe("boolean preference toggles", () => {
  it("defaults bug autopsy to disabled and persists toggles with events", () => {
    expect(getStoredBugAutopsyEnabled()).toBe(false);
    const listener = listenFor(BUG_AUTOPSY_EVENT);
    storeBugAutopsyEnabled(true);
    expect(localStorage.getItem(BUG_AUTOPSY_STORAGE_KEY)).toBe("true");
    expect(getStoredBugAutopsyEnabled()).toBe(true);
    expect(listener.handler).toHaveBeenCalledTimes(1);
    expect((listener.handler.mock.calls[0]![0] as CustomEvent).detail).toBe(true);

    storeBugAutopsyEnabled(false);
    expect(getStoredBugAutopsyEnabled()).toBe(false);
    expect((listener.handler.mock.calls[1]![0] as CustomEvent).detail).toBe(false);
    listener.dispose();
  });

  it("defaults identity guard to disabled and persists toggles", () => {
    expect(getStoredIdentityGuardEnabled()).toBe(false);
    const listener = listenFor(IDENTITY_GUARD_EVENT);
    storeIdentityGuardEnabled(true);
    expect(localStorage.getItem(IDENTITY_GUARD_STORAGE_KEY)).toBe("true");
    expect(getStoredIdentityGuardEnabled()).toBe(true);
    expect((listener.handler.mock.calls[0]![0] as CustomEvent).detail).toBe(true);
    listener.dispose();
  });

  it("defaults empty commit to disabled", () => {
    expect(getStoredAllowEmptyCommit()).toBe(false);
    const listener = listenFor(ALLOW_EMPTY_COMMIT_EVENT);
    storeAllowEmptyCommit(true);
    expect(localStorage.getItem(ALLOW_EMPTY_COMMIT_STORAGE_KEY)).toBe("true");
    expect(getStoredAllowEmptyCommit()).toBe(true);
    expect((listener.handler.mock.calls[0]![0] as CustomEvent).detail).toBe(true);
    listener.dispose();
  });

  it("defaults the smart gitignore wizard to enabled", () => {
    expect(getStoredSmartGitignoreWizardEnabled()).toBe(true);
    const listener = listenFor(SMART_GITIGNORE_WIZARD_EVENT);
    storeSmartGitignoreWizardEnabled(false);
    expect(localStorage.getItem(SMART_GITIGNORE_WIZARD_STORAGE_KEY)).toBe("false");
    expect(getStoredSmartGitignoreWizardEnabled()).toBe(false);
    expect((listener.handler.mock.calls[0]![0] as CustomEvent).detail).toBe(false);

    storeSmartGitignoreWizardEnabled(true);
    expect(getStoredSmartGitignoreWizardEnabled()).toBe(true);
    listener.dispose();
  });

  it("defaults the secret detector to disabled", () => {
    expect(secretDetectorEnabled()).toBe(false);
    const listener = listenFor(SECRET_DETECTOR_EVENT);
    storeSecretDetectorEnabled(true);
    expect(secretDetectorEnabled()).toBe(true);
    expect(localStorage.getItem("gitswamp-secret-detector-enabled")).toBe("true");
    expect((listener.handler.mock.calls[0]![0] as CustomEvent).detail).toBe(true);
    listener.dispose();
  });
});

describe("background maintenance settings", () => {
  it("returns defaults when nothing is stored", () => {
    expect(getStoredBackgroundMaintenanceSettings()).toEqual(DEFAULT_BACKGROUND_MAINTENANCE_SETTINGS);
  });

  it("falls back to defaults for malformed storage", () => {
    localStorage.setItem(BACKGROUND_MAINTENANCE_STORAGE_KEY, "{not json");
    expect(getStoredBackgroundMaintenanceSettings()).toEqual(DEFAULT_BACKGROUND_MAINTENANCE_SETTINGS);
  });

  it("sanitizes booleans and clamps numbers", () => {
    localStorage.setItem(BACKGROUND_MAINTENANCE_STORAGE_KEY, JSON.stringify({
      healthRefreshEnabled: true,
      remoteHygieneEnabled: "yes",
      intervalMinutes: 1000,
      largeChangeThreshold: -5,
    }));
    const settings = getStoredBackgroundMaintenanceSettings();
    expect(settings.healthRefreshEnabled).toBe(true);
    expect(settings.remoteHygieneEnabled).toBe(false);
    expect(settings.intervalMinutes).toBe(60);
    expect(settings.largeChangeThreshold).toBe(8);
  });

  it("sanitizes non-finite numbers and rounds values", () => {
    const stored = storeBackgroundMaintenanceSettings({
      ...DEFAULT_BACKGROUND_MAINTENANCE_SETTINGS,
      intervalMinutes: Number.NaN,
      largeChangeThreshold: 100.6,
    });
    expect(stored.intervalMinutes).toBe(10);
    expect(stored.largeChangeThreshold).toBe(101);
  });

  it("tracks whether any maintenance feature is enabled", () => {
    expect(hasBackgroundMaintenanceEnabled(DEFAULT_BACKGROUND_MAINTENANCE_SETTINGS)).toBe(false);
    expect(hasBackgroundMaintenanceEnabled({
      ...DEFAULT_BACKGROUND_MAINTENANCE_SETTINGS,
      conflictReminderEnabled: true,
    })).toBe(true);
  });

  it("updates settings partially and emits events", () => {
    const listener = listenFor(BACKGROUND_MAINTENANCE_EVENT);
    const next = updateBackgroundMaintenanceSettings({ focusSyncEnabled: true });
    expect(next.focusSyncEnabled).toBe(true);
    expect(getStoredBackgroundMaintenanceSettings().focusSyncEnabled).toBe(true);
    expect((listener.handler.mock.calls[0]![0] as CustomEvent).detail).toMatchObject({ focusSyncEnabled: true });
    listener.dispose();
  });
});

describe("commit analyzer settings", () => {
  it("returns defaults when nothing is stored or the data is malformed", () => {
    expect(getStoredCommitAnalyzerSettings()).toEqual(DEFAULT_COMMIT_ANALYZER_SETTINGS);
    localStorage.setItem(COMMIT_ANALYZER_SETTINGS_STORAGE_KEY, "not-json");
    expect(getStoredCommitAnalyzerSettings()).toEqual(DEFAULT_COMMIT_ANALYZER_SETTINGS);
  });

  it("sanitizes severity, lists and numeric values", () => {
    localStorage.setItem(COMMIT_ANALYZER_SETTINGS_STORAGE_KEY, JSON.stringify({
      enabled: false,
      severityThreshold: "nonsense",
      disabledRules: ["  ", "rule-a", "rule-a", "rule-b"],
      customVagueWords: ["", "update", "Update"],
      maxDiffLinesForDescWarning: Number.NaN,
    }));
    const settings = getStoredCommitAnalyzerSettings();
    expect(settings.enabled).toBe(false);
    expect(settings.showScore).toBe(DEFAULT_COMMIT_ANALYZER_SETTINGS.showScore);
    expect(settings.severityThreshold).toBe(DEFAULT_COMMIT_ANALYZER_SETTINGS.severityThreshold);
    expect(settings.disabledRules).toEqual(["rule-a", "rule-b"]);
    expect(settings.customVagueWords).toEqual(["update", "Update"]);
    expect(settings.maxDiffLinesForDescWarning).toBe(DEFAULT_COMMIT_ANALYZER_SETTINGS.maxDiffLinesForDescWarning);
  });

  it("keeps valid severities and rounds max diff lines", () => {
    storeCommitAnalyzerSettings({
      ...DEFAULT_COMMIT_ANALYZER_SETTINGS,
      severityThreshold: "error",
      maxDiffLinesForDescWarning: 12.7,
    });
    const stored = getStoredCommitAnalyzerSettings();
    expect(stored.severityThreshold).toBe("error");
    expect(stored.maxDiffLinesForDescWarning).toBe(13);
  });

  it("caps custom vague words and emits update events", () => {
    const listener = listenFor(COMMIT_ANALYZER_SETTINGS_EVENT);
    const words = Array.from({ length: 70 }, (_, index) => `word-${index}`);
    const next = updateCommitAnalyzerSettings({ customVagueWords: words });
    expect(next.customVagueWords).toHaveLength(60);
    expect(next.customVagueWords[0]).toBe("word-0");
    expect((listener.handler.mock.calls[0]![0] as CustomEvent).detail).toMatchObject({
      customVagueWords: next.customVagueWords,
    });
    listener.dispose();
  });
});
