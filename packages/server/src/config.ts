import { AiEngine, EnumCompanion } from "@recipe-book/shared";
import { type } from "arktype";

export const StorageEngine = EnumCompanion("StorageEngine", [
  "local-memory",
  "local-file",
  "netlify-blobs",
]);
export type StorageEngine = typeof StorageEngine.type.infer;

const Port = type("string.integer.parse").to("0 <= number.integer <= 65535");
const PositiveInteger = type("string.integer.parse").to("number.integer >= 1");

export const ServerConfig = type({
  PORT: Port.default("3001"),
  STORAGE_ENGINE: StorageEngine.type.default("local-file"),
  "NETLIFY_PROJECT_ID?": "string",
  AI_ENGINE: AiEngine.type.default("ollama"),
  OLLAMA_URL: type("string.url").default("http://localhost:11434"),
  OLLAMA_MODEL: type("string > 0").default("qwen2.5:3b"),
  AI_TIMEOUT_MS: PositiveInteger.default("30000"),
  AI_MAX_CONCURRENCY: PositiveInteger.default("1"),
  /** Comma-separated origins of the web app, allowed to call the server from a browser. */
  CORS_ORIGINS: type("string").default("http://localhost:5173"),
});
export type ServerConfig = typeof ServerConfig.infer;

/** Reads the server's settings from environment variables, throwing if one is invalid. */
export function parseServerConfig(env: Readonly<Record<string, string | undefined>>): ServerConfig {
  return ServerConfig.assert(env);
}

export default parseServerConfig(process.env);
