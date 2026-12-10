import { isEditableTarget } from "@/shared/dom/keyboardTargets";

/**
 * Elements (or their ancestors) with this attribute keep the webview's native
 * context menu, e.g. read-only text people want to copy.
 */
export const NATIVE_CONTEXT_MENU_ATTRIBUTE = "data-native-contextmenu";

function hasSelectedText(): boolean {
  try {
    return (globalThis.getSelection?.()?.toString().trim().length ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Whether the webview's own context menu (Back / Reload / Inspect …) may open
 * for this right-click. Components with a custom menu call preventDefault()
 * first; everywhere else the native menu only makes sense for editing or
 * copying text (issue #9: right-click opened a "Reload" menu on empty UI).
 */
export function allowsNativeContextMenu(event: MouseEvent, options: { allowShiftOverride?: boolean } = {}): boolean {
  if (event.defaultPrevented) return true;
  if (options.allowShiftOverride && event.shiftKey) return true;
  const target = event.target;
  if (isEditableTarget(target)) return true;
  if (target instanceof Element && target.closest(`[${NATIVE_CONTEXT_MENU_ATTRIBUTE}]`)) return true;
  return hasSelectedText();
}

export function suppressDefaultContextMenu(event: MouseEvent, options: { allowShiftOverride?: boolean } = {}): void {
  if (!allowsNativeContextMenu(event, options)) event.preventDefault();
}

/**
 * Installs the guard on the window in the bubbling phase, so per-component
 * handlers run (and prevent the default) first. Shift+right-click keeps the
 * native menu in development builds for "Inspect element".
 */
export function installContextMenuGuard(target: Window = window, options: { allowShiftOverride?: boolean } = {}): () => void {
  const handler = (event: MouseEvent) => suppressDefaultContextMenu(event, options);
  target.addEventListener("contextmenu", handler);
  return () => target.removeEventListener("contextmenu", handler);
}
