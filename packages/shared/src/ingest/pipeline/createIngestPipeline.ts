import type { ReadonlyDeep } from "type-fest";
import { parseKeyValueLabelName } from "../../names/keyValueLabel.ts";
import { stableId } from "../../types/ids.ts";
import { type Recipe, RecipeId } from "../../types/recipe.ts";
import { type RecipeFolder, RecipeFolderId } from "../../types/recipeFolder.ts";
import { createIngredientNormalizer } from "../ingredientNormalizer.ts";
import { KitchenwareCatalog } from "../kitchenwareCatalog.ts";
import { RecipeLabelCatalog } from "../labelCatalog.ts";
import type { RecipeCandidate } from "../recipeCandidate.ts";
import {
  bundleStage,
  createSectionsStage,
  defaultIngestStages,
  type IngestStages,
} from "./defaultStages.ts";
import { DEFAULT_INGREDIENT_STEPS, type IngredientStep } from "./ingredientSteps.ts";
import { DEFAULT_SECTION_STEPS, type SectionStep } from "./sectionSteps.ts";
import { type Stage, type StageInfo, type StepInfo, stage } from "./stage.ts";
import type { AssembleOptions, AssembleResult, IngestContext, IngestReport } from "./types.ts";

/**
 * How a pipeline is configured. Everything is optional: with nothing given you get the default
 * stages and steps, which is what `assembleRecipeExport` and `parseRecipeDataset` use.
 */
export type IngestPipelineConfig = {
  /** Replace whole stages by name. A stage you leave out keeps its default. */
  stages?: Partial<IngestStages>;
  /**
   * The ingredient step chain (`DEFAULT_INGREDIENT_STEPS` by default). Swap one step by id, add a
   * `lookupStep`, or drop one. Ignored when the run's options give a `normalizer` function.
   */
  ingredient_steps?: readonly IngredientStep[];
  /**
   * The section builders (`DEFAULT_SECTION_STEPS` by default). Ignored when `stages.sections` is
   * given.
   */
  section_steps?: readonly SectionStep[];
};

/** A pipeline: run it over a source, or ask what it is made of. */
export type IngestPipeline<Source> = {
  run: (source: Source, options: AssembleOptions) => AssembleResult;
  /** Every stage, and the steps inside the stages that have them, with their documentation. */
  describe: () => PipelineDescription;
};

export type PipelineDescription = {
  /** The reader, then each stage in the order a run uses them. */
  stages: StageInfo[];
  ingredient_steps: StepInfo[];
  section_steps: StepInfo[];
};

/** The reader's output type: the candidates to run, with whatever the source could not read. */
export type Reader<Source> = Stage<Source, readonly ReadonlyDeep<RecipeCandidate>[], IngestContext>;

/** A reader for sources that are already `RecipeCandidate`s (a scraper's output, a test's fixture). */
export const candidateReader: Reader<readonly ReadonlyDeep<RecipeCandidate>[]> = stage(
  {
    id: "read_candidates",
    summary: "The source is already a list of `RecipeCandidate`s; nothing to read.",
    input: "RecipeCandidate[]",
    output: "RecipeCandidate[]",
    cost: "free",
    deterministic: true,
  },
  (candidates) => candidates,
);

function folderFor(options: AssembleOptions): RecipeFolder | undefined {
  if (options.folder_name === undefined) return undefined;
  return {
    id: stableId(RecipeFolderId, `folder|${options.folder_name}`),
    name: options.folder_name,
    tags: [],
    sort_order: "alphabetical",
  };
}

/** Runs one stage, turning a throw (a flaky model call, say) into a warning instead of a crash. */
function attempt<In, Out>(
  step: Stage<In, Out, IngestContext>,
  input: In,
  context: IngestContext,
  what: string,
): Out | undefined {
  try {
    return step.run(input, context);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    context.warn(`Skipped ${what}: the "${step.info.id}" stage failed (${reason}).`);
    return undefined;
  }
}

/**
 * Builds a pipeline that reads its source with `reader`, then runs every recipe through the
 * stages in order:
 *
 * 1. `validate_candidate`, 2. `ingredients`, 3. `labels`, 4. `sections`, 5. `recipe`,
 * 6. `validate_recipe`; and once for the whole run, 7. `bundle`.
 *
 * Replace any stage (or one step inside `ingredients` or `sections`) through `config`; see
 * `docs/recipe-ingest-pipeline.md`. The run itself owns the parts that are not worth swapping: the
 * per-run catalogs, the folder, stable recipe ids, skipping a recipe that repeats an earlier one,
 * and the report. It never throws: a stage that does is reported and its recipe skipped.
 */
export function createIngestPipelineFrom<Source>(
  reader: Reader<Source>,
  config: IngestPipelineConfig = {},
): IngestPipeline<Source> {
  const ingredientSteps = config.ingredient_steps ?? DEFAULT_INGREDIENT_STEPS;
  const sectionSteps = config.section_steps ?? DEFAULT_SECTION_STEPS;
  const defaults = defaultIngestStages();
  const stages: IngestStages = {
    ...defaults,
    sections: createSectionsStage(sectionSteps),
    ...config.stages,
  };

  const run = (source: Source, options: AssembleOptions): AssembleResult => {
    const warnings: string[] = [];
    const needsReview: IngestReport["needs_review"] = [];
    const context: IngestContext = {
      options,
      ingredients: new KitchenwareCatalog(options.existing?.ingredients),
      labels: new RecipeLabelCatalog(options.existing?.recipe_labels),
      normalizer: options.normalizer ?? createIngredientNormalizer(ingredientSteps),
      folder: folderFor(options),
      warn: (message) => warnings.push(message),
      review: (entry) => needsReview.push(entry),
    };

    const candidates = attempt(reader, source, context, "the source") ?? [];
    let ingredientLines = 0;
    const recipes: Recipe[] = [];
    const seen = new Set<string>();

    for (const raw of candidates) {
      const candidate = attempt(stages.validate_candidate, raw, context, "a recipe");
      if (candidate === undefined) continue;
      const what = `"${candidate.title}"`;
      const seed = candidate.source_url ?? `title|${candidate.title}`;
      const recipeId = stableId(RecipeId, `recipe|${seed}`);
      if (seen.has(recipeId)) {
        warnings.push(`Skipped ${what}: another recipe already has ${seed}.`);
        continue;
      }

      const items = attempt(
        stages.ingredients,
        { recipe_title: candidate.title, lines: candidate.ingredient_lines, seed },
        context,
        what,
      );
      if (items === undefined) continue;
      ingredientLines += candidate.ingredient_lines.length;
      const labelIds = attempt(stages.labels, candidate.labels, context, what);
      if (labelIds === undefined) continue;
      const sections = attempt(stages.sections, { candidate, items, seed }, context, what);
      if (sections === undefined) continue;
      const draft = attempt(
        stages.recipe,
        { candidate, seed, recipe_id: recipeId, items, sections, label_ids: labelIds },
        context,
        what,
      );
      if (draft === undefined) continue;
      const valid = attempt(stages.validate_recipe, draft, context, what);
      if (valid === undefined) continue;
      seen.add(recipeId);
      recipes.push(valid);
    }

    // A replacement bundle stage that fails falls back to the default, so a run still ends with a file.
    const bundled =
      attempt(stages.bundle, { recipes }, context, "the whole file") ??
      attempt(bundleStage, { recipes }, context, "the whole file");
    if (bundled === undefined) throw new Error(warnings.at(-1) ?? "The bundle stage failed.");

    const labelsByKey: Record<string, number> = {};
    for (const label of bundled.recipe_labels) {
      const key = parseKeyValueLabelName(label.name)?.key ?? "(no key)";
      labelsByKey[key] = (labelsByKey[key] ?? 0) + 1;
    }
    return {
      export: bundled,
      report: {
        recipes: bundled.recipes.length,
        ingredients: bundled.ingredients.length,
        ingredient_lines: ingredientLines,
        labels: bundled.recipe_labels.length,
        labels_by_key: labelsByKey,
        needs_review: needsReview,
        warnings,
        stages: [
          { id: reader.info.id },
          { id: stages.validate_candidate.info.id },
          {
            id: stages.ingredients.info.id,
            ...(options.normalizer === undefined && {
              steps: ingredientSteps.map((s) => s.info.id),
            }),
          },
          { id: stages.labels.info.id },
          {
            id: stages.sections.info.id,
            ...(config.stages?.sections === undefined && {
              steps: sectionSteps.map((s) => s.info.id),
            }),
          },
          { id: stages.recipe.info.id },
          { id: stages.validate_recipe.info.id },
          { id: stages.bundle.info.id },
        ],
      },
    };
  };

  return {
    run,
    describe: () => ({
      stages: [
        reader.info,
        stages.validate_candidate.info,
        stages.ingredients.info,
        stages.labels.info,
        stages.sections.info,
        stages.recipe.info,
        stages.validate_recipe.info,
        stages.bundle.info,
      ],
      ingredient_steps: ingredientSteps.map((s) => s.info),
      section_steps: sectionSteps.map((s) => s.info),
    }),
  };
}

/** A pipeline over `RecipeCandidate`s: `assembleRecipeExport` is this, run once. */
export function createIngestPipeline(
  config: IngestPipelineConfig = {},
): IngestPipeline<readonly ReadonlyDeep<RecipeCandidate>[]> {
  return createIngestPipelineFrom(candidateReader, config);
}
