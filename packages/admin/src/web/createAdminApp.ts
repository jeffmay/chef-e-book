import { readFile } from "node:fs/promises";
import { Hono } from "hono";
import { etag } from "hono/etag";
import { type AdminAppDependencies, createRequireAdmin } from "./adminRequest.ts";
import { clientAddressBehind } from "./clientAddress.ts";
import { type AdminEnv, adminExchange, adminMiddleware } from "./http.ts";
import { errorPage } from "./layout.ts";
import { createAdminPagesRouter } from "./pages/adminPages.ts";
import { createBookUserPagesRouter } from "./pages/bookUserPages.ts";
import { createGroupPagesRouter } from "./pages/groupPages.ts";
import { createJobPagesRouter } from "./pages/jobPages.ts";
import { createLicensePagesRouter } from "./pages/licensePages.ts";
import { createWorkerPagesRouter } from "./pages/workerPages.ts";
import { createServerUserPagesRouter } from "./pages/serverUserPages.ts";
import { createLoginRouter } from "./pages/loginPages.ts";

export type { AdminAppDependencies } from "./adminRequest.ts";

/** The console as a web-standard app: `app.fetch(request)`. */
export type AdminApp = Hono<AdminEnv>;

const STYLESHEET = new URL("./admin.css", import.meta.url);

/** A proxy on the same machine, such as one that ends TLS in front of the console. */
export const DEFAULT_TRUST_PROXY = "loopback";

/** What every answer carries. */
const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; style-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  // Setup links carry a token, so the address never goes to another site. Not "no-referrer":
  // under it browsers post forms with `Origin: null`, which allowChange refuses
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
} as const;

/**
 * The admin console: server-rendered pages and plain forms, no script. Every page but login and
 * setup needs a console session. It is a web-standard Hono app (`app.fetch(request)`), served on its
 * own port (`ADMIN_PORT`) beside the sync server or as a Netlify function.
 */
export function createAdminApp(deps: AdminAppDependencies): AdminApp {
  const app = new Hono<AdminEnv>({ strict: false });
  // Read on the first request, so a bundle that moved the file fails that page, not the whole app
  let stylesheet: Promise<string> | undefined;
  const clientAddress =
    deps.clientAddress ?? clientAddressBehind(deps.trustProxy ?? DEFAULT_TRUST_PROXY);

  app.use(adminExchange(clientAddress, SECURITY_HEADERS));

  app.get("/healthz", async (c) => {
    await deps.db.query("SELECT 1");
    return c.json({ ok: true }, 200, SECURITY_HEADERS);
  });
  // Asked for again each time (answered 304 by its ETag), so a new build's styles show at once
  app.get("/assets/admin.css", etag(), async (c) =>
    c.body(await (stylesheet ??= readFile(STYLESHEET, "utf8")), 200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "no-cache",
    }),
  );

  app.route("/", createLoginRouter(deps).hono);
  app.use(adminMiddleware(createRequireAdmin(deps)));
  app.route("/", createAdminPagesRouter(deps).hono);
  app.route("/", createBookUserPagesRouter(deps).hono);
  app.route("/", createServerUserPagesRouter(deps).hono);
  app.route("/", createGroupPagesRouter(deps).hono);
  app.route("/", createLicensePagesRouter(deps).hono);
  app.route("/", createJobPagesRouter(deps).hono);
  app.route("/", createWorkerPagesRouter(deps).hono);

  app.notFound((c) => {
    const { res } = c.get("exchange");
    res.status(404).send(errorPage("Not found", "There is no such page."));
    return res.finish();
  });
  app.onError((error, c) => {
    console.error("Admin console error:", error);
    // The exchange may not exist if the error came before it was made
    return c.html(
      errorPage("Something went wrong", "The server could not do that."),
      500,
      SECURITY_HEADERS,
    );
  });
  return app;
}
