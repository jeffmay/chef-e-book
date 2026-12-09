import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { EXPORT_FORMAT, EXPORT_FORMAT_VERSION } from "../../export/recipeBookExport.ts";
import type { RecipeBookExport } from "../../export/recipeBookExport.ts";
import { stableId } from "../../types/ids.ts";
import {
  type IngredientItem,
  Recipe,
  type RecipeId,
  RecipeIngredientId,
  type RecipeIngredient,
  type RecipeVersion,
  RecipeVersionId,
  type Section,
} from "../../types/recipe.ts";
import type { RecipeLabelId } from "../../types/recipeLabel.ts";
import { ingestIngredientLines } from "../kitchenwareCatalog.ts";
import { type LabelPair, RecipeCandidate } from "../recipeCandidate.ts";
import { DEFAULT_SECTION_STEPS, type SectionStep } from "./sectionSteps.ts";
import { type Stage, stage } from "./stage.ts";
import type { IngestContext } from "./types.ts";

/**
 * The stages every run goes through, per recipe, in this order, then the bundle once at the end.
 * Each is a plain function with documented input and output; replace any of them through
 * `createIngestPipeline({ stages: { ... } })`. A stage that returns `undefined` where a result is
 * expected skips that recipe, and should say why with `context.warn`.
 */

type S<In, Out> = Stage<In, Out, IngestContext>;

/** What the `ingredients` stage gets. */
export type IngredientsInput = ReadonlyDeep<{
  /** The recipe's title, for the review list. */
  recipe_title: string;
  /** The raw lines, with whatever the source already split out. */
  lines: RecipeCandidate["ingredient_lines"];
  /** Unique to the recipe, for stable row ids. */
  seed: string;
}>;

/** What the `sections` stage gets. */
export type SectionsInput = ReadonlyDeep<{
  candidate: RecipeCandidate;
  items: IngredientItem[];
  seed: string;
}>;

/** What the `recipe` stage gets: everything the earlier stages made. */
export type RecipeInput = ReadonlyDeep<{
  candidate: RecipeCandidate;
  seed: string;
  recipe_id: RecipeId;
  items: IngredientItem[];
  sections: Section[];
  label_ids: RecipeLabelId[];
}>;

/** What the `bundle` stage gets: the recipes that passed validation. */
export type BundleInput = { recipes: Recipe[] };

/** One slot per stage: replace any to change how that part of the run works. */
export type IngestStages = {
  /** Checks a candidate is usable; returns it, or `undefined` to skip it. */
  validate_candidate: S<ReadonlyDeep<RecipeCandidate>, RecipeCandidate | undefined>;
  /** Raw ingredient lines to normalized ingredient rows (and registers each ingredient in the run). */
  ingredients: S<IngredientsInput, IngredientItem[]>;
  /** A recipe's `{ key, value }` pairs to the ids of its recipe labels. */
  labels: S<ReadonlyDeep<LabelPair[]>, RecipeLabelId[]>;
  /** The sections of a recipe version. */
  sections: S<SectionsInput, Section[]>;
  /** Everything the earlier stages made, to one recipe with one version, before it is checked. */
  recipe: S<RecipeInput, ReadonlyDeep<Recipe>>;
  /** Checks the finished recipe against the app's schema; returns it, or `undefined` to skip it. */
  validate_recipe: S<ReadonlyDeep<Recipe>, Recipe | undefined>;
  /** The recipes (and the ingredients, labels and folder they use) as an export file. */
  bundle: S<BundleInput, RecipeBookExport>;
};

// ---------------------------------------------------------------------------
// validate_candidate
// ---------------------------------------------------------------------------

export const validateCandidateStage: IngestStages["validate_candidate"] = stage(
  {
    id: "validate_candidate",
    summary:
      "Checks the candidate against the `RecipeCandidate` schema; an unusable one is skipped.",
    input: "RecipeCandidate",
    output: "RecipeCandidate | undefined",
    cost: "free",
    deterministic: true,
  },
  (candidate, context) => {
    const checked = RecipeCandidate.type(candidate);
    if (checked instanceof type.errors) {
      context.warn(`Skipped a recipe that is not usable: ${checked.summary}`);
      return undefined;
    }
    return checked;
  },
);

// ---------------------------------------------------------------------------
// ingredients
// ---------------------------------------------------------------------------

export const ingredientsStage: IngestStages["ingredients"] = stage(
  {
    id: "ingredients",
    summary:
      "Normalizes each line with the run's ingredient step chain, dedupes ingredients by name key into the run's catalog, and gives rows stable ids.",
    input: "RawIngredientLine[]",
    output: "IngredientItem[]",
    cost: "free",
    deterministic: true,
  },
  ({ lines, seed, recipe_title }, context) => {
    const result = ingestIngredientLines(lines, context.ingredients, {
      idSeed: seed,
      normalizer: context.normalizer,
    });
    for (const entry of result.needs_review) context.review({ recipe: recipe_title, ...entry });
    return result.items;
  },
);

// ---------------------------------------------------------------------------
// labels
// ---------------------------------------------------------------------------

export const labelsStage: IngestStages["labels"] = stage(
  {
    id: "labels",
    summary:
      "Turns each `key:value` pair into a recipe label from the run's catalog (deduped by name key, stable ids). Values are kept as found; cleaning junk values is a job for a replacement.",
    input: "LabelPair[]",
    output: "RecipeLabelId[]",
    cost: "free",
    deterministic: true,
  },
  (pairs, context) => {
    const ids: RecipeLabelId[] = [];
    for (const pair of pairs) {
      const id = context.labels.idFor(pair);
      if (id === undefined) context.warn(`Ignored an empty label ("${pair.key}:${pair.value}").`);
      else if (!ids.includes(id)) ids.push(id);
    }
    return ids;
  },
);

// ---------------------------------------------------------------------------
// sections
// ---------------------------------------------------------------------------

/** The sections stage built from a list of section steps; the default uses `DEFAULT_SECTION_STEPS`. */
export function createSectionsStage(
  steps: readonly SectionStep[] = DEFAULT_SECTION_STEPS,
): IngestStages["sections"] {
  return stage(
    {
      id: "sections",
      summary: `Builds the version's sections by running ${steps.length} section step(s) in order: ${steps.map((s) => s.info.id).join(", ")}.`,
      input: "RecipeCandidate + IngredientItem[]",
      output: "Section[]",
      cost: steps.some((s) => s.info.cost === "expensive")
        ? "expensive"
        : steps.some((s) => s.info.cost === "cheap")
          ? "cheap"
          : "free",
      deterministic: steps.every((s) => s.info.deterministic),
    },
    (input) => {
      const sections: Section[] = [];
      for (const step of steps) {
        const section = step.build(input);
        if (section !== undefined) sections.push(section);
      }
      return sections;
    },
  );
}

// ---------------------------------------------------------------------------
// recipe
// ---------------------------------------------------------------------------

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

export const recipeStage: IngestStages["recipe"] = stage(
  {
    id: "recipe",
    summary:
      'Assembles one recipe with one version ("Imported from <source>"): stable ids, the version\'s ingredient list, the time estimate when the source gave a positive total, and the destination folder.',
    input: "pieces made by the earlier stages",
    output: "Recipe",
    cost: "free",
    deterministic: true,
  },
  ({ candidate, seed, recipe_id, items, sections, label_ids }, context) => {
    const created = candidate.published_at ?? context.options.now;
    const version: ReadonlyDeep<RecipeVersion> = {
      id: stableId(RecipeVersionId, `version|${seed}`),
      recipe_id,
      description: `Imported from ${context.options.source_label}`,
      ingredients: topIngredients(items, seed),
      sections,
      ...(candidate.total_seconds !== undefined &&
        candidate.total_seconds > 0 && { estimated_time_seconds: candidate.total_seconds }),
      created_at: created,
    };
    return {
      id: recipe_id,
      title: candidate.title,
      ...(candidate.source_url !== undefined && { source_url: candidate.source_url }),
      ...(context.folder !== undefined && { parent_folder_id: context.folder.id }),
      ...(label_ids.length > 0 && { labels: label_ids }),
      versions: [version],
      created_at: created,
      updated_at: created,
    };
  },
);

// ---------------------------------------------------------------------------
// validate_recipe
// ---------------------------------------------------------------------------

export const validateRecipeStage: IngestStages["validate_recipe"] = stage(
  {
    id: "validate_recipe",
    summary:
      "Checks the recipe against the app's `Recipe` schema; a `source_url` that is not a URL is dropped (with a warning) rather than costing the recipe.",
    input: "Recipe",
    output: "Recipe | undefined",
    cost: "free",
    deterministic: true,
  },
  (draft, context) => {
    const valid = Recipe.type(draft);
    if (!(valid instanceof type.errors)) return valid;
    if (draft.source_url !== undefined) {
      const { source_url: _dropped, ...withoutUrl } = draft;
      const retry = Recipe.type(withoutUrl);
      if (!(retry instanceof type.errors)) {
        context.warn(`"${draft.title}": left out a source address that is not a URL.`);
        return retry;
      }
    }
    context.warn(`Skipped "${draft.title}": ${valid.summary}`);
    return undefined;
  },
);

// ---------------------------------------------------------------------------
// bundle
// ---------------------------------------------------------------------------

export const bundleStage: IngestStages["bundle"] = stage(
  {
    id: "bundle",
    summary:
      "Wraps the recipes in a `RecipeBookExport`: the ingredients and recipe labels the run used, the folder, sorted by name then id.",
    input: "Recipe[]",
    output: "RecipeBookExport",
    cost: "free",
    deterministic: true,
  },
  ({ recipes }, context) => ({
    format: EXPORT_FORMAT,
    format_version: EXPORT_FORMAT_VERSION,
    exported_at: context.options.now,
    ingredients: context.ingredients
      .usedIngredients()
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    containers: [],
    labels: [],
    recipe_labels: context.labels.usedLabels(),
    recipe_folders: context.folder === undefined ? [] : [context.folder],
    recipes: [...recipes].sort(
      (a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id),
    ),
    missing_references: [],
  }),
);

/** The stages a pipeline starts from. */
export function defaultIngestStages(): IngestStages {
  return {
    validate_candidate: validateCandidateStage,
    ingredients: ingredientsStage,
    labels: labelsStage,
    sections: createSectionsStage(),
    recipe: recipeStage,
    validate_recipe: validateRecipeStage,
    bundle: bundleStage,
  };
}
