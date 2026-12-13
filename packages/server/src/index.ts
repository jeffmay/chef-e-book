import { migrate, openDb } from "@recipe-book/admin";
import { createAiRunner } from "./ai/createAiRunner.ts";
import { createApp } from "./app.ts";
import { loadSigningKeys, signingKeyOptions } from "./auth/signingKeys.ts";
import config from "./config.ts";
import { createDocumentStore } from "./storage/index.ts";

const KEY_REFRESH_MS = 60 * 60 * 1000;

const adminDb = openDb(config.DATABASE_URL);
const migrated = await migrate(adminDb);
if (migrated.length > 0) console.log(`Admin database migrated: ${migrated.join(", ")}`);

const keyStore = createDocumentStore(undefined, "server_keys");
const keyOptions = signingKeyOptions(
  config.TOKEN_KEY_ROTATION_DAYS,
  config.ACCESS_TOKEN_TTL_SECONDS,
);
let signingKeys = await loadSigningKeys(keyStore, keyOptions);
// Re-read the keys every hour, so a long-running server rotates on schedule and every instance
// sharing the store picks up a key another one made.
setInterval(() => {
  loadSigningKeys(keyStore, keyOptions).then(
    (ring) => (signingKeys = ring),
    (e: unknown) => console.error("Could not refresh the token signing keys", e),
  );
}, KEY_REFRESH_MS).unref();

const { app } = createApp({
  config,
  stores: {
    books: createDocumentStore(),
    users: createDocumentStore(undefined, "users"),
    auth_state: createDocumentStore(undefined, "auth_state"),
    book_access: createDocumentStore(undefined, "book_access"),
  },
  ring: () => signingKeys,
  aiRunner: createAiRunner(config),
});

app.listen(config.PORT, () => {
  console.log(`Recipe Book sync server listening on port ${config.PORT}`);
});
