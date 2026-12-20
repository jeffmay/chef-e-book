import type { RecipeCandidate } from "@recipe-book/shared";
import { type RecipeExtractor, RecipeExtractorError } from "../recipes/recipeExtractor.ts";

/** The recipe the fake finds on every page that has one. */
export const FAKE_WEB_RECIPE = {
  title: "Banana Bread",
  source_url: "https://recipes.example.com/banana-bread",
  ingredient_lines: [
    { raw: "2 cups flour", quantity: 2, unit: "cup", name: "flour" },
    { raw: "3 bananas", quantity: 3, name: "bananas" },
  ],
  steps: ["Mash the bananas into the flour.", "Bake for 60 minutes."],
  labels: [{ key: "category", value: "Breakfast" }],
} as const satisfies RecipeCandidate;

/**
 * Reads no page: every address has `FAKE_WEB_RECIPE`, except those with "nothing" in them, which
 * have no recipe. The end-to-end server answers with it. `urls` lists what it was asked for.
 */
export function fakeRecipeExtractor(): { extractor: RecipeExtractor; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    extractor: {
      async extract(url) {
        urls.push(url);
        if (url.includes("nothing")) {
          throw new RecipeExtractorError("no_recipe", "No recipe was found on that page.");
        }
        return structuredClone<RecipeCandidate>({
          ...FAKE_WEB_RECIPE,
          ingredient_lines: [...FAKE_WEB_RECIPE.ingredient_lines],
          steps: [...FAKE_WEB_RECIPE.steps],
          labels: [...FAKE_WEB_RECIPE.labels],
          source_url: url,
        });
      },
    },
  };
}
