import { isInvalid, validate } from "../../yjs/validation.ts";
import { JustTheRecipeResponse, justTheRecipeToCandidate } from "./justTheRecipe.ts";
import { type RecipeExtractor, RecipeExtractorError } from "./recipeExtractor.ts";

/**
 * JustTheRecipe reads a recipe page (its structured data, or the page itself) and answers with the
 * recipe in one standard shape, whatever the site. Only the page's address is sent to it.
 */
export const JUST_THE_RECIPE_URL = "https://www.justtherecipe.com/extractRecipeAtUrl";

/** How long to wait. A page it has not read before takes a few seconds. */
export const JUST_THE_RECIPE_TIMEOUT_MS = 30_000;

export type JustTheRecipeOptions = Readonly<{
  /** Where to ask, for an app that reaches JustTheRecipe through its own host. */
  endpoint?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}>;

/** A `RecipeExtractor` that asks JustTheRecipe: used by the sync server and by the web app. */
export function createJustTheRecipeExtractor(options: JustTheRecipeOptions = {}): RecipeExtractor {
  const timeoutMs = options.timeoutMs ?? JUST_THE_RECIPE_TIMEOUT_MS;
  const endpoint = options.endpoint ?? JUST_THE_RECIPE_URL;
  const send: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  async function ask(url: string, signal: AbortSignal): Promise<unknown> {
    const response = await send(`${endpoint}?${new URLSearchParams({ url })}`, {
      signal,
      headers: { Accept: "application/json" },
      // Through the app's own host a browser would add the app's cookies, which are not for it
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    // It answers 404 for a page without a recipe, and 400 for an address it will not read
    if (response.status === 404 || response.status === 400) {
      throw new RecipeExtractorError("no_recipe", "No recipe was found on that page.");
    }
    if (!response.ok) {
      throw new RecipeExtractorError(
        "unavailable",
        `JustTheRecipe could not read that page (it answered ${response.status}).`,
      );
    }
    return await response.json();
  }

  return {
    async extract(url, signal) {
      const deadline = AbortSignal.timeout(timeoutMs);
      let body: unknown;
      try {
        body = await ask(url, signal ? AbortSignal.any([signal, deadline]) : deadline);
      } catch (error) {
        if (error instanceof RecipeExtractorError) throw error;
        // The caller gave up; hand their reason back rather than calling it a failure
        signal?.throwIfAborted();
        if (deadline.aborted) {
          throw new RecipeExtractorError(
            "timeout",
            "JustTheRecipe took too long to read that page.",
            {
              cause: error,
            },
          );
        }
        if (error instanceof SyntaxError) {
          throw new RecipeExtractorError(
            "invalid_output",
            "JustTheRecipe did not answer with JSON.",
            {
              cause: error,
            },
          );
        }
        throw new RecipeExtractorError("unavailable", "JustTheRecipe could not be reached.", {
          cause: error,
        });
      }
      const answer = validate(JustTheRecipeResponse, body, { dataFrom: "JustTheRecipe" });
      if (isInvalid(answer)) {
        throw new RecipeExtractorError(
          "invalid_output",
          "JustTheRecipe's answer for that page could not be understood.",
          { cause: answer },
        );
      }
      const recipe = justTheRecipeToCandidate(answer, url);
      if (recipe === undefined) {
        throw new RecipeExtractorError("no_recipe", "No recipe was found on that page.");
      }
      return recipe;
    },
  };
}
