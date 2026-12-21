import { type AdminApp, openDb } from "@recipe-book/admin";
import { createNetlifyCoordination } from "../coordination/blobs/netlifyCoordination.ts";
import { blobsTokenFrom } from "../storage/blobsToken.ts";
import { createNetlifyStores } from "../storage/netlifyStores.ts";
import { type Env, FUNCTION_POOL_MAX, functionConfig } from "./apiEnv.ts";
import { openConsoleApp } from "./openConsoleApp.ts";

/** Netlify names the visitor in this header and ignores one a client sends. */
export const NETLIFY_CLIENT_IP = "x-nf-client-connection-ip";

/**
 * The console from a function's settings: those of the API function (`PUBLIC_URL`, `CORS_ORIGINS`,
 * `DATABASE_URL` ...), `ADMIN_PUBLIC_URL` (required: it is the one origin the console accepts
 * changes from, and its default is a local address), and, when the console is its own Netlify site
 * (its own address, away from the app's), `NETLIFY_PROJECT_ID` of the site that owns the data and a
 * `NETLIFY_BLOBS_TOKEN` that can open its Blobs. Never migrates.
 */
export async function openConsoleAppFromEnv(env: Env): Promise<AdminApp> {
  if (env["ADMIN_PUBLIC_URL"] === undefined || env["ADMIN_PUBLIC_URL"] === "") {
    throw new Error("The console needs ADMIN_PUBLIC_URL, the address admins reach it at");
  }
  const config = functionConfig(env);
  const token = blobsTokenFrom(env);
  const stores = createNetlifyStores(config.NETLIFY_PROJECT_ID, token);
  return openConsoleApp({
    config,
    db: openDb(config.DATABASE_URL, { pool_max: FUNCTION_POOL_MAX }),
    stores: { ...stores, server_keys: stores.server_keys() },
    coordination: createNetlifyCoordination(config.NETLIFY_PROJECT_ID, token),
    clientAddress: (request) => request.headers.get(NETLIFY_CLIENT_IP) ?? undefined,
  });
}
