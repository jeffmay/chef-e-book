import { Router, type Request, type Response } from "express";
import type { AiRunner } from "../ai/aiRunner.ts";

export function createAiRouter(runner: AiRunner): Router {
  const router = Router();

  // GET /ai/status — whether the AI endpoints can answer right now
  router.get("/status", async (_req: Request, res: Response) => {
    res.json(await runner.status());
  });

  return router;
}
