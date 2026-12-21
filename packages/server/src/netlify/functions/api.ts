/**
 * Everything the edge does not serve, as a Netlify Function (docs/serverless-plan.md PR 7): login,
 * tokens, users, Server AI, recipe reading, the key set, and `GET /books/:id/access` (which needs
 * the admin database). `/sync` and the rest of `/books` are the edge function's (or, without it,
 * `../fallback-functions/sync.ts`'s), so no path is claimed twice. Deployed as a bundle
 * (`../build.ts`) when the site has `CHEFE_BACKEND=on`.
 */
import { openApiAppFromEnv } from "../../api/apiEnv.ts";
import type { ApiApp } from "../../api/openApiApp.ts";

let opening: Promise<ApiApp> | undefined;

export default async function handler(request: Request): Promise<Response> {
  // Opened on the first request and kept while the instance is warm. A failed open (a missing
  // setting, a database that cannot be reached) is forgotten, so the next request tries again.
  opening ??= openApiAppFromEnv(process.env).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return (await opening).handle(request);
}

export const config = {
  path: [
    "/auth/*",
    "/oauth/*",
    "/users",
    "/users/*",
    "/server-user",
    "/server-user/*",
    // Not `/recipes/*`: the web app's pages live there
    "/recipes/extract",
    "/ai",
    "/ai/*",
    "/.well-known/*",
    "/books/:book_id/access",
  ],
};
