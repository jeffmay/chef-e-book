import { NetlifyBlobStore } from "./netlifyBlobs.ts";
import type { DocumentStore } from "./types.ts";

/**
 * The server's stores on the site's Netlify Blobs, named as `createDocumentStore` names them, for
 * code that has a site id from its own settings rather than from the global config (the edge and
 * the API function; `token` for code outside the site, see `blobsTokenFrom`). `server_keys` holds the token signing seeds, so only code that signs opens it.
 */
export function createNetlifyStores(
  siteId: string,
  token?: string,
): {
  books: DocumentStore;
  users: DocumentStore;
  auth_state: DocumentStore;
  book_access: DocumentStore;
  public_keys: DocumentStore;
  server_keys: () => DocumentStore;
} {
  const store = (name: string, prefix = "") =>
    new NetlifyBlobStore(siteId, name, prefix, undefined, token);
  return {
    books: store("recipe-books", "book-"),
    users: store("chefe-users"),
    auth_state: store("chefe-auth_state"),
    book_access: store("chefe-book_access"),
    public_keys: store("chefe-public_keys"),
    server_keys: () => store("chefe-server_keys"),
  };
}
