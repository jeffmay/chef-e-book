import { type MeasurementUnit } from "../types/measurement.ts";

/** What a unit word from a scraped source means in this app's units. */
export type MappedUnit =
  | { readonly recognized: true; readonly unit: MeasurementUnit }
  | {
      /** The word is not a unit (`clove`, `egg`, `slice`): the amount is a count of that thing. */
      readonly recognized: false;
      readonly unit: "whole";
      readonly word: string;
    };

const UNIT_WORDS: ReadonlyMap<string, MeasurementUnit> = new Map([
  ...["teaspoon", "teaspoons", "tsp", "tsps", "tsp."].map((w) => [w, "tsp"] as const),
  ...["tablespoon", "tablespoons", "tbsp", "tbsps", "tbs", "tbsp."].map(
    (w) => [w, "tbsp"] as const,
  ),
  ...["fluid ounce", "fluid ounces", "fl oz", "fl. oz."].map((w) => [w, "fl_oz"] as const),
  ...["cup", "cups"].map((w) => [w, "cup"] as const),
  ...["pint", "pints"].map((w) => [w, "pint"] as const),
  ...["quart", "quarts"].map((w) => [w, "quart"] as const),
  ...["gallon", "gallons"].map((w) => [w, "gallon"] as const),
  ...["milliliter", "milliliters", "millilitre", "millilitres", "ml"].map(
    (w) => [w, "ml"] as const,
  ),
  ...["liter", "liters", "litre", "litres", "l"].map((w) => [w, "l"] as const),
  ...["pound", "pounds", "lb", "lbs"].map((w) => [w, "lb"] as const),
  ...["gram", "grams", "g"].map((w) => [w, "g"] as const),
  ...["kilogram", "kilograms", "kg"].map((w) => [w, "kg"] as const),
  ...["pinch", "pinches"].map((w) => [w, "pinch"] as const),
  ...["dash", "dashes"].map((w) => [w, "dash"] as const),
  ...["whole", "each", "count"].map((w) => [w, "whole"] as const),
]);

/** Every unit word `mapSourceUnit` recognizes, for stripping a unit off the front of raw text. */
export const KNOWN_UNIT_WORDS: ReadonlySet<string> = new Set([
  ...UNIT_WORDS.keys(),
  "ounce",
  "ounces",
  "oz",
]);

/**
 * The unit a source's unit word means.
 *
 * `ounce` is both a weight and a fluid measure, so the source's own metric conversion decides:
 * `metricUnit` of `ml` means fluid ounces, anything else means ounces by weight. A word that is not
 * a unit at all comes back `recognized: false` with the word, so the caller can keep it (a "clove"
 * of garlic) instead of losing it.
 */
export function mapSourceUnit(
  word: string | undefined,
  metricUnit: string | undefined,
): MappedUnit {
  const normalized = (word ?? "").trim().toLowerCase();
  if (normalized === "") return { recognized: true, unit: "whole" };
  if (["ounce", "ounces", "oz"].includes(normalized)) {
    return { recognized: true, unit: metricUnit?.trim().toLowerCase() === "ml" ? "fl_oz" : "oz" };
  }
  const unit = UNIT_WORDS.get(normalized);
  return unit === undefined
    ? { recognized: false, unit: "whole", word: normalized }
    : { recognized: true, unit };
}
