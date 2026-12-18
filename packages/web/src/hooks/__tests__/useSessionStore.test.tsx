import { fixedId, getSession, RecipeId, RecipeVersionId, UserId } from "@recipe-book/shared";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../contexts/docContext.ts";
import { flushAsyncEffects } from "../../testUtils.ts";
import { useSessionStore } from "../useSessionStore.ts";

const ADA = fixedId(UserId, "ada");
let mockUserId: UserId | undefined;

vi.mock("../useSessionUserId.ts", () => ({ useSessionUserId: () => mockUserId }));

const RECIPE = fixedId(RecipeId, "recipe");
const VERSION = fixedId(RecipeVersionId, "version");

let doc: Y.Doc;

beforeEach(() => {
  doc = new Y.Doc();
  mockUserId = undefined;
});

async function renderStore() {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      BookDocContext.Provider,
      { value: { doc, whenSynced: Promise.resolve() } },
      children,
    );
  const view = renderHook(() => useSessionStore(), { wrapper });
  await flushAsyncEffects();
  return view;
}

describe("useSessionStore", () => {
  it("starts a session for the user using the device", async () => {
    mockUserId = ADA;
    const { result } = await renderStore();

    const session = result.current.start(RECIPE, VERSION);

    expect(session.user_id).toBe(ADA);
    expect(getSession(doc, session.id)).toMatchObject({ user_id: ADA });
  });

  it("starts a session with no user outside a signed-in shell", async () => {
    const { result } = await renderStore();

    expect(result.current.start(RECIPE, VERSION)).not.toHaveProperty("user_id");
  });
});
