/**
 * How the pieces of the ingest pipeline describe themselves.
 *
 * Every stage and every step carries an `info` record, so the pipeline can list what it is made of
 * (`IngestPipeline.describe()`, the CLI's `--list-stages`) and a person choosing a replacement can
 * compare what it costs and whether it gives the same answer twice.
 */

/**
 * What running a stage or step costs, in rough terms.
 * - `free`: pure code, microseconds per recipe.
 * - `cheap`: a lookup, a local model, or a file read: milliseconds, no money.
 * - `expensive`: a network call or a language model: seconds and/or money per recipe.
 */
export type StageCost = "free" | "cheap" | "expensive";

/** Documentation for one step inside a stage. */
export type StepInfo = {
  /** Stable name, `snake_case`. A step is replaced, removed or reordered by this id. */
  id: string;
  /** One sentence: what it does and, when it matters, what it leaves to another step. */
  summary: string;
  cost: StageCost;
  /** The same input always gives the same output. A model-backed step usually is not. */
  deterministic: boolean;
};

/** Documentation for a whole stage. */
export type StageInfo = StepInfo & {
  /** The input's type, in words (`"RecipeCandidate"`). */
  input: string;
  output: string;
};

/**
 * One swappable stage: documentation plus a plain synchronous function.
 *
 * It is synchronous on purpose. A slow approach (a classifier, a language model, a web fetch) runs
 * ahead of time, keeps its answers in a lookup, and is wrapped as a stage or step that reads the
 * lookup, so a run stays fast, repeatable and testable.
 */
export type Stage<In, Out, Context> = {
  readonly info: StageInfo;
  readonly run: (input: In, context: Context) => Out;
};

/** Builds a `Stage`; it exists so a stage reads as one declaration. */
export function stage<In, Out, Context>(
  info: StageInfo,
  run: (input: In, context: Context) => Out,
): Stage<In, Out, Context> {
  return { info, run };
}
