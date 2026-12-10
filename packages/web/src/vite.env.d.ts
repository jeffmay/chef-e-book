/// <reference types="vite/client" />

declare module "*.css";

interface ImportMetaEnv {
  /** Default per-ingredient prep time in seconds (defaults to 120 when unset). */
  readonly VITE_DEFAULT_SECONDS_PER_INGREDIENT?: string;
  /** Where the sync server is; server AI is unavailable when unset. */
  readonly VITE_SERVER_URL?: string;
}
