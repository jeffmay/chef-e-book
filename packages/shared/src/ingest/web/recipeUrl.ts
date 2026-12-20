import { type } from "arktype";
import { Companion } from "../../types/companion.ts";

/** The longest address accepted. */
export const MAX_RECIPE_URL_LENGTH = 2048;

/**
 * The web page `text` names, or `undefined` when it names none: `http` or `https`, on a public
 * looking host (`localhost` is not one), with no username or password in it. `https://` may be
 * left out, and a `#fragment` is dropped because it does not change the page.
 */
export function parseRecipeUrl(text: string): string | undefined {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > MAX_RECIPE_URL_LENGTH) return undefined;
  const address = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  if (!URL.canParse(address)) return undefined;
  const url = new URL(address);
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  if (!/[^.]\.[^.]/.test(url.hostname)) return undefined;
  url.hash = "";
  return url.href;
}

/** A recipe page's address, normalized by `parseRecipeUrl`. */
export const RecipeUrl = Companion(
  "RecipeUrl",
  type("string").pipe((text, ctx) => parseRecipeUrl(text) ?? ctx.error("a web page address")),
);
export type RecipeUrl = typeof RecipeUrl.type.infer;
