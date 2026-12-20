import {
  createRecipe,
  ensureBookMeta,
  fixedId,
  getRecipes,
  type RecipeCandidate,
  RecipeBookId,
  ServerUrl,
  UserId,
} from "@recipe-book/shared";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../../contexts/docContext.ts";
import { UserContext } from "../../../contexts/userContext.ts";
import { fakeUserServer } from "../../../server/__tests__/fakeUserServer.ts";
import { linkedServer, userWithServers } from "../../../server/__tests__/userWithServers.ts";
import { flushAsyncEffects } from "../../../testUtils.ts";
import { ImportModal } from "../ImportModal.tsx";

// The AI steps have their own tests (ImportModalAi.test.tsx)
vi.mock("../../../hooks/useAiServers.ts", () => {
  const none = { servers: [], aiFor: () => undefined };
  return { useAiServers: () => none };
});

const ADA = fixedId(UserId, "ada");
const SERVER = ServerUrl.type.assert("https://main.example.com");
const PAGE = "https://recipes.example.com/banana-bread";
const RECIPE = {
  title: "Banana Bread",
  source_url: PAGE,
  ingredient_lines: [{ raw: "2 cups flour", quantity: 2, unit: "cup", name: "flour" }],
  steps: ["Mix. Bake for 60 minutes."],
  labels: [],
} satisfies RecipeCandidate;

let doc: Y.Doc;

beforeEach(() => {
  localStorage.clear();
  doc = new Y.Doc();
  ensureBookMeta(doc, { id: fixedId(RecipeBookId, "book"), name: "Family" });
});

async function setup(scope: "recipes" | "ingredients" = "recipes") {
  const server = fakeUserServer(SERVER);
  server.state.session = ADA;
  server.pages.set(PAGE, RECIPE);
  render(
    <MemoryRouter>
      <UserContext.Provider value={userWithServers(ADA, [linkedServer(SERVER)], () => server.api)}>
        <BookDocContext.Provider value={{ doc, whenSynced: Promise.resolve() }}>
          <ImportModal scope={scope} onClose={() => {}} />
        </BookDocContext.Provider>
      </UserContext.Provider>
    </MemoryRouter>,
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
