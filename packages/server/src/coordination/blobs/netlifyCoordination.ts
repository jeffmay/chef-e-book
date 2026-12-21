import { getStore } from "@netlify/blobs";
import { createBlobCoordination } from "./blobCoordination.ts";
import { createBlobsVersionedStore } from "./versionedStore.ts";
import type { Coordination } from "../coordination.ts";

/** The Netlify Blobs store the coordination state lives in. */
export const COORDINATION_STORE_NAME = "chefe-coordination";

/**
 * `Coordination` shared through the site's Netlify Blobs, for `STORAGE_ENGINE=netlify-blobs`. The
 * Netlify `Store` is used directly as the `BlobsStore` the guarded adapter wraps.
 */
export function createNetlifyCoordination(siteId: string, token?: string): Coordination {
  const store = getStore({
    siteID: siteId,
    name: COORDINATION_STORE_NAME,
    ...(token !== undefined ? { token } : {}),
  });
  return createBlobCoordination(createBlobsVersionedStore(store));
}
