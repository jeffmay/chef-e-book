import {
  createRecipe,
  ensureBookMeta,
  fixedId,
  getRecipes,
  RecipeBookId,
} from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../../contexts/docContext.ts";
import {
  FAKE_PAGE as PAGE,
  stubJustTheRecipe,
} from "../../../server/__tests__/fakeJustTheRecipe.ts";
import { flushAsyncEffects } from "../../../testUtils.ts";
import { ImportModal } from "../ImportModal.tsx";

// The AI steps have their own tests (ImportModalAi.test.tsx)
vi.mock("../../../hooks/useAiServers.ts", () => {
  const none = { servers: [], aiFor: () => undefined };
  return { useAiServers: () => none };
});

let doc: Y.Doc;

beforeEach(() => {
  localStorage.clear();
  doc = new Y.Doc();
  ensureBookMeta(doc, { id: fixedId(RecipeBookId, "book"), name: "Family" });
  stubJustTheRecipe();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function setup(scope: "recipes" | "ingredients" = "recipes") {
  render(
    <BookDocContext.Provider value={{ doc, whenSynced: Promise.resolve() }}>
      <ImportModal scope={scope} onClose={() => {}} />
    </BookDocContext.Provider>,
  );
  await flushAsyncEffects();
  return userEvent.setup();
}

const webChoice = () => screen.getByRole("radio", { name: "From a web page (URL)" });

describe("ImportModal — a web page", () => {
  it("imports the recipe on the page, as the page has it", async () => {
    const user = await setup();
    await user.click(webChoice());
    await user.type(screen.getByLabelText("Address"), `${PAGE}{Enter}`);
    await user.click(await screen.findByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Import" }));

    const [recipe] = getRecipes(doc);
    expect(recipe).toMatchObject({ title: "Banana Bread", source_url: PAGE });
    expect(recipe?.versions[0]?.sections.at(-1)?.contents).toMatchObject([
      { kind: "text_block", text: "Mix. Bake for 60 minutes." },
    ]);
  });

  it("offers the usual choices for a recipe the book already has", async () => {
    createRecipe(doc, { title: "Banana Bread", description: "Mine" });
    const user = await setup();
    await user.click(webChoice());
    await user.type(screen.getByLabelText("Address"), `${PAGE}{Enter}`);
    await user.click(await screen.findByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(getRecipes(doc)).toHaveLength(1);
    expect(getRecipes(doc)[0]?.versions.map((v) => v.description)).toEqual([
      "Mine",
      expect.stringContaining("Imported from recipes.example.com"),
    ]);
  });

  it("keeps the address when coming back from the options", async () => {
    const user = await setup();
    await user.click(webChoice());
    await user.type(screen.getByLabelText("Address"), `${PAGE}{Enter}`);
    await user.click(await screen.findByRole("button", { name: "Back" }));

    expect(webChoice()).toBeChecked();
    expect(screen.getByLabelText("Address")).toHaveValue(PAGE);
  });

  it("shows why a page gave no recipe, and stays on the form", async () => {
    const user = await setup();
    await user.click(webChoice());
    await user.type(screen.getByLabelText("Address"), "https://example.com/about{Enter}");

    expect(await screen.findByRole("alert")).toHaveTextContent("No recipe was found on that page.");
    expect(screen.queryByRole("button", { name: "Next" })).not.toBeInTheDocument();
  });

  it("is not offered when importing ingredients", async () => {
    await setup("ingredients");

    expect(screen.getByRole("radio", { name: "From an export file" })).toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "From a web page (URL)" })).not.toBeInTheDocument();
  });
});
