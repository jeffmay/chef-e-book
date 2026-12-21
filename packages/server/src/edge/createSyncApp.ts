import type { ServerUrl } from "@recipe-book/shared";
import { Hono, type MiddlewareHandler } from "hono";
import { BookAccessRepository } from "../books/bookAccessRepository.ts";
import { BookService } from "../books/bookService.ts";
import type { Coordination } from "../coordination/coordination.ts";
import { createMemoryCoordination } from "../coordination/coordination.ts";
import { createCors } from "../middleware/cors.ts";
import { createBooksRoutes, type BooksAuth } from "../routes/books.ts";
import { createSyncRoutes, type SyncAuth } from "../routes/sync.ts";
import { passthrough } from "./passthrough.ts";
import type { VerifyKeyRing } from "../auth/verifyKeys.ts";
import { UserRepository } from "../auth/userRepository.ts";
import type { DocumentStore } from "../storage/types.ts";

export type SyncAppOptions = {
  issuer: ServerUrl;
  /** The web origins that may call the server, already split (`parseCorsOrigins`). */
  corsOrigins: readonly string[];
  /** `users` and `auth_state` are only read (the account and username of the people a book names). */
  stores: {
    books: DocumentStore;
    users: DocumentStore;
    auth_state: DocumentStore;
    book_access: DocumentStore;
  };
  /** The public keys to check tokens with (`createVerifyKeyReader` on the edge). Never seeds. */
  ring: () => VerifyKeyRing | Promise<VerifyKeyRing>;
  /** Reads the keys again for a token naming a key the cache lacks (a rotation since). */
  reloadRing?: () => Promise<VerifyKeyRing>;
  coordination?: Coordination;
  now?: () => number;
  /** Adds a `Server-Timing` header with the time the app took (wall time, not CPU). */
  timing?: boolean;
};

/**
 * The part of the server that can run as an edge function: CORS, `POST /sync` and `/books`. It
 * imports no passkey, OAuth, admin, AI or Postgres code. It only reads accounts and usernames, and
 * it never tells the admin database about anyone (`bookUserSeen` belongs to login and account sync,
 * which stay on the Node function).
 *
 * It answers only what it fully serves. `GET /books/:id/access` includes whether each member has
 * Server AI, which needs the admin database, and anything else is not its to answer; both are
 * marked for passing on (`passthrough`), and the wrapper hands them to the Node function.
 */
export function createSyncApp(options: SyncAppOptions): {
  app: Hono;
  books: BookService;
  auth: SyncAuth & BooksAuth;
} {
  const now = options.now ?? Date.now;
  const coordination = options.coordination ?? createMemoryCoordination(now);
  const users = new UserRepository(
    options.stores.users,
    options.stores.auth_state,
    options.issuer,
    now,
    coordination.locks("users"),
  );
  const auth: SyncAuth & BooksAuth = {
    ring: options.ring,
    ...(options.reloadRing !== undefined ? { reload_ring: options.reloadRing } : {}),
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
  if (options.timing === true) app.use(serverTiming);
  app.use(createCors(options.corsOrigins));
  app.route("/sync", createSyncRoutes(auth, books));
  // Before the books routes, which would answer it without the `licensed` flags
  app.get("/books/:book_id/access", passthrough);
  app.route("/books", createBooksRoutes(auth, books));
  app.notFound(passthrough);
  return { app, books, auth };
}

/** `Server-Timing: app;dur=<ms>`, how long the app took, for finding what a deploy costs. */
const serverTiming: MiddlewareHandler = async (c, next) => {
  const start = performance.now();
  await next();
  c.header("Server-Timing", `app;dur=${(performance.now() - start).toFixed(1)}`);
};
