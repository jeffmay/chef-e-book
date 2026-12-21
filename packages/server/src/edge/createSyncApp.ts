import type { ServerUrl } from "@recipe-book/shared";
import { Hono } from "hono";
import { BookAccessRepository } from "../books/bookAccessRepository.ts";
import { BookService } from "../books/bookService.ts";
import type { Coordination } from "../coordination/coordination.ts";
import { createMemoryCoordination } from "../coordination/coordination.ts";
import { createCors } from "../middleware/cors.ts";
import { createSyncRoutes, type SyncAuth } from "../routes/sync.ts";
import type { SigningKeyRing } from "../auth/signingKeys.ts";
import { UserRepository } from "../auth/userRepository.ts";
import type { DocumentStore } from "../storage/types.ts";

export type SyncAppOptions = {
  issuer: ServerUrl;
  /** The web origins that may call the server, already split (`parseCorsOrigins`). */
  corsOrigins: readonly string[];
  stores: { books: DocumentStore; users: DocumentStore; book_access: DocumentStore };
  /** Today this holds seeds; PR 5 gives the edge a public-keys-only ring. */
  ring: () => SigningKeyRing;
  coordination?: Coordination;
  now?: () => number;
};

/**
 * Only the sync path: CORS and `POST /sync`. It imports no passkey, OAuth, admin, AI or Postgres
 * code, so it is the part of the server that could run as an edge function. It reads the user's
 * account from the `users` store (to refuse a removed user) and never writes it.
 */
export function createSyncApp(options: SyncAppOptions): {
  app: Hono;
  books: BookService;
  auth: SyncAuth;
} {
  const now = options.now ?? Date.now;
  const coordination = options.coordination ?? createMemoryCoordination(now);
  const users = new UserRepository(
    options.stores.users,
    // `loadState` never reads the auth state, so the edge has no use for that store
    options.stores.users,
    options.issuer,
    now,
    coordination.locks("users"),
  );
  const auth: SyncAuth = {
    ring: options.ring,
    issuer: options.issuer,
    allowed_origins: [...options.corsOrigins],
    now,
    users,
  };
  const books = new BookService(
    options.stores.books,
    new BookAccessRepository(options.stores.book_access),
    options.issuer,
    now,
    coordination.locks("books"),
  );
  const app = new Hono({ strict: false });
  app.use(createCors(options.corsOrigins));
  app.route("/sync", createSyncRoutes(auth, books));
  return { app, books, auth };
}
