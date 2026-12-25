import { createAiRunner } from "./ai/createAiRunner.ts";
import config from "./envConfig.ts";
import { startServer } from "./startServer.ts";

await startServer({
  config,
  aiRunner: createAiRunner(config),
  interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
});
