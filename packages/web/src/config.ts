import { DEFAULT_SECONDS_PER_INGREDIENT } from "@recipe-book/shared";

/**
 * Parses a raw Vite env value into a non-negative number of seconds, falling
 * back to the shared default (2 minutes) when unset or invalid.
 */
export function parseSecondsPerIngredient(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_SECONDS_PER_INGREDIENT;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_SECONDS_PER_INGREDIENT;
  return parsed;
}

/**
 * Build-time default per-ingredient prep time. The RecipeBook setting
 * overrides this, and a RecipeVersion's own value overrides both.
 */
export const BUILD_SECONDS_PER_INGREDIENT = parseSecondsPerIngredient(
  import.meta.env.VITE_DEFAULT_SECONDS_PER_INGREDIENT,
);

/**
 * Where the sync server is, such as `http://localhost:3001`. Unset means there is none, and the
 * features that need it (server AI) are unavailable.
 */
export const SERVER_URL: string | undefined =
  import.meta.env.VITE_SERVER_URL?.replace(/\/+$/, "") || undefined;

/** The OAuth client id the web app uses with every sync server (`OAUTH_CLIENT_ID` there). */
export const OAUTH_CLIENT_ID = "chefe-web";
