import express, { type Express, type Request, type Response } from "express";
import type { Db } from "../db/db.ts";

export type AdminAppDependencies = {
  db: Db;
  now?: () => number;
};

/**
 * The admin console, served on its own port (`ADMIN_PORT`) beside the sync server. Its pages arrive
 * with the console shell; until then it only answers whether it is up.
 */
export function createAdminApp(deps: AdminAppDependencies): Express {
  const app = express();
  app.disable("x-powered-by");

  app.get("/healthz", async (_req: Request, res: Response) => {
    await deps.db.query("SELECT 1");
    res.json({ ok: true });
  });

  return app;
}
