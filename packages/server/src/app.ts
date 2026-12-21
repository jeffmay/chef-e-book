import {
  type BookUserDirectory,
  type ContactDelivery,
  createAdminHooks,
  createConsoleDelivery,
  type Db,
  licensedBookUsers,
  NO_ADMIN_HOOKS,
} from "@recipe-book/admin";
import express, { type Express } from "express";
import { createBookUserDirectory } from "./admin/bookUserDirectory.ts";
import { AiJobRegistry } from "./ai/aiJobs.ts";
import { createJustTheRecipeExtractor, type RecipeExtractor } from "@recipe-book/shared";
import type { AiRunner } from "./ai/aiRunner.ts";
import { createMemoryCoordination, type Coordination } from "./coordination/coordination.ts";
import { createAuthServices, type AuthServices } from "./auth/services.ts";
import type { SigningKeyRing } from "./auth/signingKeys.ts";
import type { ServerConfig } from "./config.ts";
import { createCors, parseCorsOrigins } from "./middleware/cors.ts";
import { createAiRouter } from "./routes/ai.ts";
import { createAuthRouter } from "./routes/auth.ts";
import { createOAuthRouter } from "./routes/oauth.ts";
import { createServerUserRouter } from "./routes/serverUser.ts";
import { BookAccessRepository } from "./books/bookAccessRepository.ts";
import { BookService } from "./books/bookService.ts";
import { createBooksRouter } from "./routes/books.ts";
import { createRecipesRouter } from "./routes/recipes.ts";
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
  /** Reads recipes from web pages. Without it, JustTheRecipe does. */
  recipeExtractor?: RecipeExtractor;
  now?: () => number;
  /**
   * Locks, single-use values and attempt limits. Without it they live in this process's memory,
   * which is right for one instance only.
   */
  coordination?: Coordination;
  /**
   * The admin database. With it the server records the book users it sees, serves
   * `/server-user`, and returns the directory the admin console reads book users through.
   */
  adminDb?: Db;
  /** Sends verification codes. Without it, as `CONTACT_DELIVERY` says. */
  contactDelivery?: ContactDelivery;
};

/** The whole server as an Express app, so tests can drive it with in-memory stores. */
export function createApp(deps: AppDependencies): {
  app: Express;
  auth: AuthServices;
  books: BookService;
  directory: BookUserDirectory;
  /** The AI jobs with a step running here; the admin console stops them through it. */
  aiJobs: AiJobRegistry;
} {
  const coordination = deps.coordination ?? createMemoryCoordination(deps.now);
  const auth = createAuthServices(
    deps.config,
    deps.stores,
    deps.ring,
    deps.now,
    deps.adminDb === undefined ? NO_ADMIN_HOOKS : createAdminHooks(deps.adminDb, deps.now),
    coordination,
  );
  const books = new BookService(
    deps.stores.books,
    new BookAccessRepository(deps.stores.book_access, coordination.locks("book-access-index")),
    deps.config.PUBLIC_URL,
    deps.now,
    coordination.locks("books"),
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
  const adminDb = deps.adminDb;
  app.use(
    "/books",
    createBooksRouter(
      auth,
      books,
      adminDb === undefined ? undefined : (ids) => licensedBookUsers(adminDb, ids, auth.now()),
    ),
  );
  app.use(
    "/recipes",
    createRecipesRouter(auth, deps.recipeExtractor ?? createJustTheRecipeExtractor()),
  );
  const aiJobs = new AiJobRegistry(deps.aiRunner);
  app.use(
    "/ai",
    createAiRouter(
      deps.aiRunner,
      deps.adminDb === undefined
        ? undefined
        : {
            db: deps.adminDb,
            registry: aiJobs,
            auth: {
              ring: auth.ring,
              issuer: auth.issuer,
              allowedOrigins: auth.allowed_origins,
              now: auth.now,
            },
            requireLicense: deps.config.AI_REQUIRE_LICENSE,
            now: auth.now,
          },
    ),
  );
  if (adminDb !== undefined) {
    const delivery =
      deps.contactDelivery ??
      createConsoleDelivery({ outboxFile: deps.config.CONTACT_OUTBOX_FILE });
    app.use("/server-user", createServerUserRouter(auth, adminDb, delivery));
  }
  return { app, auth, books, directory: createBookUserDirectory(auth, books), aiJobs };
}
