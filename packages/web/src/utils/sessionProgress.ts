import type { RecipeVersion, Session, SectionItemId } from "@recipe-book/shared";
import {
  computeItemWeights,
  progressFraction,
  resolveEstimatedSeconds,
  resolveSecondsPerIngredient,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";

/** How far a session is through its version. Checked and skipped items both count as done. */
export function sessionProgress(
  session: ReadonlyDeep<Session>,
  version: ReadonlyDeep<RecipeVersion>,
  bookSecondsPerIngredient: number,
): { itemIds: SectionItemId[]; percent: number; remainingSeconds: number } {
  const secondsPerIngredient = resolveSecondsPerIngredient(version, bookSecondsPerIngredient);
  const totalSeconds = resolveEstimatedSeconds(version, secondsPerIngredient);
  const weights = computeItemWeights(version, totalSeconds, secondsPerIngredient);
  const doneIds = new Set(
    Object.entries(session.item_states)
      .filter(([, state]) => state.checked || state.skipped === true)
      .map(([id]) => id),
  );
  const fraction = progressFraction(weights, doneIds);
  return {
    itemIds: [...weights.keys()],
    percent: Math.round(fraction * 100),
    remainingSeconds: Math.max(0, Math.round(totalSeconds * (1 - fraction))),
  };
}
