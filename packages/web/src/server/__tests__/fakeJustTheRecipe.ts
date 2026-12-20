import type { JustTheRecipeResponse } from "@recipe-book/shared";
import { vi } from "vitest";
import { JUST_THE_RECIPE_PATH } from "../webRecipeReader.ts";

export const FAKE_PAGE = "https://recipes.example.com/banana-bread";

/** What JustTheRecipe answers for `FAKE_PAGE`. */
export const FAKE_ANSWER = {
  name: "Banana Bread",
  sourceUrl: FAKE_PAGE,
  ingredients: [{ name: "flour" }],
  instructions: [{ type: "step", text: "Mix. Bake for 60 minutes." }],
} satisfies JustTheRecipeResponse;

/**
 * Stands in for `fetch`, with JustTheRecipe behind the app's own path: it knows the recipe on
 * `FAKE_PAGE` and finds none on any other. Undo it with `vi.unstubAllGlobals()`.
 */
export function stubJustTheRecipe() {
  const stub = vi.fn<typeof fetch>(async (input) => {
    const asked = new URL(String(input), "https://app.example.com");
    if (asked.pathname !== JUST_THE_RECIPE_PATH) throw new TypeError(`Unexpected ${asked.href}`);
    return asked.searchParams.get("url") === FAKE_PAGE
      ? Response.json(FAKE_ANSWER)
      : new Response("Unable to find a valid recipe at the given URL.", { status: 404 });
  });
  vi.stubGlobal("fetch", stub);
  return stub;
}
