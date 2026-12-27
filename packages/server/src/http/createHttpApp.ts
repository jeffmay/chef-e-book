import type { HttpBindings } from "@hono/node-server";
import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { Hono, type Context } from "hono";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createCors } from "../middleware/cors.ts";
import { createWellKnownRoutes, type WellKnownOptions } from "../routes/wellKnown.ts";

/**
 * Options for the Node adapter (`serve`, `getRequestListener`). By default it swaps the global
 * `Request` and `Response` for its own faster ones when it starts, which changes what
 * `RESPONSE_ALREADY_SENT` is depending on which module loaded first, and then the bridge to Express
 * writes headers twice. Keeping the platform's classes makes the bridge behave the same everywhere.
 */
export const NODE_ADAPTER_OPTIONS = { overrideGlobalObjects: false } as const;

/** What Node's HTTP server and Express apps both are: a function of a request and its response. */
export type NodeHandler = (req: IncomingMessage, res: ServerResponse) => void;

export type HttpAppOptions = {
  /** The web origins that may call the server (`CORS_ORIGINS`, already split). */
  corsOrigins: readonly string[];
  wellKnown: WellKnownOptions;
  /** Mounts the routes already moved to Hono; they answer before the bridge sees the request. */
  routes: (app: HttpApp) => void;
  /**
   * The routers not yet moved to Hono, still an Express app. Only works behind the Node adapter
   * (`serve`, `getRequestListener`), which gives the request's `incoming` and `outgoing`. It goes
   * when the last router moves (see `docs/serverless-plan.md`, PR 2).
   */
  legacy: NodeHandler;
};

/** The Hono app, whose bindings are what the Node adapter gives each request. */
export type HttpApp = Hono<{ Bindings: HttpBindings }>;

/**
 * The server's HTTP app: web-standard `Request` in, `Response` out, so the same routes can run on
 * Node, Deno or Netlify. Routes still written for Express are handed on by `bridgeToLegacy`.
 */
export function createHttpApp(options: HttpAppOptions): HttpApp {
  // Express matched `/books/` as well as `/books`, and clients may send either
  const app: HttpApp = new Hono({ strict: false });
  app.use(createCors(options.corsOrigins));
  app.route("/.well-known", createWellKnownRoutes(options.wellKnown));
  options.routes(app);
  app.all("*", bridgeToLegacy(options.legacy));
  return app;
}

/**
 * Hands a request to an Express app and waits for it to answer. Headers already set on the
 * response (by CORS) are written first, since the Express app answers on the Node response itself.
 */
function bridgeToLegacy(legacy: NodeHandler) {
  return async (c: Context<{ Bindings: HttpBindings }>): Promise<Response> => {
    // Without the Node adapter (`app.request()` in a test) there is no Node response to hand over
    const bindings: Partial<HttpBindings> | undefined = c.env;
    if (bindings?.incoming === undefined || bindings.outgoing === undefined) {
      return c.text("The legacy routes only run behind the Node adapter.", 500);
    }
    const { incoming, outgoing } = bindings;
    c.res.headers.forEach((value, name) => outgoing.setHeader(name, value));
    const answered = new Promise<void>((resolve) => {
      outgoing.once("close", resolve);
    });
    legacy(incoming, outgoing);
    await answered;
    return RESPONSE_ALREADY_SENT;
  };
}
