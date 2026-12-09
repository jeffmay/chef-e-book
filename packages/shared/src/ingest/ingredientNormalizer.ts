import type { ReadonlyDeep } from "type-fest";
import type { Measurement } from "../types/measurement.ts";
import {
  DEFAULT_INGREDIENT_STEPS,
  type IngredientStep,
  startIngredientDraft,
} from "./pipeline/ingredientSteps.ts";
import type { RawIngredientLine } from "./recipeCandidate.ts";

/** An ingredient line after normalizing: what to call it, how much, and anything left over. */
export type NormalizedIngredient = {
  /** The ingredient's name. Never empty. */
  name: string;
  amount?: Measurement;
  /** Text that belongs with the row but not in the name: a source unit word, a prep note. */
  note?: string;
  /** The normalizer was not confident; a person (or a smarter normalizer) should look at it. */
  needs_review?: boolean;
  review_reason?: string;
};

/**
 * Turns one raw ingredient line into a name and an amount.
 *
 * This is the seam for better normalizing. It is synchronous on purpose: a slower approach (a
 * classifier, a language model) runs ahead of time over the lines, keeps its answers in a lookup,
 * and is wrapped as a normalizer that reads the lookup — nothing else needs to change.
 */
export type IngredientNormalizer = (line: ReadonlyDeep<RawIngredientLine>) => NormalizedIngredient;

/**
 * Builds a normalizer from a chain of steps (`pipeline/ingredientSteps.ts`): each reads the draft so
 * far and returns a better one. Swap, drop, add or reorder steps to change one job without
 * rewriting the rest. The result never has an empty name: a chain that leaves it empty falls back to
 * the raw line and flags the row.
 */
export function createIngredientNormalizer(
  steps: readonly IngredientStep[] = DEFAULT_INGREDIENT_STEPS,
): IngredientNormalizer {
  return (line) => {
    let draft = startIngredientDraft(line);
    for (const step of steps) draft = step.apply(draft, line);
    let { name, review } = draft;
    if (name.trim() === "") {
      name = draft.raw.trim() === "" ? line.raw : draft.raw;
      review = "no name could be found; the raw line is used";
    }
    return {
      name,
      ...(draft.amount !== undefined && { amount: draft.amount }),
      ...(draft.notes.length > 0 && { note: draft.notes.join("; ") }),
      ...(review !== undefined && { needs_review: true, review_reason: review }),
    };
  };
}

/**
 * The plain normalizer: it trusts the source and only fills gaps. It is
 * `createIngredientNormalizer(DEFAULT_INGREDIENT_STEPS)`; see that file for what each step does and
 * where a better one slots in. It does **not** split off prep notes, merge synonyms or fix
 * spelling; that is the job of a smarter step.
 */
export const baselineIngredientNormalizer: IngredientNormalizer = createIngredientNormalizer();
