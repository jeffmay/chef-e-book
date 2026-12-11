import express, { type Express } from "express";
import type { AiRunner } from "./ai/aiRunner.ts";
import { createAuthServices, type AuthServices } from "./auth/services.ts";
import type { SigningKeyRing } from "./auth/signingKeys.ts";
import type { ServerConfig } from "./config.ts";
import { createCors, parseCorsOrigins } from "./middleware/cors.ts";
import { createAiRouter } from "./routes/ai.ts";
import { createAuthRouter } from "./routes/auth.ts";
import { createOAuthRouter } from "./routes/oauth.ts";
import { BookAccessRepository } from "./books/bookAccessRepository.ts";
import { BookService } from "./books/bookService.ts";
import { createBooksRouter } from "./routes/books.ts";
import { createSyncRouter } from "./routes/sync.ts";
import { createUsersRouter } from "./routes/users.ts";
import { createWellKnownRouter } from "./routes/wellKnown.ts";
import type { DocumentStore } from "./storage/types.ts";

export type AppStores = {
  books: DocumentStore;
  users: DocumentStore;
  auth_state: DocumentStore;
  book_access: DocumentStore;
};

export type AppDependencies = {
  config: ServerConfig;
  stores: AppStores;
  ring: () => SigningKeyRing;
  aiRunner: AiRunner;
  now?: () => number;
};

/** The whole server as an Express app, so tests can drive it with in-memory stores. */
export function createApp(deps: AppDependencies): {
  app: Express;
  auth: AuthServices;
  books: BookService;
} {
  const auth = createAuthServices(deps.config, deps.stores, deps.ring, deps.now);
  const books = new BookService(
    deps.stores.books,
    new BookAccessRepository(deps.stores.book_access),
    deps.config.PUBLIC_URL,
    deps.now,
  );
  const app = express();
  app.use(createCors(parseCorsOrigins(deps.config.CORS_ORIGINS)));
  app.use(express.json({ limit: "10mb" }));
  app.use(
    "/.well-known",
    createWellKnownRouter({ ring: deps.ring, issuer: deps.config.PUBLIC_URL }),
  );
  app.use("/auth", createAuthRouter(auth));
  app.use("/oauth", createOAuthRouter(auth));
  app.use("/users", createUsersRouter(auth));
  app.use("/sync", createSyncRouter(auth, books));
  app.use("/books", createBooksRouter(auth, books));
  app.use("/ai", createAiRouter(deps.aiRunner));
  return { app, auth, books };
}
