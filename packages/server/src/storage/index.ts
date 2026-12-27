import { parseServerConfig, type StorageEngine } from "../config.ts";
import { blobsTokenFrom } from "./blobsToken.ts";
import { LocalFileStore } from "./localFile.ts";
import { LocalMemoryStore } from "./localMemory.ts";
import { NetlifyBlobStore } from "./netlifyBlobs.ts";
import type { DocumentStore } from "./types.ts";

export type { DocumentStore };
export { assertSafeKey } from "./types.ts";

/**
 * What a store holds. Books keep the layout they had before namespaces existed (`./data/<id>.yjs`,
 * Netlify store `recipe-books`), so no data moves; every other namespace gets its own folder or
 * Netlify store. `server_keys` holds secrets (signing seeds); `public_keys` holds only what the edge
 * may read, which is why they are two stores.
 */
export type StoreNamespace =
  "books" | "users" | "server_keys" | "public_keys" | "book_access" | "auth_state";

export function createDocumentStore(
  engine?: StorageEngine,
  namespace: StoreNamespace = "books",
): DocumentStore {
  const storageEngine = engine ?? parseServerConfig(process.env).STORAGE_ENGINE;

  switch (storageEngine) {
    case "local-file":
      return namespace === "books"
        ? new LocalFileStore("./data")
        : new LocalFileStore(`./data/${namespace}`, ".bin");
    case "netlify-blobs": {
      const projectId = parseServerConfig(process.env).NETLIFY_PROJECT_ID;
      if (!projectId) {
        throw new Error("NETLIFY_PROJECT_ID is required when STORAGE_ENGINE=netlify-blobs");
      }
      const token = blobsTokenFrom(process.env);
      return namespace === "books"
        ? new NetlifyBlobStore(projectId, "recipe-books", "book-", undefined, token)
        : new NetlifyBlobStore(projectId, `chefe-${namespace}`, "", undefined, token);
    }
    case "local-memory":
    default:
      return new LocalMemoryStore();
  }
}
