import { type } from "arktype";
import { Companion } from "../../types/companion.ts";

/** What the dataset's JSON columns hold for an ingredient: `null` for what the scraper could not parse. */
const ParsedIngredient = type({
  raw: "string",
  "quantity?": "number | null",
  "unit?": "string | null",
  "ingredient?": "string | null",
  "metric_unit?": "string | null",
});

/**
 * One row of a `recipes_*.csv` dataset, after `\N` and blank cells have been removed. The JSON
 * columns (`ingredients`, `ingredients_parsed`, `recipe_instructions`) are decoded as part of
 * validation, so a cell that is not valid JSON fails the row with a message about that column.
 *
 * Only the columns the importer uses are listed; the rest (nutrition, images, keywords …) are
 * accepted and ignored.
 */
export const RecipeDatasetRow = Companion(
  "RecipeDatasetRow",
  type({
    name: "string > 0",
    recipe_url: "string",
    "description?": "string",
    "ingredients?": type("string.json.parse").pipe(type("string[]")),
    "ingredients_parsed?": type("string.json.parse").pipe(ParsedIngredient.array()),
    "recipe_instructions?": type("string.json.parse").pipe(type("string[]")),
    "recipe_category?": "string",
    "cuisine?": "string",
    "country?": "string",
    "diet_types?": "string",
    "total_time?": "string",
    "date_published?": "string",
    "recipe_yield?": "string",
    "author?": "string",
    "source?": "string",
  }),
);
export type RecipeDatasetRow = typeof RecipeDatasetRow.type.infer;

/** The dataset's marker for a missing value (Postgres `\N`), which is not the same as blank. */
const NULL_MARKER = "\\N";

/**
 * A raw CSV row with its missing cells taken out: `\N` and blank cells become absent keys, so the
 * row schema can say "optional" instead of caring about two spellings of nothing.
 */
export function withoutMissingCells(
  row: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(row)) {
    if (value === undefined) continue;
    const trimmed = value.trim();
    if (trimmed === "" || trimmed === NULL_MARKER) continue;
    cleaned[key] = value;
  }
  return cleaned;
}
