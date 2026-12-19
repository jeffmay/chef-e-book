import type { ReadonlyDeep } from "type-fest";

/** What a key press asks of the book's history. */
export type UndoShortcut = "undo" | "redo";

/** The parts of a `KeyboardEvent` that decide a shortcut, so tests need no real event. */
export type ShortcutKeys = ReadonlyDeep<{
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}>;

/**
 * Which history action a key press asks for, if any:
 *
 * - Undo: ⌘Z or Ctrl+Z.
 * - Redo: ⇧⌘Z or Ctrl+Shift+Z, and Ctrl+Y (the Windows and Linux habit; ⌘Y is the browser's history
 *   on a Mac, so it is left alone).
 *
 * Exactly one of ⌘ and Ctrl must be down, and Alt must not be (Alt+Ctrl is AltGr on some keyboards).
 */
export function undoShortcutOf(keys: ShortcutKeys): UndoShortcut | undefined {
  if (keys.altKey || keys.ctrlKey === keys.metaKey) {
    return undefined;
  }
  const key = keys.key.toLowerCase();
  if (key === "z") {
    return keys.shiftKey ? "redo" : "undo";
  }
  if (key === "y" && keys.ctrlKey && !keys.shiftKey) {
    return "redo";
  }
  return undefined;
}

/** Input types that take typed text, and so have an undo history of their own. */
const TEXT_INPUT_TYPES = new Set([
  "text",
  "search",
  "email",
  "url",
  "tel",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

/**
 * Whether the browser already undoes typing here. In a text field ⌘Z means "undo what I typed", so
 * the book's history must leave it alone; on a checkbox, a button or the page itself it means
 * nothing, so the book's history can have it.
 */
export function hasOwnTextHistory(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  if (target instanceof HTMLTextAreaElement) {
    return true;
  }
  if (target instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has(target.type);
  }
  return target.closest('[contenteditable=""], [contenteditable="true"]') !== null;
}

/**
 * Whether a modal is open. Undo behind a dialog would change the book out from under it (an import
 * preview, a delete confirmation), so the shortcut waits until it is closed. The page is asked, not
 * the event's target: focus can fall to the body while a modal is still up, for example when the
 * focused button becomes disabled.
 */
export function isModalOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}
