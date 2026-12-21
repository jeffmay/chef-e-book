import { type ContactDelivery, type Db } from "@recipe-book/admin";
import type { RecipeExtractor } from "@recipe-book/shared";
import type { AiRunner } from "../ai/aiRunner.ts";
import { createApp, type AppStores } from "../app.ts";
import { openSigningKeyHolder, type SigningKeyHolder } from "../auth/signingKeyHolder.ts";
import { loadAndPublishSigningKeys, signingKeyOptions } from "../auth/signingKeys.ts";
import type { ServerConfig } from "../config.ts";
import type { Coordination } from "../coordination/coordination.ts";
import type { DocumentStore } from "../storage/types.ts";

/** How old the signing keys may get in a warm instance before the next request loads them again. */
export const KEY_REFRESH_MS = 60 * 60 * 1000;

export type ApiAppOptions = {
  config: ServerConfig;
  /** The admin database, already migrated (`npm run db:migrate` at deploy). It is never migrated here. */
  db: Db;
  stores: AppStores & { server_keys: DocumentStore; public_keys: DocumentStore };
  coordination?: Coordination;
  aiRunner: AiRunner;
  recipeExtractor?: RecipeExtractor;
  contactDelivery?: ContactDelivery;
  now?: () => number;
};

export type ApiApp = {
  /** Answers one request. Loads the signing keys again first when they have got old. */
  handle(request: Request): Promise<Response>;
  /** The full app, as `createApp` returns it. */
  app: ReturnType<typeof createApp>;
  keys: SigningKeyHolder;
};

/**
 * The server as one function: every route (so it can answer anything the edge passes on, or all of
 * it when the edge is off), over shared stores and the hosted admin database, with no listener, no
 * console and no timers. A process that may sleep or be replaced cannot own a timer, so what the
 * server does on an hourly timer is done at the start of a request when it is due
 * (`refreshIfStale`) and by the scheduled sweep (`runSweep`).
 */
export async function openApiApp(options: ApiAppOptions): Promise<ApiApp> {
  const keyOptions = signingKeyOptions(
    options.config.TOKEN_KEY_ROTATION_DAYS,
    options.config.ACCESS_TOKEN_TTL_SECONDS,
  );
  const keys = await openSigningKeyHolder(
    // The clock is read at each load (the options carry a time, not a clock)
    () =>
      loadAndPublishSigningKeys(options.stores.server_keys, options.stores.public_keys, {
        ...keyOptions,
        now: (options.now ?? Date.now)(),
      }),
    { refresh_ms: KEY_REFRESH_MS, ...(options.now !== undefined && { now: options.now }) },
  );
  const app = createApp({
    config: options.config,
    stores: {
      books: options.stores.books,
      users: options.stores.users,
      auth_state: options.stores.auth_state,
      book_access: options.stores.book_access,
    },
    ring: keys.ring,
    aiRunner: options.aiRunner,
    adminDb: options.db,
    ...(options.coordination !== undefined && { coordination: options.coordination }),
    ...(options.recipeExtractor !== undefined && { recipeExtractor: options.recipeExtractor }),
    ...(options.contactDelivery !== undefined && { contactDelivery: options.contactDelivery }),
    ...(options.now !== undefined && { now: options.now }),
  });
  return {
    app,
    keys,
    async handle(request) {
      await keys.refreshIfStale();
      return app.app.fetch(request);
    },
  };
}
