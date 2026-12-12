import {
  addIngredient,
  AI_SKIPPED_NOTE,
  type AiStatusResponse,
  createBookUndoManager,
  createRecipe,
  ensureBookMeta,
  exportIngredients,
  exportRecipes,
  fixedId,
  getIngredients,
  getLabels,
  getRecipes,
  type Ingredient,
  IngredientId,
  type OrganizeIngredientsResponse,
  RecipeBookId,
  runAsUndoStep,
  SectionItemId,
  serializeRecipeBookExport,
} from "@recipe-book/shared";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookDocContext } from "../../../contexts/docContext.ts";
import { BookUndoContext, type BookUndo } from "../../../contexts/undoContext.ts";
import type { ServerResult } from "../../../server/serverAiClient.ts";
import { flushAsyncEffects } from "../../../testUtils.ts";

const client = vi.hoisted(() => ({
  fetchAiStatus: vi.fn<() => Promise<AiStatusResponse>>(),
  organizeIngredients: vi.fn(),
  interpretInstructions: vi.fn(),
}));
vi.mock("../../../server/serverAiClient.ts", () => client);
vi.mock("../../../config.ts", () => ({ SERVER_URL: "http://server.test" }));
vi.mock("../../../storage/bookSource.ts", () => ({ loadBookSource: vi.fn() }));

const { ImportModal } = await import("../ImportModal.tsx");

type OrganizeResult = ServerResult<OrganizeIngredientsResponse>;

const CHEESE_ID = fixedId(IngredientId, "cheese");
const CHEDDAR_ID = fixedId(IngredientId, "cheddar");
const CREAM_ID = fixedId(IngredientId, "cream-cheese");

function ingredient(id: IngredientId, name: string): Ingredient {
  return {
    kind: "ingredient",
    id,
    name,
    default_measurement_value: { value: { numerator: 1, denominator: 1 }, unit: "cup" },
    labels: new Set(),
  };
}

/** A file with two cheeses, imported into a book that has "Cheese". */
function cheeseFile(): File {
  const source = new Y.Doc();
  addIngredient(source, ingredient(CHEDDAR_ID, "Cheddar Cheese"));
  addIngredient(source, ingredient(CREAM_ID, "Cream Cheese"));
  return new File([serializeRecipeBookExport(exportIngredients(source, "all"))], "cheese.json", {
    type: "application/json",
  });
}

const under = (child: IngredientId) => ({
  item_id: child,
  decision: "existing" as const,
  parent_id: CHEESE_ID,
});

const BOTH: OrganizeResult = {
  ok: true,
  value: { suggestions: [under(CHEDDAR_ID), under(CREAM_ID)] },
};

const BLOCK_ID = fixedId(SectionItemId, "block");

const STEPS = {
  ok: true,
  value: {
    blocks: [
      {
        id: BLOCK_ID,
        steps: [
          { instruction: "Grate", description: "Grate the cheese.", ingredient_ids: [] },
          {
            instruction: "Bake",
            description: "Bake for 10 minutes.",
            ingredient_ids: [],
            duration_seconds: 600,
          },
        ],
      },
    ],
  },
};

function recipeFile(): File {
  const source = new Y.Doc();
  const recipe = createRecipe(source, {
    title: "Toast",
    description: "v1",
    sections: [
      {
        kind: "section",
        id: fixedId(SectionItemId, "method"),
        contents: [
          { kind: "text_block", id: BLOCK_ID, text: "Grate the cheese. Bake for 10 minutes." },
        ],
      },
    ],
  });
  return new File([serializeRecipeBookExport(exportRecipes(source, [recipe.id]))], "toast.json", {
    type: "application/json",
  });
}

let doc: Y.Doc;
let undoManager: ReturnType<typeof createBookUndoManager>;

beforeEach(() => {
  localStorage.clear();
  doc = new Y.Doc();
  ensureBookMeta(doc, { id: fixedId(RecipeBookId, "active-book"), name: "Active" });
  addIngredient(doc, ingredient(CHEESE_ID, "Cheese"));
  undoManager = createBookUndoManager(doc);
  client.fetchAiStatus.mockReset().mockResolvedValue({ available: true, engine: "ollama" });
  client.organizeIngredients.mockReset().mockResolvedValue(BOTH);
  client.interpretInstructions.mockReset().mockResolvedValue(STEPS);
});

afterEach(() => {
  undoManager.destroy();
});

async function renderModal(
  scope: "recipes" | "ingredients" = "ingredients",
  onClose: () => void = () => {},
) {
  const undo: BookUndo = {
    undo: () => undoManager.undo(),
    redo: () => undoManager.redo(),
    stopCapturing: () => undoManager.stopCapturing(),
    runAsStep: (fn) => runAsUndoStep(undoManager, doc, fn),
    canUndo: true,
    canRedo: false,
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <BookDocContext.Provider value={{ doc, whenSynced: Promise.resolve() }}>
      <BookUndoContext.Provider value={undo}>{children}</BookUndoContext.Provider>
    </BookDocContext.Provider>
  );
  render(<ImportModal scope={scope} onClose={onClose} />, { wrapper });
  await flushAsyncEffects();
  return userEvent.setup();
}

type User = ReturnType<typeof userEvent.setup>;

async function toOptions(user: User, file: File = cheeseFile()) {
  await user.upload(screen.getByLabelText("Export file"), file);
  await screen.findByRole("group", { name: "Server AI" });
}

async function organize(user: User, file?: File) {
  await toOptions(user, file);
  await user.click(screen.getByRole("checkbox", { name: "Use server AI" }));
  await user.click(screen.getByRole("checkbox", { name: "Organize ingredients" }));
  await user.click(screen.getByRole("button", { name: "Next" }));
}

const parentOf = (name: string) => {
  const all = getIngredients(doc);
  const parent = all.find((i) => i.name === name)?.parent_id;
  return all.find((i) => i.id === parent)?.name;
};

const suggestion = (name: string) =>
  screen.getByRole("checkbox", { name: `Put ${name} under Cheese` });

describe("server AI options", () => {
  it("are disabled with the reason when the server cannot run them", async () => {
    client.fetchAiStatus.mockResolvedValue({
      available: false,
      engine: "ollama",
      reason: "Ollama is not reachable from the server.",
    });
    const user = await renderModal();
    await toOptions(user);

    expect(screen.getByRole("checkbox", { name: "Use server AI" })).toBeDisabled();
    expect(screen.getByText("Ollama is not reachable from the server.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
    expect(client.organizeIngredients).not.toHaveBeenCalled();
  });

  it("can ask the server again once it has started", async () => {
    client.fetchAiStatus.mockResolvedValueOnce({
      available: false,
      engine: "ollama",
      reason: "Ollama is not reachable from the server.",
    });
    const user = await renderModal();
    await toOptions(user);

    await user.click(screen.getByRole("button", { name: "Check again" }));
    await flushAsyncEffects();

    const useAi = screen.getByRole("checkbox", { name: "Use server AI" });
    expect(useAi).toBeEnabled();
    expect(useAi).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
  });

  it("keep the button, and its focus, while the server is asked again", async () => {
    client.fetchAiStatus
      .mockResolvedValueOnce({ available: false, engine: "ollama", reason: "Not yet." })
      .mockReturnValue(new Promise<AiStatusResponse>(() => {}));
    const user = await renderModal();
    await toOptions(user);

    await user.click(screen.getByRole("button", { name: "Check again" }));

    expect(screen.getByRole("status")).toHaveTextContent("Checking the server…");
    expect(screen.getByRole("button", { name: "Check again" })).toHaveFocus();
  });

  it("only offer jobs once server AI is ticked", async () => {
    const user = await renderModal();
    await toOptions(user);

    expect(
      screen.queryByRole("checkbox", { name: "Organize ingredients" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Use server AI" }));
    expect(screen.getByRole("checkbox", { name: "Organize ingredients" })).not.toBeChecked();
  });

  it("do not ask the server unless a job is ticked", async () => {
    const user = await renderModal();
    await toOptions(user);

    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "AI suggestions" })).not.toBeInTheDocument();
    expect(client.organizeIngredients).not.toHaveBeenCalled();
  });
});

describe("organizing ingredients", () => {
  it("imports the accepted suggestions, as one undo step", async () => {
    const user = await renderModal();
    await organize(user);

    await screen.findByRole("group", { name: "AI suggestions" });
    expect(suggestion("Cheddar Cheese")).toBeChecked();
    await user.click(suggestion("Cream Cheese"));
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(parentOf("Cheddar Cheese")).toBe("Cheese");
    expect(parentOf("Cream Cheese")).toBeUndefined();

    act(() => {
      undoManager.undo();
    });
    expect(getIngredients(doc).map((i) => i.name)).toEqual(["Cheese"]);
  });

  it("only moves an ingredient the book has when overwriting", async () => {
    addIngredient(doc, ingredient(CHEDDAR_ID, "Cheddar Cheese"));
    const user = await renderModal();
    await organize(user);
    await screen.findByRole("group", { name: "AI suggestions" });

    expect(suggestion("Cheddar Cheese")).toBeDisabled();
    await user.click(
      screen.getByRole("checkbox", {
        name: "Overwrite my kitchenware with the file's versions",
      }),
    );
    expect(suggestion("Cheddar Cheese")).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(parentOf("Cheddar Cheese")).toBe("Cheese");
  });

  it("shows how far it has got, and can be skipped", async () => {
    client.organizeIngredients.mockReturnValue(new Promise<OrganizeResult>(() => {}));
    const user = await renderModal();
    await organize(user);

    expect(screen.getByRole("status")).toHaveTextContent("Organizing ingredients: 0 of 2");
    await user.click(screen.getByRole("button", { name: "Skip AI" }));

    expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "AI suggestions" })).not.toBeInTheDocument();
  });

  it("can go back to the options while waiting", async () => {
    client.organizeIngredients.mockReturnValue(new Promise<OrganizeResult>(() => {}));
    const user = await renderModal();
    await organize(user);

    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.getByRole("checkbox", { name: "Organize ingredients" })).toBeChecked();
  });

  it("shows an error and can try again", async () => {
    client.organizeIngredients.mockResolvedValueOnce({
      ok: false,
      reason: "timeout",
      message: "Ollama did not answer.",
    });
    const user = await renderModal();
    await organize(user);

    expect(await screen.findByRole("alert")).toHaveTextContent("Ollama did not answer.");
    expect(screen.getByRole("button", { name: "Continue without AI" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("group", { name: "AI suggestions" })).toBeInTheDocument();
  });

  it("says when there is nothing to suggest", async () => {
    client.organizeIngredients.mockResolvedValue({ ok: true, value: { suggestions: [] } });
    const user = await renderModal();
    await organize(user);

    expect(await screen.findByText("The AI had no suggestions.")).toBeInTheDocument();
  });
});

const editButton = (name: string) =>
  screen.getByRole("button", { name: `Edit suggestion for ${name}` });
const targetField = (name: string) =>
  screen.getByRole("combobox", { name: `Ingredient for ${name}` });
const acceptButton = (name: string) =>
  screen.getByRole("button", { name: `Accept changes to suggestion for ${name}` });
const importButton = () => screen.getByRole("button", { name: "Import" });

/** Opens a suggestion's editor and names a new ingredient in it. */
async function retarget(user: User, child: string, name: string) {
  await user.click(editButton(child));
  await user.type(targetField(child), name);
  await user.click(screen.getByText(`New ingredient "${name}"`));
}

describe("what the model skips", () => {
  const skippedList = () => screen.getByRole("group", { name: /^Skipped by AI/ });
  const labelsOf = (name: string) => {
    const wanted = getIngredients(doc).find((i) => i.name === name)?.labels;
    return getLabels(doc)
      .filter((label) => wanted?.has(label.id))
      .map((label) => label.name);
  };

  it("lists a skipped ingredient, and imports it labelled as one undo step", async () => {
    client.organizeIngredients.mockResolvedValue({
      ok: true,
      value: { suggestions: [under(CHEDDAR_ID)], skipped: [CREAM_ID] },
    });
    const user = await renderModal();
    await organize(user);

    await screen.findByRole("group", { name: "AI suggestions" });
    expect(skippedList()).toHaveTextContent('Cream Cheese — gets the label "ai-skipped"');
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(skippedList()).toHaveTextContent('Cream Cheese — labelled "ai-skipped"');
    expect(labelsOf("Cream Cheese")).toEqual(["ai-skipped"]);
    expect(labelsOf("Cheddar Cheese")).toEqual([]);

    act(() => {
      undoManager.undo();
    });
    expect(getLabels(doc)).toEqual([]);
  });

  it("says a skipped ingredient the book has is left untouched", async () => {
    addIngredient(doc, ingredient(CHEDDAR_ID, "Cheddar Cheese"));
    client.organizeIngredients.mockResolvedValue({
      ok: true,
      value: { suggestions: [], skipped: [CHEDDAR_ID] },
    });
    const user = await renderModal();
    await organize(user);

    expect(await screen.findByRole("group", { name: /^Skipped by AI/ })).toHaveTextContent(
      "Cheddar Cheese — already in your book, left untouched",
    );
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(labelsOf("Cheddar Cheese")).toEqual([]);
  });

  it("keeps the text of a skipped block, with a note", async () => {
    client.interpretInstructions.mockResolvedValue({
      ok: true,
      value: { blocks: [], skipped: [BLOCK_ID] },
    });
    const user = await renderModal("recipes");
    await user.upload(screen.getByLabelText("Export file"), recipeFile());
    await user.click(await screen.findByRole("checkbox", { name: "Use server AI" }));
    await user.click(screen.getByRole("checkbox", { name: "Interpret instructions" }));
    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByRole("group", { name: /^Skipped by AI/ })).toHaveTextContent(
      "Toast: Grate the cheese. Bake for 10 minutes.",
    );
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(getRecipes(doc)[0]?.versions.at(-1)?.sections[0]?.contents).toMatchObject([
      { kind: "text_block", notes: [AI_SKIPPED_NOTE] },
    ]);
    expect(skippedList()).toHaveTextContent("Toast");
  });

  it("counts what has been skipped while it is still asking", async () => {
    client.organizeIngredients.mockResolvedValue({
      ok: true,
      value: { suggestions: [], skipped: [CREAM_ID] },
    });
    client.interpretInstructions.mockReturnValue(new Promise(() => {}));
    const user = await renderModal("recipes");
    const source = new Y.Doc();
    addIngredient(source, ingredient(CREAM_ID, "Cream Cheese"));
    const recipe = createRecipe(source, {
      title: "Toast",
      description: "v1",
      sections: [
        {
          kind: "section",
          id: fixedId(SectionItemId, "method"),
          contents: [
            { kind: "ingredient", id: fixedId(SectionItemId, "row"), ingredient_id: CREAM_ID },
            { kind: "text_block", id: BLOCK_ID, text: "Spread it." },
          ],
        },
      ],
    });
    const file = new File(
      [serializeRecipeBookExport(exportRecipes(source, [recipe.id]))],
      "toast.json",
      { type: "application/json" },
    );
    await user.upload(screen.getByLabelText("Export file"), file);
    await user.click(await screen.findByRole("checkbox", { name: "Use server AI" }));
    await user.click(screen.getByRole("checkbox", { name: "Organize ingredients" }));
    await user.click(screen.getByRole("checkbox", { name: "Interpret instructions" }));
    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByText("Skipped so far: 1")).toBeInTheDocument();
  });
});

describe("editing a suggestion", () => {
  async function toPreview() {
    const user = await renderModal();
    await organize(user);
    await screen.findByRole("group", { name: "AI suggestions" });
    return user;
  }

  it("puts the ingredient under a new parent the person names", async () => {
    const user = await toPreview();

    await retarget(user, "Cheddar Cheese", "Hard Cheese");
    expect(screen.getByText('"Hard Cheese" will be created.')).toBeInTheDocument();
    await user.click(acceptButton("Cheddar Cheese"));
    await user.click(importButton());

    expect(parentOf("Cheddar Cheese")).toBe("Hard Cheese");
    expect(parentOf("Cream Cheese")).toBe("Cheese");
  });

  it("can pick an ingredient the book has, which also accepts a rejected row", async () => {
    addIngredient(doc, ingredient(fixedId(IngredientId, "dairy"), "Dairy"));
    const user = await toPreview();
    await user.click(suggestion("Cheddar Cheese"));

    await user.click(editButton("Cheddar Cheese"));
    await user.type(targetField("Cheddar Cheese"), "Dai");
    await user.click(screen.getByRole("option", { name: "Dairy" }));
    await user.click(acceptButton("Cheddar Cheese"));

    expect(screen.getByRole("checkbox", { name: "Put Cheddar Cheese under Dairy" })).toBeChecked();
  });

  it("keeps a name typed and not picked from the list", async () => {
    const user = await toPreview();

    await user.click(editButton("Cheddar Cheese"));
    await user.type(targetField("Cheddar Cheese"), "Hard Cheese");
    await user.click(acceptButton("Cheddar Cheese"));

    expect(
      screen.getByRole("checkbox", { name: "Put Cheddar Cheese under Hard Cheese (new)" }),
    ).toBeChecked();
  });

  it("holds the import while open, and Escape leaves the suggestion as it was", async () => {
    const user = await toPreview();
    await user.click(editButton("Cheddar Cheese"));
    expect(importButton()).toBeDisabled();

    await user.keyboard("{Escape}");

    expect(suggestion("Cheddar Cheese")).toBeChecked();
    expect(importButton()).toBeEnabled();
  });

  it("will not take the ingredient itself as the target", async () => {
    const user = await toPreview();
    await user.click(editButton("Cheddar Cheese"));

    await user.type(targetField("Cheddar Cheese"), "cheddar cheese");

    expect(screen.queryByText(/New ingredient/)).not.toBeInTheDocument();
  });
});

function fileOf(...names: string[]): File {
  const source = new Y.Doc();
  for (const name of names) addIngredient(source, ingredient(fixedId(IngredientId, name), name));
  return new File([serializeRecipeBookExport(exportIngredients(source, "all"))], "file.json", {
    type: "application/json",
  });
}

describe("a new parent shared by suggestions", () => {
  const RED = fixedId(IngredientId, "Red Onion");
  const WHITE = fixedId(IngredientId, "White Onion");

  async function toPreview() {
    client.organizeIngredients.mockResolvedValue({
      ok: true,
      value: {
        suggestions: [
          { item_id: RED, decision: "new_parent", parent_name: "Onion", sibling_ids: [WHITE] },
          { item_id: WHITE, decision: "new_parent", parent_name: "Onion", sibling_ids: [RED] },
        ],
      },
    });
    const user = await renderModal();
    await organize(user, fileOf("Red Onion", "White Onion"));
    await screen.findByRole("group", { name: "AI suggestions" });
    return user;
  }

  it("is renamed for all of them unless the person says otherwise", async () => {
    const user = await toPreview();

    await retarget(user, "Red Onion", "Alliums");
    expect(
      screen.getByRole("checkbox", { name: "Also change the other 1 under Onion" }),
    ).toBeChecked();
    await user.click(acceptButton("Red Onion"));
    await user.click(importButton());

    expect(parentOf("Red Onion")).toBe("Alliums");
    expect(parentOf("White Onion")).toBe("Alliums");
  });

  it("is changed for one row when the box is unticked", async () => {
    const user = await toPreview();

    await retarget(user, "Red Onion", "Alliums");
    await user.click(screen.getByRole("checkbox", { name: "Also change the other 1 under Onion" }));
    await user.click(acceptButton("Red Onion"));
    await user.click(importButton());

    expect(parentOf("Red Onion")).toBe("Alliums");
    expect(parentOf("White Onion")).toBe("Onion");
  });
});

describe("merging duplicates", () => {
  const PARSLEY = fixedId(IngredientId, "parsley");

  /** A recipe whose one ingredient is "Parsley for garnish". */
  function soupFile(): File {
    const source = new Y.Doc();
    const garnish = fixedId(IngredientId, "garnish");
    addIngredient(source, ingredient(garnish, "Parsley for garnish"));
    const soup = createRecipe(source, {
      title: "Soup",
      description: "v1",
      sections: [
        {
          kind: "section",
          id: fixedId(SectionItemId, "section"),
          contents: [
            { kind: "ingredient", id: fixedId(SectionItemId, "row"), ingredient_id: garnish },
          ],
        },
      ],
    });
    return new File([serializeRecipeBookExport(exportRecipes(source, [soup.id]))], "soup.json", {
      type: "application/json",
    });
  }

  async function toPreview() {
    addIngredient(doc, ingredient(PARSLEY, "Parsley"));
    const user = await renderModal("recipes");
    await organize(user, soupFile());
    await screen.findByRole("group", { name: "AI suggestions" });
    return user;
  }

  const soupRow = () => getRecipes(doc)[0]?.versions[0]?.sections[0]?.contents[0];

  it("uses the ingredient the book has and keeps the words as a note, in one step", async () => {
    const user = await toPreview();

    expect(
      screen.getByRole("checkbox", { name: "Merge Parsley for garnish into Parsley" }),
    ).toBeChecked();
    expect(screen.getByText('Recipes keep the note "for garnish".')).toBeInTheDocument();
    await user.click(importButton());

    expect(soupRow()).toMatchObject({ ingredient_id: PARSLEY, notes: ["for garnish"] });
    expect(getIngredients(doc).map((i) => i.name)).not.toContain("Parsley for garnish");
    // The phrase alone settles it, so the model is not asked
    expect(client.organizeIngredients).not.toHaveBeenCalled();

    act(() => {
      undoManager.undo();
    });
    expect(getRecipes(doc)).toEqual([]);
  });

  it("can be turned into putting the ingredient under the target", async () => {
    const user = await toPreview();

    await user.click(editButton("Parsley for garnish"));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "What to do with Parsley for garnish" }),
      "Put under",
    );
    await user.click(acceptButton("Parsley for garnish"));
    await user.click(importButton());

    expect(parentOf("Parsley for garnish")).toBe("Parsley");
    expect(soupRow()).not.toHaveProperty("notes");
  });
});

describe("closing while the server is asked", () => {
  it("ignores Escape and the backdrop, and gives up from Cancel", async () => {
    client.organizeIngredients.mockReturnValue(new Promise(() => {}));
    const onClose = vi.fn();
    const user = await renderModal("ingredients", onClose);
    await organize(user);
    await screen.findByText(/Organizing ingredients/);

    await user.keyboard("{Escape}");
    await user.click(screen.getByTestId("modal-overlay"));
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("interpreting instructions", () => {
  async function interpret() {
    const user = await renderModal("recipes");
    await user.upload(screen.getByLabelText("Export file"), recipeFile());
    await user.click(await screen.findByRole("checkbox", { name: "Use server AI" }));
    await user.click(screen.getByRole("checkbox", { name: "Interpret instructions" }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    return user;
  }

  const importedContents = () => getRecipes(doc)[0]?.versions.at(-1)?.sections[0]?.contents;

  it("imports the text as steps that keep its words", async () => {
    const user = await interpret();

    const suggested = await screen.findByRole("group", { name: "AI suggestions" });
    expect(suggested).toHaveTextContent("Bake · 10 min");
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(importedContents()).toMatchObject([
      { kind: "instruction", instruction: "Grate", description: "Grate the cheese." },
      { kind: "instruction", instruction: "Bake", duration_seconds: 600 },
    ]);
    expect(client.organizeIngredients).not.toHaveBeenCalled();
  });

  it("keeps the text of a rejected block", async () => {
    const user = await interpret();
    await screen.findByRole("group", { name: "AI suggestions" });

    await user.click(screen.getByRole("checkbox", { name: /^Toast: Grate the cheese/ }));
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(importedContents()).toMatchObject([{ kind: "text_block" }]);
  });

  it("says how many recipes are done, and retries from the one that failed", async () => {
    client.interpretInstructions.mockResolvedValueOnce({
      ok: false,
      reason: "timeout",
      message: "Ollama did not answer.",
    });
    const user = await interpret();

    expect(await screen.findByRole("alert")).toHaveTextContent("Ollama did not answer.");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Interpreting instructions: 0 of 1 recipes",
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("group", { name: "AI suggestions" })).toBeInTheDocument();
    expect(client.interpretInstructions).toHaveBeenCalledTimes(2);
  });

  it("keeps the ingredient on a step when the ingredient is merged away", async () => {
    const source = new Y.Doc();
    const garnish = fixedId(IngredientId, "garnish");
    addIngredient(source, ingredient(garnish, "Parsley for garnish"));
    const recipe = createRecipe(source, {
      title: "Soup",
      description: "v1",
      sections: [
        {
          kind: "section",
          id: fixedId(SectionItemId, "method"),
          contents: [
            { kind: "ingredient", id: fixedId(SectionItemId, "row"), ingredient_id: garnish },
            { kind: "text_block", id: BLOCK_ID, text: "Scatter the parsley." },
          ],
        },
      ],
    });
    addIngredient(doc, ingredient(fixedId(IngredientId, "parsley"), "Parsley"));
    client.interpretInstructions.mockResolvedValue({
      ok: true,
      value: {
        blocks: [
          {
            id: String(BLOCK_ID),
            steps: [
              {
                instruction: "Scatter",
                description: "Scatter the parsley.",
                ingredient_ids: [String(garnish)],
              },
            ],
          },
        ],
      },
    });
    const user = await renderModal("recipes");
    await user.upload(
      screen.getByLabelText("Export file"),
      new File([serializeRecipeBookExport(exportRecipes(source, [recipe.id]))], "soup.json", {
        type: "application/json",
      }),
    );
    await user.click(await screen.findByRole("checkbox", { name: "Use server AI" }));
    await user.click(screen.getByRole("checkbox", { name: "Organize ingredients" }));
    await user.click(screen.getByRole("checkbox", { name: "Interpret instructions" }));
    await user.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("checkbox", { name: "Merge Parsley for garnish into Parsley" });
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(importedContents()).toMatchObject([
      { kind: "ingredient", ingredient_id: fixedId(IngredientId, "parsley") },
      { kind: "instruction", ingredient_ids: [fixedId(IngredientId, "parsley")] },
    ]);
  });

  it("is not offered when only ingredients are imported", async () => {
    const user = await renderModal();
    await toOptions(user);
    await user.click(screen.getByRole("checkbox", { name: "Use server AI" }));

    expect(
      screen.queryByRole("checkbox", { name: "Interpret instructions" }),
    ).not.toBeInTheDocument();
  });
});
