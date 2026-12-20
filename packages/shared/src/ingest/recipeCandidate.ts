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
    /** Text the source already set apart from the name: another amount (`170 g`), a package size. */
    "notes?": "string[]",
  }),
);
export type RawIngredientLine = typeof RawIngredientLine.type.infer;

/** A `key:value` label before it has a name or an id. */
export const LabelPair = Companion("LabelPair", type({ key: "string", value: "string" }));
export type LabelPair = typeof LabelPair.type.infer;

/** A run of ingredient lines or steps under a heading of their own, such as "For the sauce". */
export const LineGroup = Companion(
  "LineGroup",
  type({
    name: "string > 0",
    /** The index of its first line. */
    start: "number.integer >= 0",
    count: "number.integer >= 1",
  }),
);
export type LineGroup = typeof LineGroup.type.infer;

/**
 * What every recipe source produces: the dataset reader and the web page reader. Everything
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
    /** Headings over parts of `ingredient_lines`; lines in no group come first, under none. */
    "ingredient_groups?": LineGroup.type.array(),
    /** The directions, one entry per step, in order. */
    steps: "string[]",
    /** Headings over parts of `steps`. */
    "step_groups?": LineGroup.type.array(),
    labels: LabelPair.type.array(),
    "total_seconds?": "number >= 0",
    /** Epoch milliseconds. */
    "published_at?": "number.epoch",
    /** Short facts that have no field of their own: author, yield, where it came from. */
    "notes?": "string[]",
  }),
);
export type RecipeCandidate = typeof RecipeCandidate.type.infer;
