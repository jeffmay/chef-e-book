import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { Companion } from "../../types/companion.ts";
import { assembleRecipeExport, type AssembleResult } from "../assembleRecipeExport.ts";
import {
  convertQuantityStep,
  decodeEntitiesStep,
  type IngredientStep,
  mapUnitStep,
  recoverNameStep,
} from "../pipeline/ingredientSteps.ts";
import { RecipeCandidate } from "../recipeCandidate.ts";
import { RecipeUrl } from "./recipeUrl.ts";

/** `POST /recipes/extract`: the page to read a recipe from. */
export const ExtractRecipeRequest = Companion(
  "ExtractRecipeRequest",
  type({ url: RecipeUrl.type }),
);
export type ExtractRecipeRequest = typeof ExtractRecipeRequest.type.infer;

export const ExtractRecipeResponse = Companion(
  "ExtractRecipeResponse",
  type({ recipe: RecipeCandidate.type }),
);
export type ExtractRecipeResponse = typeof ExtractRecipeResponse.type.infer;

/** What a recipe from a web page is said to come from: its site, else "a web page". */
export function webRecipeSource(candidate: ReadonlyDeep<RecipeCandidate>): string {
  const url = candidate.source_url;
  return url !== undefined && URL.canParse(url) ? new URL(url).hostname : "a web page";
}

/**
 * What a web page's ingredient lines need to become rows, and nothing more: characters decoded, the
 * unit and amount in the book's own form, and a name for a line without one. The default chain's
 * other steps repair what a dataset's parser broke, which would change what the page says.
 */
const WEB_INGREDIENT_STEPS = [
  decodeEntitiesStep,
  mapUnitStep,
  recoverNameStep,
  convertQuantityStep,
] as const satisfies readonly IngredientStep[];

/**
 * A recipe read from a web page as a file the import takes: one recipe with one `RecipeVersion` that
 * says what the page says, and the ingredients and labels that version names. Every place that reads
 * web recipes converts them here. Nothing is interpreted: the method's steps stay text, word for
 * word, and the ingredients keep their names and order. The server's AI can work on the result
 * afterwards, when the person importing asks for it.
 */
export function buildWebRecipeExport(
  candidate: ReadonlyDeep<RecipeCandidate>,
  now: number,
): AssembleResult {
  return assembleRecipeExport(
    [candidate],
    { source_label: webRecipeSource(candidate), now },
    { ingredient_steps: WEB_INGREDIENT_STEPS },
  );
}
