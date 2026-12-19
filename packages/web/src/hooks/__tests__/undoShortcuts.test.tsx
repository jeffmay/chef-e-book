import { describe, expect, it } from "vitest";
import { hasOwnTextHistory, isInsideModal, undoShortcutOf } from "../undoShortcuts.ts";

const NO_MODIFIERS = {
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
} as const;

function element(tag: "textarea" | "button" | "div", html = "") {
  const el = document.createElement(tag);
  el.innerHTML = html;
  document.body.append(el);
  return el;
}

function inputOfType(type: string) {
  const input = document.createElement("input");
  input.type = type;
  document.body.append(input);
  return input;
}

describe("undoShortcutOf", () => {
  it.each([
    ["Ctrl+Z", { key: "z", ctrlKey: true }, "undo"],
    ["⌘Z", { key: "z", metaKey: true }, "undo"],
    ["Ctrl+Shift+Z", { key: "Z", ctrlKey: true, shiftKey: true }, "redo"],
    ["⇧⌘Z", { key: "Z", metaKey: true, shiftKey: true }, "redo"],
    ["Ctrl+Y", { key: "y", ctrlKey: true }, "redo"],
    ["Ctrl+Y with caps lock", { key: "Y", ctrlKey: true }, "redo"],
  ] as const)("reads %s", (_name, keys, expected) => {
    expect(undoShortcutOf({ ...NO_MODIFIERS, ...keys })).toBe(expected);
  });

  it.each([
    ["Z with no modifier", { key: "z" }],
    ["Y with no modifier", { key: "y" }],
    ["⌘Y, which is the browser's history on a Mac", { key: "y", metaKey: true }],
    ["Ctrl+Shift+Y", { key: "y", ctrlKey: true, shiftKey: true }],
    ["Ctrl+⌘+Z", { key: "z", ctrlKey: true, metaKey: true }],
    ["Alt+Ctrl+Z (AltGr)", { key: "z", ctrlKey: true, altKey: true }],
    ["another key", { key: "x", ctrlKey: true }],
  ] as const)("ignores %s", (_name, keys) => {
    expect(undoShortcutOf({ ...NO_MODIFIERS, ...keys })).toBeUndefined();
  });
});

describe("hasOwnTextHistory", () => {
  it.each(["text", "search", "email", "number", "password"])("is true for a %s input", (type) => {
    const input = inputOfType(type);
    expect(hasOwnTextHistory(input)).toBe(true);
  });

  it("is true for a textarea", () => {
    expect(hasOwnTextHistory(element("textarea"))).toBe(true);
  });

  it("is true inside a contenteditable element", () => {
    const host = element("div", '<p><span id="inner">hi</span></p>');
    host.setAttribute("contenteditable", "true");
    expect(hasOwnTextHistory(host.querySelector("#inner"))).toBe(true);
  });

  it.each(["checkbox", "radio", "button", "range"])("is false for a %s input", (type) => {
    const input = inputOfType(type);
    expect(hasOwnTextHistory(input)).toBe(false);
  });

  it("is false for a button, the page and a missing target", () => {
    expect(hasOwnTextHistory(element("button"))).toBe(false);
    expect(hasOwnTextHistory(document.body)).toBe(false);
    expect(hasOwnTextHistory(document)).toBe(false);
    expect(hasOwnTextHistory(null)).toBe(false);
  });
});

describe("isInsideModal", () => {
  it("is true for the dialog and anything in it", () => {
    const dialog = element("div", "<button>Cancel</button>");
    dialog.setAttribute("aria-modal", "true");
    expect(isInsideModal(dialog)).toBe(true);
    expect(isInsideModal(dialog.querySelector("button"))).toBe(true);
  });

  it("is false elsewhere", () => {
    expect(isInsideModal(element("button"))).toBe(false);
    expect(isInsideModal(null)).toBe(false);
  });
});
