import { InterpretInstructionsRequest, OrganizeIngredientsRequest } from "@recipe-book/shared";
import { isInvalid, validate } from "@recipe-book/shared/src/yjs/validation.ts";
import { Router, type Request, type Response } from "express";
import { AiRunnerError, type AiRunner } from "../ai/aiRunner.ts";
import { interpretInstructions } from "../ai/prompts/interpretInstructions.ts";
import { organizeIngredients } from "../ai/prompts/organizeIngredients.ts";

/** Aborts when the client goes away before it has been answered, so the model stops working. */
function abortOnDisconnect(res: Response): AbortSignal {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

async function answer(res: Response, work: (signal: AbortSignal) => Promise<object>) {
  const signal = abortOnDisconnect(res);
  try {
    res.json(await work(signal));
  } catch (error) {
    if (signal.aborted) return;
    if (!(error instanceof AiRunnerError)) throw error;
    console.warn("AI request failed:", error);
    res.status(503).json({ error: error.message, reason: error.reason });
  }
}

export function createAiRouter(runner: AiRunner): Router {
  const router = Router();

  // GET /ai/status — whether the AI endpoints can answer right now
  router.get("/status", async (_req: Request, res: Response) => {
    res.json(await runner.status());
  });

  // POST /ai/organize-ingredients — suggests parents for the ingredients in the body
  router.post("/organize-ingredients", async (req: Request, res: Response) => {
    const body = validate(OrganizeIngredientsRequest, req.body);
    if (isInvalid(body)) {
      res.status(400).json({ error: body.errors.summary });
      return;
    }
    await answer(res, async (signal) => ({
      suggestions: await organizeIngredients(runner, body.items, signal),
    }));
  });

  // POST /ai/interpret-instructions — reads steps out of one recipe's blocks of text
  router.post("/interpret-instructions", async (req: Request, res: Response) => {
    const body = validate(InterpretInstructionsRequest, req.body);
    if (isInvalid(body)) {
      res.status(400).json({ error: body.errors.summary });
      return;
    }
    await answer(res, async (signal) => ({
      blocks: await interpretInstructions(runner, body, signal),
    }));
  });

  return router;
}
