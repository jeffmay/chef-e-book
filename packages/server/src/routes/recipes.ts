import { ExtractRecipeRequest, type ExtractRecipeResponse } from "@recipe-book/shared";
import { isInvalid, validate } from "@recipe-book/shared/src/yjs/validation.ts";
import { Router, type Request, type Response } from "express";
import type { AuthServices } from "../auth/services.ts";
import { createAuthenticate } from "../middleware/requireUser.ts";
import {
  type RecipeExtractor,
  RecipeExtractorError,
  type RecipeExtractorFailure,
} from "../recipes/recipeExtractor.ts";
import { abortOnDisconnect } from "./abortOnDisconnect.ts";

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
export function createRecipesRouter(auth: AuthServices, extractor: RecipeExtractor): Router {
  const router = Router();
  router.use(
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

  router.post("/extract", async (req: Request, res: Response) => {
    const body = validate(ExtractRecipeRequest, req.body);
    if (isInvalid(body)) {
      res.status(400).json({ error: body.errors.summary });
      return;
    }
    const signal = abortOnDisconnect(res);
    try {
      const reply: ExtractRecipeResponse = { recipe: await extractor.extract(body.url, signal) };
      res.json(reply);
    } catch (error) {
      if (signal.aborted) return;
      if (!(error instanceof RecipeExtractorError)) throw error;
      if (error.reason !== "no_recipe") console.warn("Could not read a recipe page:", error);
      res.status(FAILURE_STATUS[error.reason]).json({ error: error.message });
    }
  });

  return router;
}
