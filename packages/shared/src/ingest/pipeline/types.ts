import type { ReadonlyDeep } from "type-fest";
import type { RecipeBookExport } from "../../export/recipeBookExport.ts";
import type { Ingredient } from "../../types/kitchenware.ts";
import type { RecipeLabel } from "../../types/recipeLabel.ts";
import type { RecipeFolder } from "../../types/recipeFolder.ts";
import type { IngredientNormalizer } from "../ingredientNormalizer.ts";
import type { KitchenwareCatalog } from "../kitchenwareCatalog.ts";
import type { RecipeLabelCatalog } from "../labelCatalog.ts";

/** What a run is told about where its recipes came from and what the destination already has. */
export type AssembleOptions = ReadonlyDeep<{
  /** Where the recipes came from, for the version description: "Imported from <source_label>". */
  source_label: string;
  /** When given, every recipe goes in one folder of this name. Without it recipes have no folder. */
  folder_name?: string;
  /** Epoch milliseconds: the file's `exported_at`, and the date of a recipe that has none. */
  now: number;
  /**
   * Replaces the whole ingredient step chain with one function. Prefer `ingredient_steps` on the
   * pipeline config, which swaps one job at a time.
   */
  normalizer?: IngredientNormalizer;
  /** What the destination book already has, so its ids are reused instead of new ones made. */
  existing?: { ingredients?: Ingredient[]; recipe_labels?: RecipeLabel[] };
}>;

/** What an ingest run did, including everything a person may want to double-check. */
export type IngestReport = {
  recipes: number;
  ingredients: number;
  ingredient_lines: number;
  labels: number;
  /** How many distinct labels each key has: `{ cuisine: 4, category: 9 }`. */
  labels_by_key: Record<string, number>;
  /** Ingredient lines the normalizer was unsure of. */
  needs_review: Array<{ recipe: string; raw: string; reason: string }>;
  /** Candidates skipped, and fields dropped, with the reason. */
  warnings: string[];
  /** The stages (and steps inside them) this run used, in order, so a result says how it was made. */
  stages: Array<{ id: string; steps?: string[] }>;
};

export type AssembleResult = { export: RecipeBookExport; report: IngestReport };

/**
 * What every stage can see and report to. Catalogs are per run, so ids and ingredient defaults are
 * shared across the recipes of one run and nothing leaks into the next.
 */
export type IngestContext = {
  readonly options: AssembleOptions;
  readonly ingredients: KitchenwareCatalog;
  readonly labels: RecipeLabelCatalog;
  /** The ingredient step chain (or the `normalizer` option) as one function. */
  readonly normalizer: IngredientNormalizer;
  /** The folder every recipe goes in, when `folder_name` was given. */
  readonly folder: RecipeFolder | undefined;
  /** Records something worth knowing that did not stop the run. Never throws. */
  warn: (message: string) => void;
  /** Records an ingredient line a person (or a better normalizer) should look at. */
  review: (entry: { recipe: string; raw: string; reason: string }) => void;
};
