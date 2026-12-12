import { SESSION_USER_HEADER } from "@recipe-book/shared";
import type { NextFunction, Request, RequestHandler, Response } from "express";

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
export function createCors(origins: readonly string[]): RequestHandler {
  const allowed = new Set(origins);

  return (req: Request, res: Response, next: NextFunction) => {
    res.vary("Origin");
    const origin = req.headers.origin;
    if (origin !== undefined && allowed.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        `Content-Type, Authorization, ${SESSION_USER_HEADER}`,
      );
      // The web app sends its token cookies along (`credentials: "include"`).
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  };
}
