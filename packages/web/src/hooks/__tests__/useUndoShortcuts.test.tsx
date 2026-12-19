import { fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BookUndo } from "../../contexts/undoContext.ts";
import { useUndoShortcuts } from "../useUndoShortcuts.ts";

function makeUndo(overrides: Partial<BookUndo> = {}) {
  return {
    undo: vi.fn(),
    redo: vi.fn(),
    stopCapturing: vi.fn(),
    runAsStep: <T,>(fn: () => T) => fn(),
    canUndo: true,
    canRedo: true,
    ...overrides,
  } satisfies BookUndo;
}

function Harness({ undo, children }: { undo: BookUndo; children?: ReactNode }) {
  useUndoShortcuts(undo);
  return <main>{children}</main>;
}

/** Fires a key and says whether the page left it alone (`true`) or took it (`false`). */
function press(target: Element | Document, init: Parameters<typeof fireEvent.keyDown>[1]): boolean {
  return fireEvent.keyDown(target, init);
}

describe("useUndoShortcuts", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("undoes on Ctrl+Z and ⌘Z, and takes the key from the browser", () => {
    const undo = makeUndo();
    render(<Harness undo={undo} />);
    expect(press(document.body, { key: "z", ctrlKey: true })).toBe(false);
    expect(press(document.body, { key: "z", metaKey: true })).toBe(false);
    expect(undo.undo).toHaveBeenCalledTimes(2);
    expect(undo.redo).not.toHaveBeenCalled();
  });

  it("redoes on Ctrl+Shift+Z, ⇧⌘Z and Ctrl+Y", () => {
    const undo = makeUndo();
    render(<Harness undo={undo} />);
    press(document.body, { key: "Z", ctrlKey: true, shiftKey: true });
    press(document.body, { key: "Z", metaKey: true, shiftKey: true });
    press(document.body, { key: "y", ctrlKey: true });
    expect(undo.redo).toHaveBeenCalledTimes(3);
    expect(undo.undo).not.toHaveBeenCalled();
  });

  it("leaves Undo to the browser when there is nothing to undo", () => {
    const undo = makeUndo({ canUndo: false });
    render(<Harness undo={undo} />);
    expect(press(document.body, { key: "z", ctrlKey: true })).toBe(true);
    expect(undo.undo).not.toHaveBeenCalled();
  });

  it("leaves Redo to the browser when there is nothing to redo, but still undoes", () => {
    const undo = makeUndo({ canRedo: false });
    render(<Harness undo={undo} />);
    expect(press(document.body, { key: "y", ctrlKey: true })).toBe(true);
    expect(press(document.body, { key: "z", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(undo.redo).not.toHaveBeenCalled();
    press(document.body, { key: "z", ctrlKey: true });
    expect(undo.undo).toHaveBeenCalledTimes(1);
  });

  it("leaves typing in a text field to the browser's own undo", () => {
    const undo = makeUndo();
    const { getByLabelText } = render(
      <Harness undo={undo}>
        <input id="shortcut-test-name" aria-label="Name" />
        <textarea id="shortcut-test-notes" aria-label="Notes" />
      </Harness>,
    );
    expect(press(getByLabelText("Name"), { key: "z", ctrlKey: true })).toBe(true);
    expect(press(getByLabelText("Notes"), { key: "z", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(undo.undo).not.toHaveBeenCalled();
    expect(undo.redo).not.toHaveBeenCalled();
  });

  it("still works while a checkbox or a button has the focus", () => {
    const undo = makeUndo();
    const { getByLabelText, getByRole } = render(
      <Harness undo={undo}>
        <input id="shortcut-test-check" type="checkbox" aria-label="Pick" />
        <button>Go</button>
      </Harness>,
    );
    press(getByLabelText("Pick"), { key: "z", ctrlKey: true });
    press(getByRole("button", { name: "Go" }), { key: "y", ctrlKey: true });
    expect(undo.undo).toHaveBeenCalledTimes(1);
    expect(undo.redo).toHaveBeenCalledTimes(1);
  });

  it("waits while a modal is open", () => {
    const undo = makeUndo();
    const { getByRole } = render(
      <Harness undo={undo}>
        <div role="dialog" aria-modal="true">
          <button>Cancel</button>
        </div>
      </Harness>,
    );
    expect(press(getByRole("button", { name: "Cancel" }), { key: "z", ctrlKey: true })).toBe(true);
    expect(undo.undo).not.toHaveBeenCalled();
  });

  it("waits while a modal is open even if the focus has fallen to the page", () => {
    const undo = makeUndo();
    render(
      <Harness undo={undo}>
        <div role="dialog" aria-modal="true" />
      </Harness>,
    );
    expect(press(document.body, { key: "z", ctrlKey: true })).toBe(true);
    expect(press(document.body, { key: "y", ctrlKey: true })).toBe(true);
    expect(undo.undo).not.toHaveBeenCalled();
    expect(undo.redo).not.toHaveBeenCalled();
  });

  it("ignores a key something else already handled", () => {
    const undo = makeUndo();
    const { getByRole } = render(
      <Harness undo={undo}>
        <button
          onKeyDown={(event) => {
            event.preventDefault();
          }}
        >
          Mine
        </button>
      </Harness>,
    );
    press(getByRole("button", { name: "Mine" }), { key: "z", ctrlKey: true });
    expect(undo.undo).not.toHaveBeenCalled();
  });

  it("ignores other keys and Alt combinations", () => {
    const undo = makeUndo();
    render(<Harness undo={undo} />);
    press(document.body, { key: "z" });
    press(document.body, { key: "x", ctrlKey: true });
    press(document.body, { key: "z", ctrlKey: true, altKey: true });
    expect(undo.undo).not.toHaveBeenCalled();
    expect(undo.redo).not.toHaveBeenCalled();
  });

  it("uses the latest undo state, and stops listening once unmounted", () => {
    const first = makeUndo({ canUndo: false });
    const { rerender, unmount } = render(<Harness undo={first} />);
    press(document.body, { key: "z", ctrlKey: true });
    expect(first.undo).not.toHaveBeenCalled();

    const second = makeUndo();
    rerender(<Harness undo={second} />);
    press(document.body, { key: "z", ctrlKey: true });
    expect(second.undo).toHaveBeenCalledTimes(1);
    expect(first.undo).not.toHaveBeenCalled();

    unmount();
    press(document.body, { key: "z", ctrlKey: true });
    expect(second.undo).toHaveBeenCalledTimes(1);
  });
});
