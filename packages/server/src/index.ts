import express from "express";
import { createAiRunner } from "./ai/createAiRunner.ts";
import config from "./config.ts";
import { createCors, parseCorsOrigins } from "./middleware/cors.ts";
import { createDocumentStore } from "./storage/index.ts";
import { createAiRouter } from "./routes/ai.ts";
import { createSyncRouter } from "./routes/sync.ts";

const store = createDocumentStore();
const aiRunner = createAiRunner(config);

const app = express();
app.use(createCors(parseCorsOrigins(config.CORS_ORIGINS)));
app.use(express.json({ limit: "10mb" }));
app.use("/sync", createSyncRouter(store));
app.use("/ai", createAiRouter(aiRunner));

app.listen(config.PORT, () => {
  console.log(`Recipe Book sync server listening on port ${config.PORT}`);
});
