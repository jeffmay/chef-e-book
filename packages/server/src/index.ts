import express from "express";
import { createAiRunner } from "./ai/createAiRunner.ts";
import { loadSigningKeys, signingKeyOptions } from "./auth/signingKeys.ts";
import config from "./config.ts";
import { createCors, parseCorsOrigins } from "./middleware/cors.ts";
import { createDocumentStore } from "./storage/index.ts";
import { createAiRouter } from "./routes/ai.ts";
import { createSyncRouter } from "./routes/sync.ts";
import { createWellKnownRouter } from "./routes/wellKnown.ts";

const KEY_REFRESH_MS = 60 * 60 * 1000;

const store = createDocumentStore();
const keyStore = createDocumentStore(undefined, "server_keys");
const aiRunner = createAiRunner(config);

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

const app = express();
app.use(createCors(parseCorsOrigins(config.CORS_ORIGINS)));
app.use(express.json({ limit: "10mb" }));
app.use(
  "/.well-known",
  createWellKnownRouter(() => signingKeys),
);
app.use("/sync", createSyncRouter(store));
app.use("/ai", createAiRouter(aiRunner));

app.listen(config.PORT, () => {
  console.log(`Recipe Book sync server listening on port ${config.PORT}`);
});
