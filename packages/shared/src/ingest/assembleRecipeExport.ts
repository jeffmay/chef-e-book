import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import {
  EXPORT_FORMAT,
  EXPORT_FORMAT_VERSION,
  type RecipeBookExport,
} from "../export/recipeBookExport.ts";
import { parseKeyValueLabelName } from "../names/keyValueLabel.ts";
import { stableId } from "../types/ids.ts";
import type { Ingredient } from "../types/kitchenware.ts";
import type { RecipeLabel, RecipeLabelId } from "../types/recipeLabel.ts";
import {
  type IngredientItem,
  Recipe,
  RecipeId,
  RecipeIngredientId,
  type RecipeIngredient,
  type RecipeVersion,
  RecipeVersionId,
  type Section,
} from "../types/recipe.ts";
import { type RecipeFolder, RecipeFolderId } from "../types/recipeFolder.ts";
import type { IngredientNormalizer } from "./ingredientNormalizer.ts";
import { KitchenwareCatalog, ingestIngredientLines } from "./kitchenwareCatalog.ts";
import { RecipeLabelCatalog } from "./labelCatalog.ts";
import { RecipeCandidate } from "./recipeCandidate.ts";
import {
  buildDirectionsSection,
  buildIngredientsSection,
  buildIntroSection,
} from "./sectionBuilders.ts";

export type AssembleOptions = ReadonlyDeep<{
  /** Where the recipes came from, for the version description: "Imported from <source_label>". */
  source_label: string;
  /** When given, every recipe goes in one folder of this name. Without it recipes have no folder. */
  folder_name?: string;
  /** Epoch milliseconds: the file's `exported_at`, and the date of a recipe that has none. */
  now: number;
  /** Defaults to `baselineIngredientNormalizer`. */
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
};

export type AssembleResult = { export: RecipeBookExport; report: IngestReport };

/**
 * Builds a whole `RecipeBookExport` — recipes (one version each), the ingredients they use, their
 * `key:value` labels, and optionally a folder — from recipes in the source-neutral
 * `RecipeCandidate` shape. The result is a file the Import button already reads, which then does
 * the matching against the user's book.
 *
 * Never throws: a candidate that cannot be made into a valid recipe is skipped and reported.
 * Everything is deterministic for a given input (ids come from `stableId`), so building twice gives
 * the same file.
 */
export function assembleRecipeExport(
  candidates: ReadonlyDeep<RecipeCandidate[]>,
  options: AssembleOptions,
): AssembleResult {
  const ingredients = new KitchenwareCatalog(options.existing?.ingredients);
  const labels = new RecipeLabelCatalog(options.existing?.recipe_labels);
  const warnings: string[] = [];
  const needsReview: IngestReport["needs_review"] = [];
  let ingredientLines = 0;

  const folder: RecipeFolder | undefined =
    options.folder_name === undefined
      ? undefined
      : {
          id: stableId(RecipeFolderId, `folder|${options.folder_name}`),
          name: options.folder_name,
          tags: [],
          sort_order: "alphabetical",
        };

  const recipes: Recipe[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const checked = RecipeCandidate.type(candidate);
    if (checked instanceof type.errors) {
      warnings.push(`Skipped a recipe that is not usable: ${checked.summary}`);
      continue;
    }
    const seed = checked.source_url ?? `title|${checked.title}`;
    const recipeId = stableId(RecipeId, `recipe|${seed}`);
    if (seen.has(recipeId)) {
      warnings.push(`Skipped "${checked.title}": another recipe already has ${seed}.`);
      continue;
    }

    const ingested = ingestIngredientLines(checked.ingredient_lines, ingredients, {
      idSeed: seed,
      ...(options.normalizer !== undefined && { normalizer: options.normalizer }),
    });
    ingredientLines += checked.ingredient_lines.length;
    for (const entry of ingested.needs_review) {
      needsReview.push({ recipe: checked.title, ...entry });
    }

    const labelIds: RecipeLabelId[] = [];
    for (const pair of checked.labels) {
      const id = labels.idFor(pair);
      if (id === undefined) warnings.push(`"${checked.title}": ignored an empty label.`);
      else if (!labelIds.includes(id)) labelIds.push(id);
    }

    const created = checked.published_at ?? options.now;
    const sections: Section[] = [];
    const intro = buildIntroSection(checked.description, checked.notes, seed);
    if (intro !== undefined) sections.push(intro);
    if (ingested.items.length > 0) sections.push(buildIngredientsSection(ingested.items, seed));
    if (checked.steps.length > 0) sections.push(buildDirectionsSection(checked.steps, seed));

    const version: RecipeVersion = {
      id: stableId(RecipeVersionId, `version|${seed}`),
      recipe_id: recipeId,
      description: `Imported from ${options.source_label}`,
      ingredients: topIngredients(ingested.items, seed),
      sections,
      ...(checked.total_seconds !== undefined &&
        checked.total_seconds > 0 && { estimated_time_seconds: checked.total_seconds }),
      created_at: created,
    };
    const draft = {
      id: recipeId,
      title: checked.title,
      ...(checked.source_url !== undefined && { source_url: checked.source_url }),
      ...(folder !== undefined && { parent_folder_id: folder.id }),
      ...(labelIds.length > 0 && { labels: labelIds }),
      versions: [version],
      created_at: created,
      updated_at: created,
    };
    let valid = Recipe.type(draft);
    if (valid instanceof type.errors && draft.source_url !== undefined) {
      // A page's address that is not a URL should not cost the recipe; keep the recipe without it.
      const { source_url: _dropped, ...withoutUrl } = draft;
      const retry = Recipe.type(withoutUrl);
      if (!(retry instanceof type.errors)) {
        warnings.push(`"${checked.title}": left out a source address that is not a URL.`);
        valid = retry;
      }
    }
    if (valid instanceof type.errors) {
      warnings.push(`Skipped "${checked.title}": ${valid.summary}`);
      continue;
    }
    seen.add(recipeId);
    recipes.push(valid);
  }

  const usedLabels = labels.usedLabels();
  const labelsByKey: Record<string, number> = {};
  for (const label of usedLabels) {
    const key = parseKeyValueLabelName(label.name)?.key ?? "(no key)";
    labelsByKey[key] = (labelsByKey[key] ?? 0) + 1;
  }
  const usedIngredients = ingredients
    .usedIngredients()
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

  return {
    export: {
      format: EXPORT_FORMAT,
      format_version: EXPORT_FORMAT_VERSION,
      exported_at: options.now,
      ingredients: usedIngredients,
      containers: [],
      labels: [],
      recipe_labels: usedLabels,
      recipe_folders: folder === undefined ? [] : [folder],
      recipes: recipes.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id)),
      missing_references: [],
    },
    report: {
      recipes: recipes.length,
      ingredients: usedIngredients.length,
      ingredient_lines: ingredientLines,
      labels: usedLabels.length,
      labels_by_key: labelsByKey,
      needs_review: needsReview,
      warnings,
    },
  };
}

/**
 * The version's ingredient list: one row per distinct ingredient, keeping the first amount. (Like
 * `computeTopIngredients`, but with stable ids, which that one — made for the editor — does not use.)
 */
function topIngredients(items: ReadonlyDeep<IngredientItem[]>, seed: string): RecipeIngredient[] {
  const seen = new Set<string>();
  const rows: RecipeIngredient[] = [];
  for (const item of items) {
    if (seen.has(item.ingredient_id)) continue;
    seen.add(item.ingredient_id);
    rows.push({
      id: stableId(RecipeIngredientId, `${seed}|top|${item.ingredient_id}`),
      ingredient_id: item.ingredient_id,
      ...(item.customAmount !== undefined && {
        amount: { value: { ...item.customAmount.value }, unit: item.customAmount.unit },
      }),
    });
  }
  return rows;
}
