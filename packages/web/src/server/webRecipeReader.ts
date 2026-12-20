import {
  createJustTheRecipeExtractor,
  type RecipeCandidate,
  RecipeExtractorError,
} from "@recipe-book/shared";
import type { LinkedServersStore } from "../hooks/useLinkedServers.ts";

/**
 * Where this app asks JustTheRecipe. Browsers may not call it directly (it allows no other origin),
 * so whatever serves the app forwards this one path to it: `public/_redirects` on Netlify, and the
 * proxy in `vite.config.ts` in development.
 */
export const JUST_THE_RECIPE_PATH = "/just-the-recipe";

const justTheRecipe = createJustTheRecipeExtractor({ endpoint: JUST_THE_RECIPE_PATH });

export type WebRecipeResult = { ok: true; recipe: RecipeCandidate } | { ok: false; error: string };

/**
 * The recipe on the web page at `url` (checked by `parseRecipeUrl`), read without a sync server.
 * When JustTheRecipe cannot be reached from here, such as on a host that does not forward to it, a
 * linked server the user is logged in to asks instead. `undefined` once `signal` aborts.
 */
export async function readWebRecipe(
  url: string,
  linked: Pick<LinkedServersStore, "servers" | "apiFor"> | undefined,
  signal: AbortSignal,
): Promise<WebRecipeResult | undefined> {
  let failure: RecipeExtractorError;
  try {
    const recipe = await justTheRecipe.extract(url, signal);
    // The caller may have given up just as the answer came
    return signal.aborted ? undefined : { ok: true, recipe };
  } catch (error) {
    if (signal.aborted) return undefined;
    if (!(error instanceof RecipeExtractorError)) throw error;
    failure = error;
  }
  // It answered, or it is slow: a server would only be told the same
  const final = failure.reason === "no_recipe" || failure.reason === "timeout";
  const server = linked?.servers.find((entry) => entry.status.state !== "logged_out");
  if (!final && linked !== undefined && server !== undefined) {
    console.warn(`Could not read a web page from here, asking ${server.server}:`, failure);
    const result = await linked.apiFor(server.server).extractRecipe({ url }, signal);
    if (signal.aborted) return undefined;
    if (result.ok) return { ok: true, recipe: result.value.recipe };
    if (result.status === 422) return { ok: false, error: result.error };
    console.warn(`${server.server} could not read the web page either: ${result.error}`);
  }
  return { ok: false, error: failure.message };
}
