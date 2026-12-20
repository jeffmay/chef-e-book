import type { Recipe, RecipeVersion, Session } from "@recipe-book/shared";
import {
  assertDefined,
  assertNotValidationError,
  collectIngredientItems,
  collectInstructions,
  completeSession,
  createBookUndoManager,
  createRecipe,
  createSession,
  DEFAULT_VERSION_DESCRIPTION,
  deleteRecipe,
  deleteRecipeVersions,
  fixedId,
  getRecipe,
  getRecipes,
  getSession,
  getSessions,
  IngredientId,
  saveSessionReview,
  SectionItemId,
  setSessionArchived,
  UserId,
  updateSessionItemState,
} from "@recipe-book/shared";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { BookDocContext } from "../../contexts/docContext.ts";
import { flushAsyncEffects } from "../../testUtils.ts";
import { DashboardPage, HISTORY_PAGE_SIZE } from "../DashboardPage.tsx";

const mockNavigate = vi.fn();
const ADA = fixedId(UserId, "ada");
const BOB = fixedId(UserId, "bob");
let mockUserId: UserId | undefined;

vi.mock("../../hooks/useSessionUserId.ts", () => ({ useSessionUserId: () => mockUserId }));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...(actual as object), useNavigate: () => mockNavigate };
});

const BUTTER = fixedId(IngredientId, "butter");
const FLOUR = fixedId(IngredientId, "flour");
const ITEM_BUTTER = fixedId(SectionItemId, "item-butter");
const ITEM_FLOUR = fixedId(SectionItemId, "item-flour");
const ITEM_MIX = fixedId(SectionItemId, "item-mix");

const SECTIONS = [
  {
    kind: "section",
    id: fixedId(SectionItemId, "s-main"),
    contents: [
      { kind: "ingredient", id: ITEM_BUTTER, ingredient_id: BUTTER },
      { kind: "ingredient", id: ITEM_FLOUR, ingredient_id: FLOUR },
      { kind: "instruction", id: ITEM_MIX, instruction: "Mix", duration_seconds: 600 },
    ],
  },
] as const satisfies RecipeVersion["sections"];

let bookDoc: Y.Doc;

beforeEach(() => {
  bookDoc = new Y.Doc();
  mockUserId = undefined;
  mockNavigate.mockClear();
});

function wrapper({ children }: { children: ReactNode }) {
  return createElement(
    MemoryRouter,
    null,
    createElement(
      BookDocContext.Provider,
      { value: { doc: bookDoc, whenSynced: Promise.resolve() } },
      children,
    ),
  );
}

async function setup() {
  const view = render(<DashboardPage />, { wrapper });
  await flushAsyncEffects();
  return view;
}

function seedRecipe(title = "Pancakes"): { recipe: Recipe; version: RecipeVersion } {
  const recipe = createRecipe(bookDoc, {
    title,
    description: "v1",
    sections: [...SECTIONS],
  });
  const version = recipe.versions[0];
  assertDefined(version);
  return { recipe, version };
}

/** A completed session in which only the butter was checked off. */
function seedCompletedSession(title = "Pancakes") {
  const { recipe, version } = seedRecipe(title);
  const session = createSession(bookDoc, recipe.id, version.id);
  updateSessionItemState(bookDoc, session.id, ITEM_BUTTER, { checked: true });
  completeSession(bookDoc, session.id, [ITEM_BUTTER, ITEM_FLOUR, ITEM_MIX]);
  return { recipe, version, session };
}

function stored(session: Session): Session {
  const found = getSession(bookDoc, session.id);
  assertNotValidationError(found);
  return found;
}

function card(title = "Pancakes") {
  return within(screen.getByRole("article", { name: new RegExp(`^${title},`) }));
}

describe("DashboardPage — history", () => {
  it("says when there is nothing to show", async () => {
    await setup();

    expect(screen.getByText("No completed sessions to show.")).toBeInTheDocument();
    expect(screen.getByText("No recipes yet.")).toBeInTheDocument();
  });

  it("starts a new recipe from the recipes section", async () => {
    await setup();
    await userEvent.click(screen.getByRole("button", { name: "New Recipe" }));

    expect(mockNavigate).toHaveBeenCalledWith("/recipes/new");
  });

  it("lists completed sessions and updated recipes with links", async () => {
    const { recipe, session } = seedCompletedSession();
    const other = seedRecipe("Soup");
    createSession(bookDoc, other.recipe.id, other.version.id);
    await setup();

    const completed = within(screen.getByRole("region", { name: "Completed sessions" }));
    expect(completed.getAllByRole("article")).toHaveLength(1);
    expect(card().getByRole("link", { name: "Pancakes" })).toHaveAttribute(
      "href",
      `/sessions/${session.id}`,
    );
    const recipes = within(screen.getByRole("region", { name: "Updated recipes" }));
    expect(recipes.getByRole("link", { name: /Pancakes/ })).toHaveAttribute(
      "href",
      `/recipes/${recipe.id}`,
    );
    expect(recipes.getByRole("link", { name: /Soup/ })).toBeInTheDocument();
  });

  it("shows more entries on request", async () => {
    for (let i = 0; i <= HISTORY_PAGE_SIZE; i++) seedCompletedSession(`Recipe ${i}`);
    const user = userEvent.setup();
    await setup();

    expect(screen.getAllByRole("article")).toHaveLength(HISTORY_PAGE_SIZE);
    await user.click(screen.getByRole("button", { name: "Show more sessions" }));
    expect(screen.getAllByRole("article")).toHaveLength(HISTORY_PAGE_SIZE + 1);
    await user.click(screen.getByRole("button", { name: "Show more recipes" }));
    const recipes = within(screen.getByRole("region", { name: "Updated recipes" }));
    expect(recipes.getAllByRole("link")).toHaveLength(HISTORY_PAGE_SIZE + 1);
  });

  it("keeps a session whose recipe was deleted, without save actions", async () => {
    const { recipe } = seedCompletedSession();
    deleteRecipe(bookDoc, recipe.id);
    await setup();

    const deleted = card("Deleted recipe");
    expect(deleted.queryByRole("link")).not.toBeInTheDocument();
    expect(deleted.queryByRole("button", { name: /^Save as/ })).not.toBeInTheDocument();
    expect(deleted.getByRole("button", { name: "Delete" })).toBeInTheDocument();
  });

  it("offers a save from the stored review after the cooked version is deleted", async () => {
    const { recipe, version, session } = seedCompletedSession();
    saveSessionReview(bookDoc, session.id, {
      sections: version.sections,
      skipped_ids: [],
      estimated_time_seconds: 900,
      seconds_per_ingredient: 120,
    });
    deleteRecipeVersions(bookDoc, [{ recipe_id: recipe.id, version_id: version.id }]);
    await setup();

    expect(card().getByRole("button", { name: "Save as new version" })).toBeInTheDocument();
  });
});

describe("DashboardPage — session cards", () => {
  it("rates a session, and clears the rating on a second press", async () => {
    const { session } = seedCompletedSession();
    const user = userEvent.setup();
    await setup();

    await user.click(card().getByRole("button", { name: "4 stars" }));
    expect(stored(session).rating).toBe(8);
    expect(card().getByRole("button", { name: "4 stars" })).toHaveAttribute("aria-pressed", "true");

    await user.click(card().getByRole("button", { name: "4 stars" }));
    expect(stored(session).rating).toBeUndefined();
  });

  it("archives a session out of sight, and brings it back", async () => {
    const { session } = seedCompletedSession();
    const user = userEvent.setup();
    await setup();

    await user.click(card().getByRole("button", { name: "Archive" }));
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(stored(session).archived_at).toEqual(expect.any(Number));

    await user.click(screen.getByRole("button", { name: "Show archived (1)" }));
    await user.click(card().getByRole("button", { name: "Unarchive" }));
    expect(stored(session).archived_at).toBeUndefined();
    expect(screen.queryByRole("button", { name: /archived/ })).not.toBeInTheDocument();
  });

  it("starts with archived sessions hidden", async () => {
    const { session } = seedCompletedSession();
    setSessionArchived(bookDoc, session.id, true);
    await setup();

    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show archived (1)" })).toBeInTheDocument();
  });

  it("deletes a session only once confirmed", async () => {
    seedCompletedSession();
    const user = userEvent.setup();
    await setup();

    await user.click(card().getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "The session of Pancakes, with its rating and checked items, will be deleted.",
    );
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(getSessions(bookDoc)).toHaveLength(1);

    await user.click(card().getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "✔︎ Delete" }));
    expect(getSessions(bookDoc)).toHaveLength(0);
    expect(getRecipes(bookDoc)).toHaveLength(1);
  });
});

describe("DashboardPage — saving from a session", () => {
  it("requires a version summary", async () => {
    seedCompletedSession();
    const user = userEvent.setup();
    await setup();

    await user.click(card().getByRole("button", { name: "Save as new version" }));

    expect(screen.getByRole("button", { name: "✔︎ Save" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/version summary is required/i);
  });

  it("saves a new version without the skipped items", async () => {
    const { recipe } = seedCompletedSession();
    const user = userEvent.setup();
    await setup();

    await user.click(card().getByRole("button", { name: "Save as new version" }));
    await user.type(screen.getByRole("textbox", { name: "Version summary" }), "After{Enter}");

    const updated = getRecipe(bookDoc, recipe.id);
    assertNotValidationError(updated);
    const latest = updated.versions.at(-1);
    expect(updated.versions).toHaveLength(2);
    expect(latest?.description).toBe("After");
    expect(collectIngredientItems(latest?.sections ?? []).map((i) => i.ingredient_id)).toEqual([
      BUTTER,
    ]);
    expect(collectInstructions(latest?.sections ?? [])).toHaveLength(0);
    expect(mockNavigate).toHaveBeenCalledWith(`/recipes/${recipe.id}`);
  });

  it("saves what the completion page kept, when it kept something", async () => {
    const { recipe, version, session } = seedCompletedSession();
    saveSessionReview(bookDoc, session.id, {
      sections: version.sections,
      skipped_ids: [ITEM_MIX],
      estimated_time_seconds: 900,
      seconds_per_ingredient: 60,
    });
    const user = userEvent.setup();
    await setup();

    await user.click(card().getByRole("button", { name: "Save as new version" }));
    await user.type(screen.getByRole("textbox", { name: "Version summary" }), "After{Enter}");

    const updated = getRecipe(bookDoc, recipe.id);
    assertNotValidationError(updated);
    const latest = updated.versions.at(-1);
    expect(collectIngredientItems(latest?.sections ?? []).map((i) => i.ingredient_id)).toEqual([
      BUTTER,
      FLOUR,
    ]);
    expect(latest).toMatchObject({ estimated_time_seconds: 900, seconds_per_ingredient: 60 });
  });

  it("forbids reusing the recipe's name for a new recipe", async () => {
    seedCompletedSession();
    const user = userEvent.setup();
    await setup();

    await user.click(card().getByRole("button", { name: "Save as new recipe" }));

    expect(screen.getByRole("textbox", { name: "New recipe name" })).toHaveValue("Pancakes");
    expect(screen.getByRole("button", { name: "✔︎ Save" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/different from the current recipe/i);
  });

  it("saves a new recipe, with its first version, as one undo step", async () => {
    const { recipe } = seedCompletedSession();
    const user = userEvent.setup();
    await setup();
    const undoManager = createBookUndoManager(bookDoc);

    await user.click(card().getByRole("button", { name: "Save as new recipe" }));
    await user.type(screen.getByRole("textbox", { name: "New recipe name" }), " (copy){Enter}");

    const copy = getRecipes(bookDoc).find((r) => r.title === "Pancakes (copy)");
    expect(copy?.versions).toHaveLength(1);
    expect(copy?.versions[0]?.description).toBe(DEFAULT_VERSION_DESCRIPTION);
    expect(copy?.versions[0]?.seconds_per_ingredient).toBe(120);
    expect(mockNavigate).toHaveBeenCalledWith(`/recipes/${copy?.id}`);

    act(() => undoManager.undo());
    expect(getRecipes(bookDoc).map((r) => r.id)).toEqual([recipe.id]);
    undoManager.destroy();
  });
});

describe("DashboardPage — sessions in progress", () => {
  function inProgress() {
    return within(screen.getByRole("region", { name: "Sessions in progress" }));
  }

  it("says when there are none, and leaves completed sessions out", async () => {
    seedCompletedSession();
    await setup();

    expect(inProgress().getByText("No sessions in progress.")).toBeInTheDocument();
    expect(inProgress().queryByRole("article")).not.toBeInTheDocument();
  });

  it("shows progress and time left, and opens the session in a new tab", async () => {
    const { recipe, version } = seedRecipe();
    const session = createSession(bookDoc, recipe.id, version.id);
    updateSessionItemState(bookDoc, session.id, ITEM_BUTTER, { checked: true });
    updateSessionItemState(bookDoc, session.id, ITEM_FLOUR, { checked: false, skipped: true });
    await setup();

    // Two ingredients at 120s each of 840s are done, leaving the 10 minute step.
    expect(inProgress().getByRole("progressbar")).toHaveAttribute("aria-valuenow", "29");
    expect(inProgress().getByText("29% complete — about 10 minutes left")).toBeInTheDocument();
    const link = inProgress().getByRole("link", { name: "Pancakes" });
    expect(link).toHaveAttribute("href", `/sessions/${session.id}`);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("deletes a session in progress only once confirmed", async () => {
    const { recipe, version } = seedRecipe();
    const session = createSession(bookDoc, recipe.id, version.id);
    updateSessionItemState(bookDoc, session.id, ITEM_BUTTER, { checked: true });
    const user = userEvent.setup();
    await setup();

    await user.click(inProgress().getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "The session of Pancakes, with its checked items, will be deleted.",
    );
    await user.click(screen.getByRole("button", { name: "↩ Cancel" }));
    expect(getSessions(bookDoc)).toHaveLength(1);

    await user.click(inProgress().getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "✔︎ Delete" }));
    expect(getSessions(bookDoc)).toHaveLength(0);
    expect(inProgress().getByText("No sessions in progress.")).toBeInTheDocument();
    expect(getRecipes(bookDoc)).toHaveLength(1);
  });

  it("leaves out a session whose recipe was deleted", async () => {
    const { recipe, version } = seedRecipe();
    createSession(bookDoc, recipe.id, version.id);
    deleteRecipe(bookDoc, recipe.id);
    await setup();

    expect(inProgress().queryByRole("article")).not.toBeInTheDocument();
  });

  it("shows more on request", async () => {
    const { recipe, version } = seedRecipe();
    for (let i = 0; i <= HISTORY_PAGE_SIZE; i++) createSession(bookDoc, recipe.id, version.id);
    const user = userEvent.setup();
    await setup();

    expect(inProgress().getAllByRole("article")).toHaveLength(HISTORY_PAGE_SIZE);
    await user.click(screen.getByRole("button", { name: "Show more in progress" }));
    expect(inProgress().getAllByRole("article")).toHaveLength(HISTORY_PAGE_SIZE + 1);
  });
});

describe("DashboardPage — whose sessions", () => {
  /** A session started by `user`, completed or not. */
  function seedFor(user: UserId | undefined, title: string, done: boolean) {
    const { recipe, version } = seedRecipe(title);
    const session = createSession(bookDoc, recipe.id, version.id, user);
    if (done) completeSession(bookDoc, session.id, [ITEM_BUTTER, ITEM_FLOUR, ITEM_MIX]);
    return session;
  }

  it("lists only the user's own sessions, in progress and completed", async () => {
    seedFor(ADA, "Ada's pie", true);
    seedFor(ADA, "Ada's soup", false);
    seedFor(BOB, "Bob's pie", true);
    seedFor(BOB, "Bob's soup", false);
    mockUserId = ADA;
    await setup();

    expect(screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"))).toEqual([
      expect.stringMatching(/^Ada's soup, started/),
      expect.stringMatching(/^Ada's pie, completed/),
    ]);
  });

  it("lists sessions from before they named a user for everyone", async () => {
    seedFor(undefined, "Old pie", true);
    seedFor(BOB, "Bob's pie", true);
    mockUserId = ADA;
    await setup();

    expect(screen.getByRole("article", { name: /^Old pie,/ })).toBeInTheDocument();
    expect(screen.queryByRole("article", { name: /^Bob's pie,/ })).not.toBeInTheDocument();
  });

  it("counts only the user's own archived sessions", async () => {
    setSessionArchived(bookDoc, seedFor(ADA, "Ada's pie", true).id, true);
    setSessionArchived(bookDoc, seedFor(BOB, "Bob's pie", true).id, true);
    mockUserId = ADA;
    await setup();

    expect(screen.getByRole("button", { name: "Show archived (1)" })).toBeInTheDocument();
  });

  it("lists the recipes of every user", async () => {
    seedFor(BOB, "Bob's pie", true);
    mockUserId = ADA;
    await setup();

    const recipes = within(screen.getByRole("region", { name: "Updated recipes" }));
    expect(recipes.getByRole("link", { name: /Bob's pie/ })).toBeInTheDocument();
  });
});
