import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { Companion } from "../../types/companion.ts";
import { assembleRecipeExport, type AssembleResult } from "../assembleRecipeExport.ts";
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

/** A recipe read from a web page as a file the import takes, through the default ingest pipeline. */
export function buildWebRecipeExport(
  candidate: ReadonlyDeep<RecipeCandidate>,
  now: number,
): AssembleResult {
  return assembleRecipeExport([candidate], { source_label: webRecipeSource(candidate), now });
}
