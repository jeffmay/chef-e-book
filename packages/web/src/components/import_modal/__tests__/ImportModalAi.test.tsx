import {
  addIngredient,
  AI_SKIPPED_NOTE,
  type AiStatusResponse,
  COMMON_CONTAINERS,
  createBookUndoManager,
  buildWebRecipeExport,
  createRecipe,
  createRecipeFolder,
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

/** Two linked servers' AI, as `useAiServers` gives it; only `main` is linked unless a test says. */
const fakes = vi.hoisted(() => {
  const make = (server: string) => ({
    server,
    status: vi.fn<() => Promise<AiStatusResponse>>(),
    serverUser: vi.fn(),
    startJob: vi.fn(),
    finishJob: vi.fn(),
    organizeIngredients: vi.fn(),
    interpretInstructions: vi.fn(),
  });
  const main = make("https://main.example.com");
  const other = make("https://other.example.com");
  const byServer = new Map([
    [main.server, main],
    [other.server, other],
  ]);
  const aiFor = (server: string) => byServer.get(server);
  const reportFailure = vi.fn<(server: string, message: string) => void>();
  /** What `useAiServers` answers with `servers` linked, AI requests going to `active`. */
  const linked = (servers: string[], active: string | undefined = servers[0]) => ({
    servers,
    active,
    reconnections: 0,
    aiFor,
    reportFailure,
  });
  return {
    main,
    other,
    aiFor,
    reportFailure,
    linked,
    /** The same object until a test replaces it, as the hook's is. */
    current: linked([main.server]),
  };
});
vi.mock("../../../hooks/useAiServers.ts", () => ({ useAiServers: () => fakes.current }));
const client = fakes.main;
vi.mock("../../../storage/bookSource.ts", () => ({ loadBookSource: vi.fn() }));

const { ImportModal } = await import("../ImportModal.tsx");
type ImportModalProps = Parameters<typeof ImportModal>[0];
const { PAUSED_RETRY_MS } = await import("../ImportAiProgress.tsx");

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

const BOTH = {
  ok: true,
  value: { suggestions: [under(CHEDDAR_ID), under(CREAM_ID)] },
} as const satisfies OrganizeResult;

const LICENSED = {
  server_user: {
    id: "--------su-1",
    username: "ada",
    licensed: true,
    licenses: [
      {
        id: "---license-1",
        kind_name: "unlimited",
        group_name: "ada",
        starts_at: 1,
        ends_at: null,
      },
    ],
  },
};
const STARTED = {
  ok: true,
  value: { job_id: "-------job-1", group_name: "ada", license_name: "unlimited" },
};
/** A server that runs licensed jobs. */
const WITH_JOBS = {
  available: true,
  engine: "ollama",
  jobs: true,
  license_required: true,
} as const satisfies AiStatusResponse;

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
  fakes.current = fakes.linked([fakes.main.server]);
  fakes.reportFailure.mockReset();
  for (const fake of [fakes.main, fakes.other]) {
    fake.status.mockReset().mockResolvedValue({ available: true, engine: "ollama" });
    fake.serverUser.mockReset().mockResolvedValue({ ok: true, value: LICENSED });
    fake.startJob.mockReset().mockResolvedValue(STARTED);
    fake.finishJob.mockReset().mockResolvedValue(undefined);
    fake.organizeIngredients.mockReset().mockResolvedValue(BOTH);
    fake.interpretInstructions.mockReset().mockResolvedValue(STEPS);
  }
});

afterEach(() => {
  undoManager.destroy();
});

/** Draws the dialog again, so it sees a new `fakes.current`. */
let rerenderModal: () => Promise<void>;

async function renderModal(
  scope: "recipes" | "ingredients" = "ingredients",
  onClose: () => void = () => {},
  options: { strict?: boolean } & Pick<ImportModalProps, "start" | "onOpenRecipe"> = {},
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
  const { strict, ...props } = options;
  const modal = () => <ImportModal scope={scope} onClose={onClose} {...props} />;
  const view = render(modal(), { wrapper, reactStrictMode: strict === true });
  rerenderModal = async () => {
    view.rerender(modal());
    await flushAsyncEffects();
  };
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
  it("show why the server cannot run them, and report it when AI is asked for", async () => {
    client.status.mockResolvedValue({
      available: false,
      engine: "ollama",
      reason: "Ollama is not reachable from the server.",
    });
    const user = await renderModal();
    await toOptions(user);

    expect(
      screen.getByText("https://main.example.com: Ollama is not reachable from the server."),
    ).toBeInTheDocument();
    expect(fakes.reportFailure).not.toHaveBeenCalled();
    const useAi = screen.getByRole("checkbox", { name: "Use server AI" });
    await user.click(useAi);

    expect(fakes.reportFailure).toHaveBeenCalledExactlyOnceWith(
      "https://main.example.com",
      "Ollama is not reachable from the server.",
    );
    expect(useAi).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
    expect(client.organizeIngredients).not.toHaveBeenCalled();
  });

  it("can ask the server again once it has started", async () => {
    client.status.mockResolvedValueOnce({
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
    client.status
      .mockResolvedValueOnce({ available: false, engine: "ollama", reason: "Not yet." })
      .mockReturnValue(new Promise<AiStatusResponse>(() => {}));
    const user = await renderModal();
    await toOptions(user);

    await user.click(screen.getByRole("button", { name: "Check again" }));

    expect(screen.getByRole("status")).toHaveTextContent("Checking https://main.example.com…");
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

  it("says when the server has queued the step for a worker, until it answers", async () => {
    let answer: (result: OrganizeResult) => void = () => {};
    client.organizeIngredients.mockImplementation((_request, _signal, onState) => {
      act(() => onState?.("queued"));
      return new Promise<OrganizeResult>((resolve) => {
        answer = resolve;
      });
    });
    const user = await renderModal();
    await organize(user);

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Waiting for an AI worker on https://main.example.com",
    );
    await act(async () => answer({ ok: true, value: { suggestions: [] } }));

    expect(screen.queryByText(/Waiting for an AI worker/)).not.toBeInTheDocument();
  });

  it("says which AI worker is being woken while the step waits for it", async () => {
    client.organizeIngredients.mockImplementation((_request, _signal, onState) => {
      act(() => onState?.("queued", "attic"));
      return new Promise<OrganizeResult>(() => {});
    });
    const user = await renderModal();
    await organize(user);

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Waking the AI worker attic on https://main.example.com",
    );
    expect(screen.queryByText(/Waiting for an AI worker/)).not.toBeInTheDocument();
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
    expect(fakes.reportFailure).toHaveBeenCalledExactlyOnceWith(
      "https://main.example.com",
      "Ollama did not answer.",
    );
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

describe("inferring containers", () => {
  const FLOUR_ID = fixedId(IngredientId, "flour");
  const SALT_ID = fixedId(IngredientId, "salt");
  const MILK_ID = fixedId(IngredientId, "milk");

  function pancakeFile(): File {
    const source = new Y.Doc();
    addIngredient(source, ingredient(FLOUR_ID, "Flour"));
    addIngredient(source, ingredient(SALT_ID, "Salt"));
    addIngredient(source, ingredient(MILK_ID, "Milk"));
    const recipe = createRecipe(source, {
      title: "Pancakes",
      description: "v1",
      sections: [
        {
          kind: "section",
          id: fixedId(SectionItemId, "method"),
          contents: [
            { kind: "ingredient", id: fixedId(SectionItemId, "row-1"), ingredient_id: FLOUR_ID },
            { kind: "ingredient", id: fixedId(SectionItemId, "row-2"), ingredient_id: MILK_ID },
            { kind: "ingredient", id: fixedId(SectionItemId, "row-3"), ingredient_id: SALT_ID },
            { kind: "text_block", id: BLOCK_ID, text: "Mix flour and salt. Add the milk." },
          ],
        },
      ],
    });
    return new File(
      [serializeRecipeBookExport(exportRecipes(source, [recipe.id]))],
      "pancakes.json",
      { type: "application/json" },
    );
  }

  const BOWL = {
    container_id: COMMON_CONTAINERS[0].id,
    descriptor: "dry ingredients",
    ingredient_ids: [FLOUR_ID, SALT_ID],
  };
  const MIX = {
    id: BLOCK_ID,
    steps: [{ instruction: "Mix", description: "Mix flour and salt.", ingredient_ids: [] }],
  };

  async function infer(...jobs: string[]) {
    const user = await renderModal("recipes");
    await toOptions(user, pancakeFile());
    await user.click(screen.getByRole("checkbox", { name: "Use server AI" }));
    for (const name of ["Infer containers", ...jobs]) {
      await user.click(screen.getByRole("checkbox", { name }));
    }
    await user.click(screen.getByRole("button", { name: "Next" }));
    return user;
  }

  const importedContents = () => getRecipes(doc)[0]?.versions.at(-1)?.sections[0]?.contents;
  const bowlChoice = () =>
    screen.findByRole("checkbox", { name: "Pancakes: group in Bowl — dry ingredients" });

  it("asks for steps and containers in one request, and imports both", async () => {
    client.interpretInstructions.mockResolvedValue({
      ok: true,
      value: { blocks: [MIX], containers: [BOWL] },
    });
    const user = await infer("Interpret instructions");

    expect(await bowlChoice()).toBeChecked();
    expect(client.interpretInstructions).toHaveBeenCalledOnce();
    const request = client.interpretInstructions.mock.calls[0]?.[0];
    expect(request.containers).toContainEqual({ id: COMMON_CONTAINERS[0].id, name: "Bowl" });
    expect(request).not.toHaveProperty("containers_only");
    expect(client.startJob).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(importedContents()).toMatchObject([
      {
        kind: "container",
        container_id: COMMON_CONTAINERS[0].id,
        descriptor: "dry ingredients",
        contents: [{ ingredient_id: FLOUR_ID }, { ingredient_id: SALT_ID }],
      },
      { kind: "ingredient", ingredient_id: MILK_ID },
      { kind: "instruction", instruction: "Mix" },
    ]);
    // The app knows the container by itself, so nothing is said to be missing
    expect(screen.queryByText(/uses a container/)).not.toBeInTheDocument();
  });

  it("leaves the text alone when only containers are asked for", async () => {
    client.interpretInstructions.mockResolvedValue({
      ok: true,
      // As a server that does not know of containers_only would
      value: { blocks: [MIX], containers: [BOWL] },
    });
    const user = await infer();

    await bowlChoice();
    expect(client.interpretInstructions).toHaveBeenCalledWith(
      expect.objectContaining({ containers_only: true }),
      expect.any(AbortSignal),
      expect.any(Function),
    );
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(importedContents()?.map((item) => item.kind)).toEqual([
      "container",
      "ingredient",
      "text_block",
    ]);
  });

  it("keeps the ingredients loose when the suggestion is rejected", async () => {
    client.interpretInstructions.mockResolvedValue({
      ok: true,
      value: { blocks: [], containers: [BOWL] },
    });
    const user = await infer();

    await user.click(await bowlChoice());
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(importedContents()?.map((item) => item.kind)).toEqual([
      "ingredient",
      "ingredient",
      "ingredient",
      "text_block",
    ]);
  });

  it.each([
    ["the model could not answer", { blocks: [], containers: [], containers_skipped: true }],
    ["the server is too old to infer them", { blocks: [] }],
  ])("says so when %s", async (_why, value) => {
    client.interpretInstructions.mockResolvedValue({ ok: true, value });
    await infer();

    const skipped = await screen.findByRole("group", { name: "Skipped by AI (1)" });
    expect(skipped).toHaveTextContent("Pancakes: its ingredients were not grouped in containers");
  });

  it("says what is being read from the recipes", async () => {
    client.interpretInstructions.mockReturnValue(new Promise(() => {}));
    await infer("Interpret instructions");

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Interpreting instructions and inferring containers: 0 of 1 recipes",
    );
  });
});

describe("the server AI requests go to", () => {
  const BOTH_LINKED = ["https://main.example.com", "https://other.example.com"];
  const DOWN = {
    ok: false,
    reason: "unavailable",
    message: "https://main.example.com could not be reached: Failed to fetch",
  } as const;

  it("is the only one asked", async () => {
    fakes.current = fakes.linked(BOTH_LINKED, "https://other.example.com");
    fakes.main.status.mockResolvedValue(WITH_JOBS);
    const user = await renderModal();
    await organize(user);

    await screen.findByRole("group", { name: "AI suggestions" });
    expect(fakes.other.organizeIngredients).toHaveBeenCalledOnce();
    expect(fakes.main.status).not.toHaveBeenCalled();
    expect(fakes.main.organizeIngredients).not.toHaveBeenCalled();
    // That server runs no jobs
    expect(fakes.other.startJob).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox", { name: "Server" })).not.toBeInTheDocument();
  });

  it("takes over a run that failed, once another is chosen", async () => {
    fakes.current = fakes.linked(BOTH_LINKED);
    fakes.main.status.mockResolvedValue(WITH_JOBS);
    fakes.other.status.mockResolvedValue(WITH_JOBS);
    fakes.other.startJob.mockResolvedValue({
      ok: true,
      value: { job_id: "-------job-2", group_name: "ada", license_name: "unlimited" },
    });
    fakes.main.organizeIngredients.mockResolvedValue(DOWN);
    const user = await renderModal();
    await organize(user);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(fakes.reportFailure).toHaveBeenCalledExactlyOnceWith(
      "https://main.example.com",
      "It could not be reached.",
    );

    fakes.current = fakes.linked(BOTH_LINKED, "https://other.example.com");
    await rerenderModal();

    await screen.findByRole("group", { name: "AI suggestions" });
    // The first server's job is over, and the second runs one of its own
    expect(fakes.main.finishJob).toHaveBeenCalledExactlyOnceWith("-------job-1", true);
    expect(fakes.other.organizeIngredients).toHaveBeenCalledWith(
      expect.objectContaining({ job_id: "-------job-2" }),
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(fakes.other.finishJob).toHaveBeenCalledExactlyOnceWith("-------job-2", false);
  });

  it("says why, when the one chosen during a run cannot run it", async () => {
    fakes.current = fakes.linked(BOTH_LINKED);
    fakes.other.status.mockResolvedValue({
      available: false,
      engine: "none",
      reason: "Its model is off.",
    });
    fakes.main.organizeIngredients.mockResolvedValue(DOWN);
    const user = await renderModal();
    await organize(user);
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    fakes.current = fakes.linked(BOTH_LINKED, "https://other.example.com");
    await rerenderModal();

    expect(fakes.reportFailure).toHaveBeenLastCalledWith(
      "https://other.example.com",
      "Its model is off.",
    );
    expect(fakes.other.organizeIngredients).not.toHaveBeenCalled();
  });

  it("says why a server without a license cannot be used", async () => {
    client.status.mockResolvedValue(WITH_JOBS);
    client.serverUser.mockResolvedValue({ ok: true, value: { server_user: null } });
    const user = await renderModal();
    await toOptions(user);

    expect(
      screen.getByText(
        "https://main.example.com: You have no Server AI license there. Ask for one on the Servers page.",
      ),
    ).toBeInTheDocument();
  });

  it("can be none, which the options say", async () => {
    fakes.current = { ...fakes.linked(BOTH_LINKED), active: undefined };
    const user = await renderModal();
    await toOptions(user);

    expect(
      screen.getByText("No server is chosen for AI. Choose one in the Servers menu."),
    ).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Use server AI" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
  });

  it("says to link a server when there is none", async () => {
    fakes.current = fakes.linked([]);
    const user = await renderModal("recipes");
    await toOptions(user, recipeFile());

    expect(
      screen.getByText("Link a server from the Servers menu to use its AI."),
    ).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Use server AI" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Check again" })).not.toBeInTheDocument();
  });
});

describe("server jobs", () => {
  beforeEach(() => {
    client.status.mockResolvedValue(WITH_JOBS);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs the work as a job for the book, naming it on each step, then finishes it", async () => {
    const user = await renderModal();
    await organize(user);

    await screen.findByRole("group", { name: "AI suggestions" });
    expect(client.startJob).toHaveBeenCalledExactlyOnceWith({
      kind: "organize_ingredients",
      book_id: fixedId(RecipeBookId, "active-book"),
      book_name: "Active",
    });
    expect(client.organizeIngredients).toHaveBeenCalledWith(
      expect.objectContaining({ job_id: "-------job-1" }),
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(client.finishJob).toHaveBeenCalledExactlyOnceWith("-------job-1", false);
  });

  it("runs interpreting instructions as a job of its own kind", async () => {
    const user = await renderModal("recipes");
    await toOptions(user, recipeFile());
    await user.click(screen.getByRole("checkbox", { name: "Use server AI" }));
    await user.click(screen.getByRole("checkbox", { name: "Interpret instructions" }));
    await user.click(screen.getByRole("button", { name: "Next" }));

    await screen.findByRole("button", { name: "Import" });
    expect(client.startJob).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: "interpret_instructions" }),
    );
    expect(client.interpretInstructions).toHaveBeenCalledWith(
      expect.objectContaining({ job_id: "-------job-1" }),
      expect.any(AbortSignal),
      expect.any(Function),
    );
    expect(client.finishJob).toHaveBeenCalledExactlyOnceWith("-------job-1", false);
  });

  it("waits while an admin has paused the job, asking again until it is resumed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    client.organizeIngredients
      .mockResolvedValueOnce({
        ok: false,
        reason: "paused",
        message: "An admin paused this AI job.",
      })
      .mockResolvedValueOnce({
        ok: false,
        reason: "paused",
        message: "An admin paused this AI job.",
      })
      .mockResolvedValueOnce(BOTH);
    const user = await renderModal();
    await organize(user);

    expect(
      await screen.findByText(
        "Paused on https://main.example.com by its admin. Asking again every 15 seconds.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // A pause is not a failure
    expect(fakes.reportFailure).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();

    await act(() => vi.advanceTimersByTimeAsync(PAUSED_RETRY_MS));
    expect(client.organizeIngredients).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(PAUSED_RETRY_MS));

    await screen.findByRole("group", { name: "AI suggestions" });
    expect(client.startJob).toHaveBeenCalledOnce();
    expect(client.organizeIngredients).toHaveBeenCalledTimes(3);
  });

  it("ends the run when an admin stops the job, leaving the import without AI", async () => {
    client.organizeIngredients.mockResolvedValue({
      ok: false,
      reason: "stopped",
      message: "An admin stopped this AI job.",
    });
    const user = await renderModal();
    await organize(user);

    expect(await screen.findByRole("alert")).toHaveTextContent("An admin stopped this AI job.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Continue without AI" }));

    expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
    // A stopped job is over; there is nothing to finish
    expect(client.finishJob).not.toHaveBeenCalled();
  });

  it("says why a job could not start, and asks nothing", async () => {
    client.startJob.mockResolvedValue({
      ok: false,
      reason: "over_limit",
      message: "This month's 10 AI jobs are used up.",
    });
    const user = await renderModal();
    await organize(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This month's 10 AI jobs are used up.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
    expect(client.organizeIngredients).not.toHaveBeenCalled();
  });

  it("carries on in the same job after a failure that can be retried", async () => {
    client.organizeIngredients
      .mockResolvedValueOnce({ ok: false, reason: "unavailable", message: "Ollama is down." })
      .mockResolvedValueOnce(BOTH);
    const user = await renderModal();
    await organize(user);

    expect(await screen.findByRole("alert")).toHaveTextContent("Ollama is down.");
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await screen.findByRole("group", { name: "AI suggestions" });
    expect(client.startJob).toHaveBeenCalledOnce();
    expect(client.finishJob).toHaveBeenCalledExactlyOnceWith("-------job-1", false);
  });

  it("starts one job when StrictMode runs the step twice, and finishes it", async () => {
    const user = await renderModal("ingredients", () => {}, { strict: true });
    await organize(user);

    await screen.findByRole("group", { name: "AI suggestions" });
    expect(client.startJob).toHaveBeenCalledOnce();
    expect(client.finishJob).toHaveBeenCalledExactlyOnceWith("-------job-1", false);
  });

  it("finishes a job that starts after the person left", async () => {
    let started: (value: typeof STARTED) => void = () => {};
    client.startJob.mockReturnValue(new Promise((resolve) => (started = resolve)));
    const user = await renderModal();
    await organize(user);

    await user.click(screen.getByRole("button", { name: "Back" }));
    await act(async () => started(STARTED));

    expect(client.finishJob).toHaveBeenCalledExactlyOnceWith("-------job-1", false);
    expect(client.organizeIngredients).not.toHaveBeenCalled();
  });

  it("finishes the job when the person leaves before it is done", async () => {
    client.organizeIngredients.mockReturnValue(new Promise(() => {}));
    const user = await renderModal();
    await organize(user);
    await flushAsyncEffects();
    expect(client.startJob).toHaveBeenCalledOnce();

    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(client.finishJob).toHaveBeenCalledExactlyOnceWith("-------job-1", false);
  });
});

describe("an import that starts with a recipe already here", () => {
  const { export: bundle } = buildWebRecipeExport(
    {
      title: "Toast",
      source_url: "https://example.com/toast",
      ingredient_lines: [{ raw: "1 cup cheddar cheese", quantity: 1, unit: "cup" }],
      steps: ["Grate the cheese. Bake for 10 minutes."],
      labels: [],
    },
    1_797_000_000_000,
  );
  const START = { label: "example.com", bundle } as const;

  it("starts at the options, and uses no AI unless asked", async () => {
    const user = await renderModal("recipes", () => {}, { start: START });

    expect(screen.getByRole("dialog", { name: "Import from example.com" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Export file")).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Use server AI" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(client.organizeIngredients).not.toHaveBeenCalled();
    expect(client.interpretInstructions).not.toHaveBeenCalled();
    const directions = getRecipes(doc)[0]?.versions[0]?.sections.at(-1);
    expect(directions?.contents).toMatchObject([
      { kind: "text_block", text: "Grate the cheese. Bake for 10 minutes." },
    ]);
  });

  it("has every AI task ticked once the AI is asked for", async () => {
    const user = await renderModal("recipes", () => {}, { start: START });
    await user.click(screen.getByRole("checkbox", { name: "Use server AI" }));

    for (const name of ["Organize ingredients", "Interpret instructions", "Infer containers"]) {
      expect(screen.getByRole("checkbox", { name })).toBeChecked();
    }
    await user.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("button", { name: "Import" });

    expect(client.interpretInstructions).toHaveBeenCalledTimes(1);
    expect(client.organizeIngredients).toHaveBeenCalledTimes(1);
  });

  it("does not wait for a server to say whether it can run AI", async () => {
    client.status.mockReturnValue(new Promise<AiStatusResponse>(() => {}));
    await renderModal("recipes", () => {}, { start: START });

    expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
  });

  it("goes on without AI when no server can run it", async () => {
    client.status.mockResolvedValue({ available: false, engine: "none", reason: "Turned off." });
    const user = await renderModal("recipes", () => {}, { start: START });
    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByRole("button", { name: "Import" })).toBeInTheDocument();
    expect(client.interpretInstructions).not.toHaveBeenCalled();
  });

  it("goes back by closing, since there is no source to choose", async () => {
    const onClose = vi.fn();
    const user = await renderModal("recipes", onClose, { start: START });
    await user.click(screen.getByRole("button", { name: /Back/ }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("imports into the given folder and opens the recipe it made", async () => {
    fakes.current = fakes.linked([]);
    const folder = createRecipeFolder(doc, "Snacks");
    const onOpenRecipe = vi.fn();
    const user = await renderModal("recipes", () => {}, {
      start: { ...START, folderId: folder.id },
      onOpenRecipe,
    });
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Import" }));
    await user.click(await screen.findByRole("button", { name: "Open the recipe" }));

    const [recipe] = getRecipes(doc);
    expect(recipe).toMatchObject({ title: "Toast", parent_folder_id: folder.id });
    expect(onOpenRecipe).toHaveBeenCalledWith(recipe?.id);
  });

  it("does not offer to open a recipe when nobody can", async () => {
    fakes.current = fakes.linked([]);
    const user = await renderModal("recipes", () => {}, { start: START });
    await user.click(screen.getByRole("button", { name: "Next" }));
    await user.click(screen.getByRole("button", { name: "Import" }));

    expect(await screen.findByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open the recipe" })).not.toBeInTheDocument();
  });
});
