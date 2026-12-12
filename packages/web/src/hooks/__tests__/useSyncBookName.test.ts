import { ensureBookMeta, fixedId, RecipeBookId, setBookName } from "@recipe-book/shared";
import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { flushAsyncEffects } from "../../testUtils.ts";
import { useSyncBookName } from "../useSyncBookName.ts";

const BOOK_ID = fixedId(RecipeBookId, "book-one");

let doc: Y.Doc;
let onNameChange: Mock<(id: RecipeBookId, name: string) => void>;

beforeEach(() => {
  doc = new Y.Doc();
  onNameChange = vi.fn<(id: RecipeBookId, name: string) => void>();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderSync(
  name: string,
  whenSynced: Promise<unknown> = Promise.resolve(),
  options: { strict?: boolean } = {},
) {
  return renderHook(
    ({ bookName }) =>
      useSyncBookName({ doc, whenSynced }, { id: BOOK_ID, name: bookName }, onNameChange),
    { initialProps: { bookName: name }, wrapper: options.strict === true ? StrictMode : undefined },
  );
}

/** Spies on `console.error`, which is where Yjs reports removing a handler it never had. */
function spyOnConsoleError() {
  return vi.spyOn(console, "error").mockImplementation(() => {});
}

describe("useSyncBookName", () => {
  it("does nothing while the document has no name", async () => {
    renderSync("Cached");
    await flushAsyncEffects();
    expect(onNameChange).not.toHaveBeenCalled();
  });

  it("does nothing when the document's name matches the cache", async () => {
    ensureBookMeta(doc, { id: BOOK_ID, name: "Same" });
    renderSync("Same");
    await flushAsyncEffects();
    expect(onNameChange).not.toHaveBeenCalled();
  });

  it("tells the registry when the document's name differs from the cached one", async () => {
    ensureBookMeta(doc, { id: BOOK_ID, name: "From Document" });
    renderSync("Stale Cache");
    await flushAsyncEffects();
    expect(onNameChange).toHaveBeenCalledWith(BOOK_ID, "From Document");
  });

  it("waits for the document to sync before reading it", async () => {
    ensureBookMeta(doc, { id: BOOK_ID, name: "From Document" });
    let finishSync!: () => void;
    const whenSynced = new Promise<void>((resolve) => {
      finishSync = resolve;
    });
    renderSync("Stale Cache", whenSynced);
    await flushAsyncEffects();
    expect(onNameChange).not.toHaveBeenCalled();

    finishSync();
    await flushAsyncEffects();
    expect(onNameChange).toHaveBeenCalledWith(BOOK_ID, "From Document");
  });

  it("follows a rename made later, e.g. on another device or by an undo", async () => {
    ensureBookMeta(doc, { id: BOOK_ID, name: "Original" });
    renderSync("Original");
    await flushAsyncEffects();

    act(() => setBookName(doc, "Renamed Elsewhere"));
    expect(onNameChange).toHaveBeenCalledWith(BOOK_ID, "Renamed Elsewhere");
  });

  it("stops listening once unmounted", async () => {
    ensureBookMeta(doc, { id: BOOK_ID, name: "Original" });
    const { unmount } = renderSync("Original");
    await flushAsyncEffects();
    unmount();

    setBookName(doc, "After Unmount");
    expect(onNameChange).not.toHaveBeenCalled();
  });

  it("unmounts cleanly before the document has synced", async () => {
    const consoleError = spyOnConsoleError();
    ensureBookMeta(doc, { id: BOOK_ID, name: "Original" });
    let finishSync!: () => void;
    const whenSynced = new Promise<void>((resolve) => {
      finishSync = resolve;
    });
    const { unmount } = renderSync("Original", whenSynced);
    unmount();
    expect(consoleError).not.toHaveBeenCalled();

    finishSync();
    await flushAsyncEffects();
    setBookName(doc, "After Unmount");
    expect(onNameChange).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("re-runs under StrictMode without errors and still follows a later rename", async () => {
    const consoleError = spyOnConsoleError();
    ensureBookMeta(doc, { id: BOOK_ID, name: "Original" });
    renderSync("Original", Promise.resolve(), { strict: true });
    await flushAsyncEffects();
    expect(consoleError).not.toHaveBeenCalled();

    act(() => setBookName(doc, "Renamed Elsewhere"));
    expect(onNameChange).toHaveBeenCalledTimes(1);
    expect(onNameChange).toHaveBeenCalledWith(BOOK_ID, "Renamed Elsewhere");
    expect(consoleError).not.toHaveBeenCalled();
  });
});
