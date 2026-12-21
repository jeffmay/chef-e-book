/**
 * SPIKE (docs/serverless-plan.md PR 4): `POST /sync` as a Netlify Edge Function. Not deployed:
 * nothing points `netlify.toml` at this file yet, and PR 5 (public-keys-only verification) and PR 6
 * (the real wiring) come first. It is here so the import graph and the handler's shape are
 * checked, and so the measurements in `src/bench/edgeBench.ts` describe code that exists.
 *
 * Unverified on Deno: this has only run under Node (see the plan's "Spike results").
 */
import { ServerUrl } from "@recipe-book/shared";
import { createBlobCoordination } from "../coordination/blobs/blobCoordination.ts";
import { COORDINATION_STORE_NAME } from "../coordination/blobs/netlifyCoordination.ts";
import { createBlobsVersionedStore } from "../coordination/blobs/versionedStore.ts";
import { getStore } from "@netlify/blobs";
import { loadSigningKeys, signingKeyOptions, type SigningKeyRing } from "../auth/signingKeys.ts";
import { parseCorsOrigins } from "../middleware/cors.ts";
import { NetlifyBlobStore } from "../storage/netlifyBlobs.ts";
import { createSyncApp } from "./createSyncApp.ts";

/** The edge runtime's global; only the part this file reads. */
declare const Netlify: { env: { get(name: string): string | undefined } };

const KEY_REFRESH_MS = 60 * 60 * 1000;

function setting(name: string): string {
  const value = Netlify.env.get(name);
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
}

async function build() {
  const siteId = setting("NETLIFY_PROJECT_ID");
  const issuer = ServerUrl.type.assert(setting("PUBLIC_URL"));
  const store = (name: string, prefix = "") => new NetlifyBlobStore(siteId, name, prefix);
  // TODO(PR 5): this ring holds the signing seeds, which the edge must not read. PR 5 gives it a
  // store of public keys only; `loadSigningKeys` here would also create or rotate keys.
  const keyStore = store("chefe-server_keys");
  const keyOptions = signingKeyOptions(
    Number(Netlify.env.get("TOKEN_KEY_ROTATION_DAYS") ?? "90"),
    Number(Netlify.env.get("ACCESS_TOKEN_TTL_SECONDS") ?? "3600"),
  );
  let ring: SigningKeyRing = await loadSigningKeys(keyStore, keyOptions);
  let loadedAt = Date.now();
  return createSyncApp({
    issuer,
    corsOrigins: parseCorsOrigins(setting("CORS_ORIGINS")),
    stores: {
      books: store("recipe-books", "book-"),
      users: store("chefe-users"),
      book_access: store("chefe-book_access"),
    },
    ring: () => {
      // Read on use: an instance that lives past the refresh interval picks up a rotated key
      if (Date.now() - loadedAt > KEY_REFRESH_MS) {
        loadedAt = Date.now();
        loadSigningKeys(keyStore, keyOptions).then(
          (next) => (ring = next),
          (e: unknown) => console.error("Could not refresh the token signing keys", e),
        );
      }
      return ring;
    },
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
