import { readFile } from "node:fs/promises";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { type AdminAppDependencies, createRequireAdmin } from "./adminRequest.ts";
import { errorPage } from "./layout.ts";
import { createAdminPagesRouter } from "./pages/adminPages.ts";
import { createBookUserPagesRouter } from "./pages/bookUserPages.ts";
import { createGroupPagesRouter } from "./pages/groupPages.ts";
import { createJobPagesRouter } from "./pages/jobPages.ts";
import { createLicensePagesRouter } from "./pages/licensePages.ts";
import { createServerUserPagesRouter } from "./pages/serverUserPages.ts";
import { createLoginRouter } from "./pages/loginPages.ts";

export type { AdminAppDependencies } from "./adminRequest.ts";

const STYLESHEET = new URL("./admin.css", import.meta.url);

/** A proxy on the same machine, such as one that ends TLS in front of the console. */
export const DEFAULT_TRUST_PROXY = "loopback";

/**
 * The admin console, served on its own port (`ADMIN_PORT`) beside the sync server: server-rendered
 * pages and plain forms, no script. Every page but login and setup needs a console session.
 */
export function createAdminApp(deps: AdminAppDependencies): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", deps.trustProxy ?? DEFAULT_TRUST_PROXY);
  const stylesheet = readFile(STYLESHEET, "utf8");

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.set({
      "Content-Security-Policy":
        "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "X-Content-Type-Options": "nosniff",
      // Setup links carry a token, so the address never goes to another site. Not "no-referrer":
      // under it browsers post forms with `Origin: null`, which allowChange refuses
      "Referrer-Policy": "same-origin",
      "Cache-Control": "no-store",
    });
    next();
  });
  app.use(express.urlencoded({ extended: false, limit: "64kb" }));

  app.get("/healthz", async (_req: Request, res: Response) => {
    await deps.db.query("SELECT 1");
    res.json({ ok: true });
  });
  app.get("/assets/admin.css", async (_req: Request, res: Response) => {
    res
      .type("text/css")
      // Asked for again each time (answered 304 by its ETag), so a new build's styles show at once
      .set("Cache-Control", "no-cache")
      .send(await stylesheet);
  });

  app.use(createLoginRouter(deps));
  app.use(
    createRequireAdmin(deps),
    createAdminPagesRouter(deps),
    createBookUserPagesRouter(deps),
    createServerUserPagesRouter(deps),
    createGroupPagesRouter(deps),
    createLicensePagesRouter(deps),
    createJobPagesRouter(deps),
  );

  app.use((_req: Request, res: Response) => {
    res.status(404).send(errorPage("Not found", "There is no such page."));
  });
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error("Admin console error:", error);
    res.status(500).send(errorPage("Something went wrong", "The server could not do that."));
  });
  return app;
}
