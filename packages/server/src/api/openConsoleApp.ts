import {
  type AdminApp,
  type AiJobControl,
  type AttemptLimiterFactory,
  createAdminApp,
  type Db,
  loadSecretBox,
  NO_ADMIN_HOOKS,
  type SecretBox,
} from "@recipe-book/admin";
import type { Argon2idParams } from "@recipe-book/shared";
import { createBookUserDirectory } from "../admin/bookUserDirectory.ts";
import { createAuthServices } from "../auth/services.ts";
import { BookAccessRepository } from "../books/bookAccessRepository.ts";
import { BookService } from "../books/bookService.ts";
import type { ServerConfig } from "../config.ts";
import { createMemoryCoordination, type Coordination } from "../coordination/coordination.ts";
import type { DocumentStore } from "../storage/types.ts";

export type ConsoleAppOptions = {
  config: ServerConfig;
  /** The admin database, already migrated (`npm run db:migrate`). */
  db: Db;
  /** `books`, `users`, `auth_state` and `book_access` for the directory; `server_keys` for the secret box. */
  stores: {
    books: DocumentStore;
    users: DocumentStore;
    auth_state: DocumentStore;
    book_access: DocumentStore;
    server_keys: DocumentStore;
  };
  coordination?: Coordination;
  /** Names the visitor when the platform does (Netlify's `x-nf-client-connection-ip`). */
  clientAddress?: (request: Request) => string | undefined;
  box?: SecretBox;
  passwordParams?: Argon2idParams;
  now?: () => number;
};

/**
 * What the console can do about AI jobs from a process that does not run them: pausing and stopping
 * are stored in the database, which every instance reads before its next step, so they take effect
 * there; a step already running on another instance is not aborted (the HTTP control that reaches
 * it is PR 10 or 11 of `docs/serverless-plan.md`), and the engine's loaded models are not known.
 */
export function createDatabaseJobControl(model: string): AiJobControl {
  return {
    model,
    stop: () => undefined,
    loadedModels: async () => [],
  };
}

/**
 * The admin console over the server's own stores: the book users' accounts, books and waiting
 * devices (`BookUserDirectory`), the secret box that seals TOTP secrets, login limits kept in the
 * shared coordination state, and sessions in the admin database. Nothing is kept in the process,
 * so any number of instances can serve it. It never signs a token, so it holds no signing keys.
 */
export async function openConsoleApp(options: ConsoleAppOptions): Promise<AdminApp> {
  const { config, stores } = options;
  const now = options.now ?? Date.now;
  const coordination = options.coordination ?? createMemoryCoordination(now);
  const box = options.box ?? (await loadSecretBox(stores.server_keys));
  const auth = createAuthServices(
    config,
    stores,
    () => {
      throw new Error("The admin console does not sign tokens");
    },
    now,
    NO_ADMIN_HOOKS,
    coordination,
  );
  const books = new BookService(
    stores.books,
    new BookAccessRepository(stores.book_access),
    config.PUBLIC_URL,
    now,
    coordination.locks("books"),
  );
  const limiter: AttemptLimiterFactory = (namespace, limiterOptions) =>
    coordination.limiter(namespace, limiterOptions);
  const { clientAddress } = options;
  return createAdminApp({
    db: options.db,
    box,
    publicUrl: config.ADMIN_PUBLIC_URL,
    trustProxy: config.ADMIN_TRUST_PROXY,
    directory: createBookUserDirectory(auth, books),
    jobControl: createDatabaseJobControl(config.OLLAMA_MODEL),
    limiter,
    now,
    ...(clientAddress !== undefined && { clientAddress: (request) => clientAddress(request) }),
    ...(options.passwordParams !== undefined && { passwordParams: options.passwordParams }),
  });
}
