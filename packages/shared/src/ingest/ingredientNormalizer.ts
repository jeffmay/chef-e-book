import type { ReadonlyDeep } from "type-fest";
import { decimalToFraction } from "./decimalToFraction.ts";
import { decodeHtmlEntities } from "./ingestText.ts";
import { KNOWN_UNIT_WORDS, mapSourceUnit } from "./ingestUnits.ts";
import type { RawIngredientLine } from "./recipeCandidate.ts";
import type { Measurement } from "../types/measurement.ts";

/** An ingredient line after normalizing: what to call it, how much, and anything left over. */
export type NormalizedIngredient = {
  /** The ingredient's name. Never empty. */
  name: string;
  amount?: Measurement;
  /** Text that belongs with the row but not in the name: a source unit word, a prep note. */
  note?: string;
  /** The normalizer was not confident; a person (or a smarter normalizer) should look at it. */
  needs_review?: boolean;
  review_reason?: string;
};

/**
 * Turns one raw ingredient line into a name and an amount.
 *
 * This is the seam for better normalizing. It is synchronous on purpose: a slower approach (a
 * classifier, a language model) runs ahead of time over the lines, keeps its answers in a lookup,
 * and is wrapped as a normalizer that reads the lookup — nothing else needs to change.
 */
export type IngredientNormalizer = (line: ReadonlyDeep<RawIngredientLine>) => NormalizedIngredient;

const QUANTITY_PREFIX = /^\s*(?:[\d.,/¼-¾⅐-⅞\s-]+|\d+\s*(?:to|or)\s*\d+)\s*/i;

/** The raw line with its leading amount and unit word removed: `"4 eggs"` is `"eggs"`. */
function stripAmountAndUnit(raw: string): string {
  let rest = raw.replace(QUANTITY_PREFIX, "").trim();
  const unitMatch = /^([a-z.]+)\b\.?\s*(?:of\s+)?/i.exec(rest);
  if (unitMatch?.[1] !== undefined && KNOWN_UNIT_WORDS.has(unitMatch[1].toLowerCase())) {
    rest = rest.slice(unitMatch[0].length).trim();
  }
  return rest;
}

const CONTAINER_WORDS =
  "cans?|packages?|pkgs?|jars?|containers?|bottles?|boxe?s?|cartons?|bags?|packets?|envelopes?|pouch(?:es)?|tubs?|tins?|sticks?|bars?|squares?";

/**
 * A package size the source's parser left stuck to the front of a name. For `1 (14 ounce) can
 * sweetened condensed milk` it hands back `14 ounce) can sweetened condensed milk`: the size
 * (`14 ounce`, with its opening parenthesis lost), then the container word (`can`), then the name.
 */
const PACKAGE_PREFIX = new RegExp(
  `^(\\d+(?:\\.\\d+)?(?:\\s*(?:to|-)\\s*\\d+(?:\\.\\d+)?)?\\s*[a-z. ]*?)\\)\\s*(?:(${CONTAINER_WORDS})\\b\\s*(?:of\\s+)?)?`,
  "i",
);

/** Closes a parenthesis the source's parser cut off: `filet mignon (beef tenderloin` gains a `)`. */
function closeParentheses(name: string): string {
  const open = (name.match(/\(/g) ?? []).length;
  const close = (name.match(/\)/g) ?? []).length;
  return open > close ? name + ")".repeat(open - close) : name;
}

/**
 * Splits a leading package size off a name: `8 ounce) package cream cheese, softened` is the name
 * `cream cheese, softened` and the note `8 ounce package`. A name without one is returned as is.
 */
function splitPackage(name: string): { name: string; note?: string } {
  const match = PACKAGE_PREFIX.exec(name);
  if (match === null) return { name: closeParentheses(name) };
  const rest = name.slice(match[0].length).trim();
  if (rest === "") return { name: closeParentheses(name) };
  const size = (match[1] ?? "").replace(/\s+/g, " ").trim();
  const note = [size, match[2]?.toLowerCase()].filter((part) => part !== undefined && part !== "");
  return { name: closeParentheses(rest), note: note.join(" ") };
}

/**
 * The plain normalizer: it trusts the source and only fills gaps.
 *
 * - The source's parsed `name` is used as written (entities decoded), apart from a package size
 *   stuck to its front (`14 ounce) can …`), which moves to the note. It does **not** split off
 *   prep notes, merge synonyms or fix spelling; that is the job of a smarter normalizer.
 * - An empty name is recovered from the unit word (`4 eggs` has unit `egg` and no name, so the
 *   name is `egg`) or else from the raw line with its amount and unit stripped, and flagged.
 * - A unit word that is not a unit (`clove`) keeps the count as `whole` and the word as the note.
 */
export const baselineIngredientNormalizer: IngredientNormalizer = (line) => {
  const raw = decodeHtmlEntities(line.raw).trim();
  const mapped = mapSourceUnit(line.unit, line.metric_unit);
  let name = decodeHtmlEntities(line.name ?? "").trim();
  let note: string | undefined;
  let reviewReason: string | undefined;

  if (!mapped.recognized) {
    if (name === "") {
      // "4 eggs": the unit word is the thing being counted.
      name = mapped.word;
      reviewReason = `name taken from the unit "${mapped.word}"`;
    } else {
      note = mapped.word;
      reviewReason = `"${mapped.word}" is not a unit; kept as a note`;
    }
  }
  if (name === "") {
    name = stripAmountAndUnit(raw);
    reviewReason = "name taken from the raw line";
  }
  if (name === "") {
    name = raw;
    reviewReason = "no name could be found; the raw line is used";
  }

  const packaged = splitPackage(name);
  name = packaged.name;
  if (packaged.note !== undefined)
    note = note === undefined ? packaged.note : `${packaged.note}; ${note}`;

  const quantity = line.quantity === undefined ? undefined : decimalToFraction(line.quantity);
  const amount: Measurement | undefined =
    quantity === undefined ? undefined : { value: quantity, unit: mapped.unit };

  return {
    name,
    ...(amount !== undefined && { amount }),
    ...(note !== undefined && { note }),
    ...(reviewReason !== undefined && { needs_review: true, review_reason: reviewReason }),
  };
};
