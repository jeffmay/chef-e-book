import { type } from "arktype";
import { Companion } from "./companion.ts";
import { IdCompanion } from "./ids.ts";
import { recipeLabelName } from "../names/keyValueLabel.ts";
import { LabelBase } from "./label.ts";

export const RecipeLabelId = IdCompanion("RecipeLabelId", 7);
export type RecipeLabelId = typeof RecipeLabelId.type.infer;

/**
 * A `key:value` label on a recipe: `cuisine:chinese`, `category:condiment`, `country:brazil`,
 * `diet_type:vegetarian`. A recipe can carry several with the same key (`category:dinner` and
 * `category:lunch`).
 *
 * `key` and `value` are the data; `name` is always `key:value`, built by `recipeLabelName` (which
 * trims, lowercases and folds accents), so it is what pickers show and what uniqueness is judged on.
 * Recipe labels are kept apart from `KitchenwareLabel`s: their own map, their own ids, their own
 * array in an export file.
 */
export const RecipeLabel = Companion(
  "RecipeLabel",
  type({
    "...": LabelBase.type,
    label_type: "'recipe'",
    id: RecipeLabelId.type,
    key: "string > 0",
    value: "string > 0",
  }),
);
export type RecipeLabel = typeof RecipeLabel.type.infer;

/**
 * A recipe label from a key and a value, normalized (`recipeLabelName`) so `name` is `key:value`.
 * @throws if either half is empty after normalizing, or the key contains `:`.
 */
export function makeRecipeLabel(id: RecipeLabelId, key: string, value: string): RecipeLabel {
  const name = recipeLabelName(key, value);
  const at = name.indexOf(":");
  return {
    label_type: "recipe",
    id,
    name,
    key: name.slice(0, at),
    value: name.slice(at + 1),
  };
}
