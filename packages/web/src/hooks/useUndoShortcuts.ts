import { useEffect } from "react";
import type { ReadonlyDeep } from "type-fest";
import type { BookUndo } from "../contexts/undoContext.ts";
import { hasOwnTextHistory, isInsideModal, undoShortcutOf } from "./undoShortcuts.ts";

/**
 * Binds the keyboard shortcuts for the book's history (see `undoShortcutOf`) on the whole page.
 *
 * A shortcut does nothing — and is left to the browser — when the key was already handled, when the
 * focus is in a text field (which has its own undo), inside a modal, or when there is nothing to
 * undo or redo. The page's own button states drive that last check, so a shortcut and its button
 * can never disagree.
 */
export function useUndoShortcuts(undo: ReadonlyDeep<BookUndo>): void {
  const { undo: runUndo, redo: runRedo, canUndo, canRedo } = undo;
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) {
        return;
      }
      const shortcut = undoShortcutOf(event);
      if (shortcut === undefined) {
        return;
      }
      if (hasOwnTextHistory(event.target) || isInsideModal(event.target)) {
        return;
      }
      if (shortcut === "undo" ? !canUndo : !canRedo) {
        return;
      }
      event.preventDefault();
      if (shortcut === "undo") {
        runUndo();
      } else {
        runRedo();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [runUndo, runRedo, canUndo, canRedo]);
}
