/**
 * The admin console as a Netlify Function (docs/serverless-plan.md PR 8). It answers every path of
 * the site it is deployed to, so it belongs on a site of its own, at `ADMIN_PUBLIC_URL`; that site's
 * `functions` names this folder, which holds this file alone. Inert until `netlify.toml` points
 * there (PR 13).
 */
import type { AdminApp } from "@recipe-book/admin";
import { openConsoleAppFromEnv } from "../../api/consoleEnv.ts";

let opening: Promise<AdminApp> | undefined;

export default async function handler(request: Request): Promise<Response> {
  // Opened on the first request and kept while the instance is warm; a failed open is forgotten
  opening ??= openConsoleAppFromEnv(process.env).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return (await opening).fetch(request);
}

export const config = { path: "/*" };
