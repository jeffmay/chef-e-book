import {
  ExtractRecipeRequest,
  type ExtractRecipeResponse,
  type RecipeExtractor,
  RecipeExtractorError,
  type RecipeExtractorFailure,
} from "@recipe-book/shared";
import { isInvalid, validate } from "@recipe-book/shared/src/yjs/validation.ts";
import { Hono } from "hono";
import type { AuthServices } from "../auth/services.ts";
import { readBody } from "../http/readBody.ts";
import { createAuthenticate, type AuthEnv } from "../middleware/requireUser.ts";

/** The status each failure answers with. */
const FAILURE_STATUS = {
  no_recipe: 422,
  unavailable: 502,
  invalid_output: 502,
  timeout: 504,
} as const satisfies Record<RecipeExtractorFailure, number>;

/**
 * `POST /recipes/extract` `{ url }` — the recipe on a web page, as a `RecipeCandidate`
 * (`{ recipe }`). It only reads the page: the app turns the recipe into an import, which asks this
 * server's AI (`/ai`) to interpret it and matches it against the user's book. Requires a token, so
 * that the server is not an open relay to the service that reads the pages.
 */
export function createRecipesRoutes(auth: AuthServices, extractor: RecipeExtractor): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.use(
    createAuthenticate(
      {
        ring: auth.ring,
        issuer: auth.issuer,
        allowedOrigins: auth.allowed_origins,
        now: auth.now,
      },
      true,
    ),
  );

  routes.post("/extract", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = validate(ExtractRecipeRequest, read.body);
    if (isInvalid(body)) return c.json({ error: body.errors.summary }, 400);
    // Aborts when the client goes away before it has been answered, so the page read can stop
    const signal = c.req.raw.signal;
    try {
      const reply: ExtractRecipeResponse = { recipe: await extractor.extract(body.url, signal) };
      return c.json(reply);
    } catch (error) {
      if (signal.aborted) return new Response(null, { status: 499 });
      if (!(error instanceof RecipeExtractorError)) throw error;
      if (error.reason !== "no_recipe") console.warn("Could not read a recipe page:", error);
      return c.json({ error: error.message }, FAILURE_STATUS[error.reason]);
    }
  });

  return routes;
}
