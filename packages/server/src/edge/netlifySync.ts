/**
 * SPIKE (docs/serverless-plan.md PR 4): `POST /sync` as a Netlify Edge Function. Not deployed:
 * nothing points `netlify.toml` at this file yet; PR 6 does the real wiring. It checks tokens with
 * public keys only (PR 5) and is here so the import graph and the handler's shape are tested, and
 * so the measurements in `src/bench/edgeBench.ts` describe code that exists.
 *
 * Unverified on Deno: this has only run under Node (see the plan's "Spike results").
 */
import { ServerUrl } from "@recipe-book/shared";
import { createBlobCoordination } from "../coordination/blobs/blobCoordination.ts";
import { COORDINATION_STORE_NAME } from "../coordination/blobs/netlifyCoordination.ts";
import { createBlobsVersionedStore } from "../coordination/blobs/versionedStore.ts";
import { getStore } from "@netlify/blobs";
import { createVerifyKeyReader } from "../auth/verifyKeys.ts";
import { parseCorsOrigins } from "../middleware/cors.ts";
import { NetlifyBlobStore } from "../storage/netlifyBlobs.ts";
import { createSyncApp } from "./createSyncApp.ts";

/** The edge runtime's global; only the part this file reads. */
declare const Netlify: { env: { get(name: string): string | undefined } };

function setting(name: string): string {
  const value = Netlify.env.get(name);
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

async function build() {
  const siteId = setting("NETLIFY_PROJECT_ID");
  const issuer = ServerUrl.type.assert(setting("PUBLIC_URL"));
  const store = (name: string, prefix = "") => new NetlifyBlobStore(siteId, name, prefix);
  // Public keys only: the seeds' store (`chefe-server_keys`) is never opened here, and the Node
  // side publishes the keys (`loadAndPublishSigningKeys`) before it signs with a new one.
  const keys = createVerifyKeyReader(store("chefe-public_keys"));
  return createSyncApp({
    issuer,
    corsOrigins: parseCorsOrigins(setting("CORS_ORIGINS")),
    stores: {
      books: store("recipe-books", "book-"),
      users: store("chefe-users"),
      book_access: store("chefe-book_access"),
    },
    ring: () => keys.ring(),
    reloadRing: () => keys.reload(),
    coordination: createBlobCoordination(
      createBlobsVersionedStore(getStore({ siteID: siteId, name: COORDINATION_STORE_NAME })),
    ),
  });
}

let built: ReturnType<typeof build> | undefined;

export default async function handler(request: Request): Promise<Response> {
  built ??= build();
  try {
    return (await built).app.fetch(request);
  } catch (error) {
    built = undefined;
    throw error;
  }
}

export const config = { path: "/sync" };
