import { afterEach, describe, expect, it } from "vitest";
import {
  NATIVE_CONTEXT_MENU_ATTRIBUTE,
  allowsNativeContextMenu,
  installContextMenuGuard,
} from "@/app/contextMenuGuard";

function rightClick(target: Element, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

let uninstall: (() => void) | null = null;

afterEach(() => {
  uninstall?.();
  uninstall = null;
  document.body.innerHTML = "";
  globalThis.getSelection?.()?.removeAllRanges();
});

describe("context menu guard (issue #9)", () => {
  it("blocks the webview's Reload/Back menu on plain UI", () => {
    uninstall = installContextMenuGuard(window);
    document.body.innerHTML = '<div id="panel"><span id="label">Branches</span></div>';
    expect(rightClick(document.getElementById("label")!).defaultPrevented).toBe(true);
  });

  it("keeps the native menu for inputs, text areas and editable content", () => {
    uninstall = installContextMenuGuard(window);
    document.body.innerHTML = '<input id="input" /><textarea id="area"></textarea><div id="editor" contenteditable="true"></div>';
    expect(rightClick(document.getElementById("input")!).defaultPrevented).toBe(false);
    expect(rightClick(document.getElementById("area")!).defaultPrevented).toBe(false);
    expect(rightClick(document.getElementById("editor")!).defaultPrevented).toBe(false);
  });

  it("keeps the native menu inside opted-in areas and when text is selected", () => {
    uninstall = installContextMenuGuard(window);
    document.body.innerHTML = `<pre ${NATIVE_CONTEXT_MENU_ATTRIBUTE}><code id="code">git log</code></pre><p id="text">Copy me</p>`;
    expect(rightClick(document.getElementById("code")!).defaultPrevented).toBe(false);

    const text = document.getElementById("text")!;
    const range = document.createRange();
    range.selectNodeContents(text);
    globalThis.getSelection()!.addRange(range);
    expect(rightClick(text).defaultPrevented).toBe(false);
  });

  it("lets components with their own menu handle the event first", () => {
    uninstall = installContextMenuGuard(window);
    document.body.innerHTML = '<div id="row"></div>';
    const row = document.getElementById("row")!;
    let handled = false;
    row.addEventListener("contextmenu", event => {
      handled = true;
      event.preventDefault();
    });
    const event = rightClick(row);
    expect(handled).toBe(true);
    expect(event.defaultPrevented).toBe(true);
    expect(allowsNativeContextMenu(event)).toBe(true);
  });

  it("allows Shift+right-click only when the development override is on", () => {
    document.body.innerHTML = '<div id="panel"></div>';
    const panel = document.getElementById("panel")!;
    uninstall = installContextMenuGuard(window, { allowShiftOverride: true });
    expect(rightClick(panel, { shiftKey: true }).defaultPrevented).toBe(false);
    expect(rightClick(panel).defaultPrevented).toBe(true);
    uninstall();

    uninstall = installContextMenuGuard(window);
    expect(rightClick(panel, { shiftKey: true }).defaultPrevented).toBe(true);
  });

  it("stops guarding once removed", () => {
    const remove = installContextMenuGuard(window);
    remove();
    document.body.innerHTML = '<div id="panel"></div>';
    expect(rightClick(document.getElementById("panel")!).defaultPrevented).toBe(false);
  });
});
