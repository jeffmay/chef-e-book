import { type } from "arktype";
import { Companion } from "../../types/companion.ts";

/** The longest address accepted. */
export const MAX_RECIPE_URL_LENGTH = 2048;

/**
 * Names and addresses with a dot in them that mean "this machine": `*.localhost`, `127.0.0.0/8` and
 * `0.0.0.0/8`. `URL` has already lowercased the name and written every form of an IPv4 address
 * (`127.1`, `2130706433`) as four numbers.
 */
const LOCALHOST = /(^|\.)localhost\.?$|^localhost\.localdomain\.?$|^(127|0)(\.\d+){3}$/;

/**
 * The web page `text` names, or `undefined` when it names none: `http` or `https`, on a host
 * with a dot in its name that is not this machine (`LOCALHOST`), with no username or password in it. `https://` may be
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
  // This also refuses plain "localhost" and every IPv6 address, "[::1]" among them
  if (!/[^.]\.[^.]/.test(url.hostname)) return undefined;
  if (LOCALHOST.test(url.hostname)) return undefined;
  url.hash = "";
  return url.href;
}

/** A recipe page's address, normalized by `parseRecipeUrl`. */
export const RecipeUrl = Companion(
  "RecipeUrl",
  type("string").pipe((text, ctx) => parseRecipeUrl(text) ?? ctx.error("a web page address")),
);
export type RecipeUrl = typeof RecipeUrl.type.infer;
