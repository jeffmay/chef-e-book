import type { ReadonlyDeep } from "type-fest";
import {
  createIngestPipeline,
  type IngestPipelineConfig,
} from "./pipeline/createIngestPipeline.ts";
import type { AssembleOptions, AssembleResult } from "./pipeline/types.ts";
import type { RecipeCandidate } from "./recipeCandidate.ts";

export type { AssembleOptions, AssembleResult, IngestReport } from "./pipeline/types.ts";

/**
 * Builds a whole `RecipeBookExport` — recipes (one version each), the ingredients they use, their
 * `key:value` recipe labels, and optionally a folder — from recipes in the source-neutral
 * `RecipeCandidate` shape. The result is a file the Import button already reads, which then does
 * the matching against the user's book.
 *
 * This is the default pipeline, run once. To change how a stage or step works, pass `config`
 * (`IngestPipelineConfig`) or build the pipeline yourself with `createIngestPipeline`; the stages
 * and steps are documented in `docs/recipe-ingest-pipeline.md`.
 *
 * Never throws: a candidate that cannot be made into a valid recipe is skipped and reported.
 * Everything is deterministic for a given input (ids come from `stableId`), so building twice gives
 * the same file.
 */
export function assembleRecipeExport(
  candidates: ReadonlyDeep<RecipeCandidate[]>,
  options: AssembleOptions,
  config?: IngestPipelineConfig,
): AssembleResult {
  return createIngestPipeline(config).run(candidates, options);
}
