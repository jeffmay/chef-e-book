import { fixedId, RecipeFolderId } from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../contexts/docContext.ts";
import { flushAsyncEffects } from "../../testUtils.ts";
import { parentFolderIdOf } from "../newRecipeState.ts";
import RecipesNew from "../recipes.new.tsx";
import RecipesNewBlank from "../recipes.new.blank.tsx";

vi.mock("../../pages/RecipeEditorPage.tsx", () => ({
  RecipeEditor: ({ initialFolderId }: { initialFolderId?: string }) => (
    <p>Blank editor in {initialFolderId ?? "no folder"}</p>
  ),
}));

const FOLDER = fixedId(RecipeFolderId, "baking");

function Where() {
  return <p>At {useLocation().pathname}</p>;
}

async function open(entries: Parameters<typeof createMemoryRouter>[1]) {
  const router = createMemoryRouter(
    [
      { path: "/recipes/new", element: <RecipesNew /> },
      { path: "/recipes/new/blank", element: <RecipesNewBlank /> },
      { path: "*", element: <Where /> },
    ],
    entries,
  );
  render(
    <BookDocContext.Provider value={{ doc: new Y.Doc(), whenSynced: Promise.resolve() }}>
      <RouterProvider router={router} />
    </BookDocContext.Provider>,
  );
  await flushAsyncEffects();
  return userEvent.setup();
}

describe("the new recipe routes", () => {
  it("carry the folder from the creator to the blank editor", async () => {
    const user = await open({
      initialEntries: [{ pathname: "/recipes/new", state: { parentFolderId: FOLDER } }],
    });
    await user.click(screen.getByRole("button", { name: "Blank recipe" }));

    expect(await screen.findByText(`Blank editor in ${FOLDER}`)).toBeInTheDocument();
  });

  it("open the blank editor with no folder when none was chosen", async () => {
    const user = await open({ initialEntries: ["/recipes/new"] });
    await user.click(screen.getByRole("button", { name: "Blank recipe" }));

    expect(await screen.findByText("Blank editor in no folder")).toBeInTheDocument();
  });

  it("go back to the page the creator was opened from", async () => {
    const user = await open({
      initialEntries: [
        { pathname: "/dashboard", key: "one" },
        { pathname: "/recipes/new", key: "two" },
      ],
    });
    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(await screen.findByText("At /dashboard")).toBeInTheDocument();
  });

  it("go back to the recipes when the creator was opened by its address", async () => {
    const user = await open({ initialEntries: [{ pathname: "/recipes/new", key: "default" }] });
    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(await screen.findByText("At /recipes")).toBeInTheDocument();
  });
});

describe("parentFolderIdOf", () => {
  it("reads the folder, and nothing from a state of another shape", () => {
    expect(parentFolderIdOf({ parentFolderId: FOLDER })).toBe(FOLDER);
    for (const state of [null, undefined, "text", {}, { parentFolderId: 3 }]) {
      expect(parentFolderIdOf(state)).toBeUndefined();
    }
  });
});
