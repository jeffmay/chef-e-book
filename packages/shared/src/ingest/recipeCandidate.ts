import { type } from "arktype";
import { Companion } from "../types/companion.ts";

/**
 * One ingredient line as a source gave it. Only `raw` is required: a source that has already split
 * the line (a dataset, a page's structured data) fills in the rest, and one that has only text
 * leaves them out and lets the normalizer cope.
 */
export const RawIngredientLine = Companion(
  "RawIngredientLine",
  type({
    raw: "string",
    "quantity?": "number",
    /** The unit word as written: `cup`, `teaspoons`, `clove`, `egg`. */
    "unit?": "string",
    /** The ingredient's name, if the source parsed one out. May be empty. */
    "name?": "string",
    /** The unit of the source's own metric conversion; settles ambiguous words like `ounce`. */
    "metric_unit?": "string",
  }),
);
export type RawIngredientLine = typeof RawIngredientLine.type.infer;

/** A `key:value` label before it has a name or an id. */
export const LabelPair = Companion("LabelPair", type({ key: "string", value: "string" }));
export type LabelPair = typeof LabelPair.type.infer;

/**
 * What every recipe source produces: the dataset reader today, a by-URL scraper later. Everything
 * downstream (ingredient normalizing, labels, ids, the export file) works from this and knows
 * nothing about where it came from.
 */
export const RecipeCandidate = Companion(
  "RecipeCandidate",
  type({
    title: "string > 0",
    "source_url?": "string",
    "description?": "string",
    ingredient_lines: RawIngredientLine.type.array(),
    /** The directions, one entry per step, in order. */
    steps: "string[]",
    labels: LabelPair.type.array(),
    "total_seconds?": "number >= 0",
    /** Epoch milliseconds. */
    "published_at?": "number.epoch",
    /** Short facts that have no field of their own: author, yield, where it came from. */
    "notes?": "string[]",
  }),
);
export type RecipeCandidate = typeof RecipeCandidate.type.infer;
