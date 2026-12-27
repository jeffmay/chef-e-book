import { SESSION_USER_HEADER } from "@recipe-book/shared";
import type { MiddlewareHandler } from "hono";

/** Splits the comma-separated `CORS_ORIGINS` setting. */
export function parseCorsOrigins(value: string): string[] {
  return value
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter((origin) => origin !== "");
}

/**
 * Lets browser pages from the listed origins call the server. This only controls what a browser
 * will do on a page's behalf; it is not authentication.
 */
export function createCors(origins: readonly string[]): MiddlewareHandler {
  const allowed = new Set(origins);

  return async (c, next) => {
    c.header("Vary", "Origin", { append: true });
    const origin = c.req.header("Origin");
    if (origin !== undefined && allowed.has(origin)) {
      c.header("Access-Control-Allow-Origin", origin);
      c.header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      c.header(
        "Access-Control-Allow-Headers",
        `Content-Type, Authorization, ${SESSION_USER_HEADER}`,
      );
      // The web app sends its token cookies along (`credentials: "include"`).
      c.header("Access-Control-Allow-Credentials", "true");
      c.header("Access-Control-Max-Age", "600");
    }
    if (c.req.method === "OPTIONS") return c.body(null, 204);
    await next();
  };
}
