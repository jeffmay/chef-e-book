import {
  assertDefined,
  createRecipeFolder,
  ensureBookMeta,
  fixedId,
  getRecipes,
  RecipeBookId,
} from "@recipe-book/shared";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../contexts/docContext.ts";
import {
  FAKE_ANSWER,
  FAKE_PAGE,
  stubJustTheRecipe,
} from "../../server/__tests__/fakeJustTheRecipe.ts";
import { flushAsyncEffects } from "../../testUtils.ts";
import { RecipeCreatorPage, type RecipeCreatorPageProps } from "../RecipeCreatorPage.tsx";

// The AI steps have their own tests (ImportModalAi.test.tsx)
vi.mock("../../hooks/useAiServers.ts", () => {
  const none = { servers: [], aiFor: () => undefined };
  return { useAiServers: () => none };
});

let doc: Y.Doc;
let fetchStub: ReturnType<typeof stubJustTheRecipe>;

beforeEach(() => {
  localStorage.clear();
  doc = new Y.Doc();
  ensureBookMeta(doc, { id: fixedId(RecipeBookId, "book"), name: "Family" });
  fetchStub = stubJustTheRecipe();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The page for someone with no server linked: nothing here needs one. */
async function setup(props: Partial<RecipeCreatorPageProps> = {}) {
  const handlers = { onBlank: vi.fn(), onOpenRecipe: vi.fn(), onBack: vi.fn() };
  const view = render(
    <BookDocContext.Provider value={{ doc, whenSynced: Promise.resolve() }}>
      <RecipeCreatorPage {...handlers} {...props} />
    </BookDocContext.Provider>,
  );
  await flushAsyncEffects();
  return { user: userEvent.setup(), ...handlers, ...view };
}

type User = ReturnType<typeof userEvent.setup>;

async function get(user: User, address: string) {
  await user.type(screen.getByLabelText("Address"), address);
  await user.click(screen.getByRole("button", { name: "Get the recipe" }));
}

describe("RecipeCreatorPage", () => {
  it("starts a blank recipe, and goes back", async () => {
    const { user, onBlank, onBack } = await setup();
    await user.click(screen.getByRole("button", { name: "Blank recipe" }));
    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(onBlank).toHaveBeenCalledTimes(1);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("imports the recipe on a page into the chosen folder, and opens it", async () => {
    const folder = createRecipeFolder(doc, "Baking");
    const { user, onOpenRecipe } = await setup({ initialFolderId: folder.id });
    await get(user, FAKE_PAGE);

    expect(
      await screen.findByRole("dialog", { name: "Import from recipes.example.com" }),
    ).toBeInTheDocument();
    expect(getRecipes(doc)).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Import" }));
    await user.click(await screen.findByRole("button", { name: "Open the recipe" }));

    const [recipe] = getRecipes(doc);
    assertDefined(recipe);
    expect(recipe).toMatchObject({
      title: "Banana Bread",
      source_url: FAKE_PAGE,
      parent_folder_id: folder.id,
    });
    expect(onOpenRecipe).toHaveBeenCalledWith(recipe.id);
  });

  it("reads the page when Enter is pressed, adding https:// when it is left out", async () => {
    const { user } = await setup();
    await user.type(screen.getByLabelText("Address"), "recipes.example.com/banana-bread{Enter}");

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("keeps the address when the import is cancelled", async () => {
    const { user } = await setup();
    await get(user, FAKE_PAGE);
    await user.click(await screen.findByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Address")).toHaveValue(FAKE_PAGE);
  });

  it("refuses something that is not a web address without asking for it", async () => {
    const { user } = await setup();
    await get(user, "banana bread");

    expect(screen.getByRole("alert")).toHaveTextContent(/Enter the address/);
    expect(screen.getByLabelText("Address")).toHaveAccessibleDescription(/Enter the address/);
    expect(fetchStub).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText("Address"), "!");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("refuses an address on this machine without asking for it", async () => {
    const { user } = await setup();
    await get(user, "http://127.0.0.1:3001/recipe");

    expect(screen.getByRole("alert")).toHaveTextContent(/Enter the address/);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it("says when the page has no recipe", async () => {
    const { user } = await setup();
    await get(user, "https://example.com/about");

    expect(await screen.findByRole("alert")).toHaveTextContent("No recipe was found on that page.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  describe("while the page is being read", () => {
    /** Answers only when told to, keeping the signal it was given. */
    function slowAnswer() {
      const asked: AbortSignal[] = [];
      let answer: () => void = () => {};
      fetchStub.mockImplementation((_input, init) => {
        assertDefined(init?.signal);
        asked.push(init.signal);
        return new Promise((resolve) => {
          answer = () => resolve(Response.json(FAKE_ANSWER));
        });
      });
      return { asked, answer: () => answer() };
    }

    it("says so, and Stop drops the answer", async () => {
      const slow = slowAnswer();
      const { user } = await setup();
      await get(user, FAKE_PAGE);

      expect(screen.getByRole("status")).toHaveTextContent("Reading the page…");
      expect(screen.getByRole("button", { name: "Get the recipe" })).toBeDisabled();
      await user.click(screen.getByRole("button", { name: "Stop" }));
      expect(slow.asked[0]?.aborted).toBe(true);
      await act(async () => slow.answer());
      await flushAsyncEffects();

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Get the recipe" })).toBeEnabled();
    });

    it("ends the request when the page is left", async () => {
      const slow = slowAnswer();
      const { user, unmount } = await setup();
      await get(user, FAKE_PAGE);
      unmount();

      expect(slow.asked[0]?.aborted).toBe(true);
    });
  });
});
