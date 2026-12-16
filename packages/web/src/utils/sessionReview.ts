import type { RecipeVersion, Session, SessionReview } from "@recipe-book/shared";
import {
  collectIngredientItems,
  collectInstructions,
  minimumEstimatedSeconds,
  removeSectionItemsById,
  resolveEstimatedSeconds,
  resolveSecondsPerIngredient,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";

/**
 * The review a completed session starts with, before the completion page has saved one: the
 * version as it was cooked, with the skipped items marked to be left out.
 */
export function defaultSessionReview(
  session: ReadonlyDeep<Session>,
  version: ReadonlyDeep<RecipeVersion>,
  bookSecondsPerIngredient: number,
): ReadonlyDeep<SessionReview> {
  const checkables = [
    ...collectIngredientItems(version.sections),
    ...collectInstructions(version.sections),
  ];
  const secondsPerIngredient = resolveSecondsPerIngredient(version, bookSecondsPerIngredient);
  return {
    sections: version.sections,
    skipped_ids: checkables
      .filter((item) => session.item_states[item.id]?.skipped === true)
      .map((item) => item.id),
    seconds_per_ingredient: secondsPerIngredient,
    estimated_time_seconds: resolveEstimatedSeconds(version, secondsPerIngredient),
  };
}

/**
 * What saving a reviewed session writes: the sections without the skipped items, and the time
 * fields, with the estimate no lower than what the kept items take.
 */
export function reviewedContent(
  review: ReadonlyDeep<SessionReview>,
): ReadonlyDeep<Omit<SessionReview, "skipped_ids">> {
  const sections = removeSectionItemsById(review.sections, new Set(review.skipped_ids));
  const minimum = minimumEstimatedSeconds({ sections }, review.seconds_per_ingredient);
  return {
    sections,
    estimated_time_seconds: Math.max(minimum, review.estimated_time_seconds),
    seconds_per_ingredient: review.seconds_per_ingredient,
  };
}
