import { describe, expect, it } from "vitest";
import {
  EXTRA_VIEW_SHORTCUTS,
  KEYBOARD_SHORTCUT_GROUPS,
  extraViewShortcut,
  isBranchWorkflowShortcut,
} from "@/features/shell/keyboardShortcuts";

function event(init: Partial<KeyboardEvent>): KeyboardEvent {
  return { altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, code: "", ...init } as KeyboardEvent;
}

describe("keyboardShortcuts", () => {
  it("exposes unique groups and shortcut ids", () => {
    const groupIds = KEYBOARD_SHORTCUT_GROUPS.map((group) => group.id);
    expect(new Set(groupIds).size).toBe(groupIds.length);
    for (const group of KEYBOARD_SHORTCUT_GROUPS) {
      expect(group.label.length).toBeGreaterThan(0);
      expect(group.shortcuts.length).toBeGreaterThan(0);
      for (const shortcut of group.shortcuts) {
        expect(shortcut.id.length).toBeGreaterThan(0);
        expect(shortcut.label.length).toBeGreaterThan(0);
        expect(shortcut.keys.length).toBeGreaterThan(0);
      }
    }
    const allIds = KEYBOARD_SHORTCUT_GROUPS.flatMap((group) => group.shortcuts.map((shortcut) => shortcut.id));
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("defines the extra view shortcuts", () => {
    expect(EXTRA_VIEW_SHORTCUTS["branch-workspace"]).toEqual({ keys: "Alt+Shift+1", code: "Digit1" });
    expect(EXTRA_VIEW_SHORTCUTS.lfs).toEqual({ keys: "Alt+Shift+2", code: "Digit2" });
  });

  it("resolves extra view shortcuts only with alt and shift", () => {
    expect(extraViewShortcut(event({ altKey: true, shiftKey: true, code: "Digit1" }))).toBe("branch-workspace");
    expect(extraViewShortcut(event({ altKey: true, shiftKey: true, code: "Digit2" }))).toBe("lfs");
    expect(extraViewShortcut(event({ altKey: true, shiftKey: true, code: "Digit3" }))).toBeUndefined();
    expect(extraViewShortcut(event({ altKey: true, code: "Digit1" }))).toBeUndefined();
    expect(extraViewShortcut(event({ shiftKey: true, code: "Digit1" }))).toBeUndefined();
    expect(extraViewShortcut(event({ altKey: true, shiftKey: true, ctrlKey: true, code: "Digit1" }))).toBeUndefined();
    expect(extraViewShortcut(event({ altKey: true, shiftKey: true, metaKey: true, code: "Digit1" }))).toBeUndefined();
  });

  it("detects the branch workflow shortcut", () => {
    expect(isBranchWorkflowShortcut(event({ ctrlKey: true, altKey: true, code: "KeyB" }))).toBe(true);
    expect(isBranchWorkflowShortcut(event({ metaKey: true, altKey: true, code: "KeyB" }))).toBe(true);
    expect(isBranchWorkflowShortcut(event({ altKey: true, code: "KeyB" }))).toBe(false);
    expect(isBranchWorkflowShortcut(event({ ctrlKey: true, altKey: true, shiftKey: true, code: "KeyB" }))).toBe(false);
    expect(isBranchWorkflowShortcut(event({ ctrlKey: true, altKey: true, code: "KeyC" }))).toBe(false);
  });
});
