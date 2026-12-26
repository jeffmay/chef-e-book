import {
  type BookUserDirectory,
  type ContactDelivery,
  createAdminHooks,
  createConsoleDelivery,
  type Db,
  licensedBookUsers,
  NO_ADMIN_HOOKS,
} from "@recipe-book/admin";
import { getRequestListener } from "@hono/node-server";
import type { RequestListener } from "node:http";
import { createBookUserDirectory } from "./admin/bookUserDirectory.ts";
import { AiJobRegistry } from "./ai/aiJobs.ts";
import { createQueueRunner } from "./ai/queueRunner.ts";
import { createJustTheRecipeExtractor, type RecipeExtractor } from "@recipe-book/shared";
import type { AiRunner } from "@recipe-book/ai";
import { createMemoryCoordination, type Coordination } from "./coordination/coordination.ts";
import { createAuthServices, type AuthServices } from "./auth/services.ts";
import type { SigningKeyRing } from "./auth/signingKeys.ts";
import type { ServerConfig } from "./config.ts";
import { createHttpApp, NODE_ADAPTER_OPTIONS, type HttpApp } from "./http/createHttpApp.ts";
import { parseCorsOrigins } from "./middleware/cors.ts";
import { createAiRoutes } from "./routes/ai.ts";
import { createAuthRoutes } from "./routes/auth.ts";
import { createOAuthRoutes } from "./routes/oauth.ts";
import { createServerUserRoutes } from "./routes/serverUser.ts";
import { BookAccessRepository } from "./books/bookAccessRepository.ts";
import { BookService } from "./books/bookService.ts";
import { createBooksRoutes } from "./routes/books.ts";
import { createRecipesRoutes } from "./routes/recipes.ts";
import { createSyncRoutes } from "./routes/sync.ts";
import { createUsersRoutes } from "./routes/users.ts";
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
  /** How AI workers are nudged; the global `fetch` by default. */
  nudgeFetch?: typeof fetch;
};

/**
 * The whole server, so tests can drive it with in-memory stores. `app` is the Hono app (CORS and
 * every route); `listener` is the same thing as a Node request listener, which `supertest` and `http.createServer` take.
 */
export function createApp(deps: AppDependencies): {
  app: HttpApp;
  listener: RequestListener;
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
    new BookAccessRepository(deps.stores.book_access),
    deps.config.PUBLIC_URL,
    deps.now,
    coordination.locks("books"),
  );
  const adminDb = deps.adminDb;
  // With AI_ENGINE=workers requests are queued, not run here, so the "runner" only reports on them
  const queued = deps.config.AI_ENGINE === "workers" && adminDb !== undefined;
  const aiRunner = queued
    ? createQueueRunner({
        db: adminDb,
        model: deps.config.OLLAMA_MODEL,
        now: auth.now,
        nudgeFetch: deps.nudgeFetch,
      })
    : deps.aiRunner;
  const aiJobs = new AiJobRegistry(aiRunner);
  const app = createHttpApp({
    corsOrigins: parseCorsOrigins(deps.config.CORS_ORIGINS),
    wellKnown: { ring: deps.ring, issuer: deps.config.PUBLIC_URL },
    routes: (http) => {
      http.route("/auth", createAuthRoutes(auth));
      http.route("/oauth", createOAuthRoutes(auth));
      http.route("/users", createUsersRoutes(auth));
      http.route("/sync", createSyncRoutes(auth, books));
      http.route(
        "/books",
        createBooksRoutes(
          auth,
          books,
          adminDb === undefined ? undefined : (ids) => licensedBookUsers(adminDb, ids, auth.now()),
        ),
      );
      http.route(
        "/recipes",
        createRecipesRoutes(auth, deps.recipeExtractor ?? createJustTheRecipeExtractor()),
      );
      http.route(
        "/ai",
        createAiRoutes(
          aiRunner,
          adminDb === undefined
            ? undefined
            : {
                db: adminDb,
                registry: aiJobs,
                auth: {
                  ring: auth.ring,
                  issuer: auth.issuer,
                  allowedOrigins: auth.allowed_origins,
                  now: auth.now,
                },
                requireLicense: deps.config.AI_REQUIRE_LICENSE,
                queued,
                now: auth.now,
                nudgeFetch: deps.nudgeFetch,
              },
        ),
      );
      if (adminDb !== undefined) {
        const delivery =
          deps.contactDelivery ??
          createConsoleDelivery({ outboxFile: deps.config.CONTACT_OUTBOX_FILE });
        http.route("/server-user", createServerUserRoutes(auth, adminDb, delivery));
      }
    },
  });
  return {
    app,
    listener: getRequestListener(app.fetch, NODE_ADAPTER_OPTIONS),
    auth,
    books,
    directory: createBookUserDirectory(auth, books),
    aiJobs,
  };
}
