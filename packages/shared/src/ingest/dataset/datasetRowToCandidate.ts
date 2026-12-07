import type { ReadonlyDeep } from "type-fest";
import { decodeHtmlEntities, parseIsoDurationSeconds, splitList } from "../ingestText.ts";
import type { LabelPair, RawIngredientLine, RecipeCandidate } from "../recipeCandidate.ts";
import type { RecipeDatasetRow } from "./recipeDatasetRow.ts";

/** `key:value` labels for a row: one per category, cuisine, country and diet type it lists. */
export function datasetRowLabels(row: ReadonlyDeep<RecipeDatasetRow>): LabelPair[] {
  const pairs: LabelPair[] = [];
  const add = (key: string, text: string | undefined) => {
    for (const value of splitList(decodeHtmlEntities(text ?? ""))) pairs.push({ key, value });
  };
  add("category", row.recipe_category);
  add("cuisine", row.cuisine);
  add("country", row.country);
  add("diet_type", row.diet_types);
  return pairs;
}

function ingredientLines(row: ReadonlyDeep<RecipeDatasetRow>): RawIngredientLine[] {
  if (row.ingredients_parsed !== undefined) {
    return row.ingredients_parsed.map((parsed) => ({
      raw: parsed.raw,
      ...(typeof parsed.quantity === "number" && { quantity: parsed.quantity }),
      ...(typeof parsed.unit === "string" && { unit: parsed.unit }),
      ...(typeof parsed.ingredient === "string" && { name: parsed.ingredient }),
      ...(typeof parsed.metric_unit === "string" && { metric_unit: parsed.metric_unit }),
    }));
  }
  // No parsed column: the plain strings are all there is, and the normalizer works from `raw`.
  return (row.ingredients ?? []).map((raw) => ({ raw }));
}

/** One validated dataset row as the source-neutral candidate the rest of the ingest works from. */
export function datasetRowToCandidate(row: ReadonlyDeep<RecipeDatasetRow>): RecipeCandidate {
  const totalSeconds =
    row.total_time === undefined ? undefined : parseIsoDurationSeconds(row.total_time);
  const published = row.date_published === undefined ? Number.NaN : Date.parse(row.date_published);
  const notes: string[] = [];
  if (row.author !== undefined) notes.push(`Author: ${row.author}`);
  if (row.recipe_yield !== undefined) notes.push(`Yield: ${row.recipe_yield}`);
  if (row.source !== undefined) notes.push(`Source: ${row.source}`);
  return {
    title: decodeHtmlEntities(row.name).trim(),
    source_url: row.recipe_url,
    ...(row.description !== undefined && { description: row.description }),
    ingredient_lines: ingredientLines(row),
    steps: [...(row.recipe_instructions ?? [])],
    labels: datasetRowLabels(row),
    ...(totalSeconds !== undefined && { total_seconds: totalSeconds }),
    ...(Number.isFinite(published) && { published_at: published }),
    ...(notes.length > 0 && { notes }),
  };
}
