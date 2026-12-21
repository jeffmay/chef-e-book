import type { HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { createCors } from "../middleware/cors.ts";
import { createWellKnownRoutes, type WellKnownOptions } from "../routes/wellKnown.ts";

/**
 * Options for the Node adapter (`serve`, `getRequestListener`). By default it swaps the global
 * `Request` and `Response` for its own faster ones when it starts, which changes what every other
 * piece of code (and every test) in the process gets from `new Response()`. Keeping the platform's
 * classes means the server behaves the same under Node, Deno and Netlify.
 */
export const NODE_ADAPTER_OPTIONS = { overrideGlobalObjects: false } as const;

export type HttpAppOptions = {
  /** The web origins that may call the server (`CORS_ORIGINS`, already split). */
  corsOrigins: readonly string[];
  wellKnown: WellKnownOptions;
  /** Mounts the server's routes, after CORS and `/.well-known`. */
  routes: (app: HttpApp) => void;
};

/** The Hono app, whose bindings are what the Node adapter gives each request. */
export type HttpApp = Hono<{ Bindings: HttpBindings }>;

/**
 * The server's HTTP app: web-standard `Request` in, `Response` out, so the same routes can run on
 * Node, Deno or Netlify.
 */
export function createHttpApp(options: HttpAppOptions): HttpApp {
  // Clients may send `/books/` as well as `/books`
  const app: HttpApp = new Hono({ strict: false });
  app.use(createCors(options.corsOrigins));
  app.route("/.well-known", createWellKnownRoutes(options.wellKnown));
  options.routes(app);
  return app;
}
