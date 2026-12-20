import type { RecipeCandidate } from "../recipeCandidate.ts";

/** Why a page gave no recipe: there is none on it, or the service that reads pages failed. */
export type RecipeExtractorFailure = "no_recipe" | "unavailable" | "timeout" | "invalid_output";

export class RecipeExtractorError extends Error {
  public readonly reason: RecipeExtractorFailure;

  public constructor(reason: RecipeExtractorFailure, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RecipeExtractorError";
    this.reason = reason;
  }
}

/** Reads the recipe on a web page. The seam tests (and another service) replace. */
export type RecipeExtractor = {
  /**
   * The recipe at `url` (checked by `RecipeUrl`). Rejects with a `RecipeExtractorError`, or with
   * the reason of `signal` when the caller gave up.
   */
  extract(url: string, signal?: AbortSignal): Promise<RecipeCandidate>;
};
