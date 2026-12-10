import { EnumCompanion } from "@recipe-book/shared";
import { type } from "arktype";

export const StorageEngine = EnumCompanion("StorageEngine", [
  "local-memory",
  "local-file",
  "netlify-blobs",
]);
export type StorageEngine = typeof StorageEngine.type.infer;

const Port = type("string.integer.parse").to("0 <= number.integer <= 65535");

export const ServerConfig = type({
  PORT: Port.default("3001"),
  STORAGE_ENGINE: StorageEngine.type.default("local-file"),
  "NETLIFY_PROJECT_ID?": "string",
});
export type ServerConfig = typeof ServerConfig.infer;

/** Reads the server's settings from environment variables, throwing if one is invalid. */
export function parseServerConfig(env: Readonly<Record<string, string | undefined>>): ServerConfig {
  return ServerConfig.assert(env);
}

export default parseServerConfig(process.env);
