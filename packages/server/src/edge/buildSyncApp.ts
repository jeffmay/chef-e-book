import { getStore } from "@netlify/blobs";
import { ServerUrl } from "@recipe-book/shared";
import { createVerifyKeyReader } from "../auth/verifyKeys.ts";
import { createBlobCoordination } from "../coordination/blobs/blobCoordination.ts";
import { COORDINATION_STORE_NAME } from "../coordination/blobs/netlifyCoordination.ts";
import { createBlobsVersionedStore } from "../coordination/blobs/versionedStore.ts";
import { parseCorsOrigins } from "../middleware/cors.ts";
import { NetlifyBlobStore } from "../storage/netlifyBlobs.ts";
import { createSyncApp } from "./createSyncApp.ts";

/** Where settings come from: `Netlify.env` on the edge, `process.env` in a function. */
export type EnvSource = { get(name: string): string | undefined };

function setting(env: EnvSource, name: string): string {
  const value = env.get(name);
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

/**
 * The sync app over the site's Netlify Blobs: documents, accounts and access lists, the blob-backed
 * locks, and the public keys the Node side published (never the seeds' store, which is not opened
 * here). The edge function and the Node fallback differ only in the `env` they pass.
 *
 * Settings: `NETLIFY_PROJECT_ID`, `PUBLIC_URL` (the token issuer, as on the Node server),
 * `CORS_ORIGINS`, and optionally `SERVER_TIMING=1` to add a `Server-Timing` header.
 */
export function buildSyncApp(env: EnvSource): ReturnType<typeof createSyncApp> {
  const siteId = setting(env, "NETLIFY_PROJECT_ID");
  const issuer = ServerUrl.type.assert(setting(env, "PUBLIC_URL"));
  const store = (name: string, prefix = "") => new NetlifyBlobStore(siteId, name, prefix);
  const keys = createVerifyKeyReader(store("chefe-public_keys"));
  return createSyncApp({
    issuer,
    corsOrigins: parseCorsOrigins(setting(env, "CORS_ORIGINS")),
    stores: {
      books: store("recipe-books", "book-"),
      users: store("chefe-users"),
      auth_state: store("chefe-auth_state"),
      book_access: store("chefe-book_access"),
    },
    ring: () => keys.ring(),
    reloadRing: () => keys.reload(),
    coordination: createBlobCoordination(
      createBlobsVersionedStore(getStore({ siteID: siteId, name: COORDINATION_STORE_NAME })),
    ),
    timing: env.get("SERVER_TIMING") === "1",
  });
}
