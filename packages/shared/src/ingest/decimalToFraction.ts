import { makeFraction } from "../math/fraction.ts";
import type { Fraction } from "../types/measurement.ts";

/** Denominators recipes actually use; a quantity within `TOLERANCE` of one of these snaps to it. */
const COMMON_DENOMINATORS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16] as const;
const TOLERANCE = 1e-3;
const MAX_DENOMINATOR = 64;

/**
 * An exact fraction for a decimal quantity read from text: `0.33333334326744` is 1/3, `1.5` is
 * 3/2, `2` is 2/1. Float noise from a scraper (single-precision thirds) is snapped away by trying
 * the denominators cooking uses first; anything else falls back to the closest fraction with a
 * denominator of at most 64.
 *
 * @returns `undefined` for a quantity that is not a positive finite number.
 */
export function decimalToFraction(value: number): Fraction | undefined {
  if (!Number.isFinite(value) || value <= 0) return undefined;
  for (const denominator of COMMON_DENOMINATORS) {
    const numerator = Math.round(value * denominator);
    if (numerator > 0 && Math.abs(value - numerator / denominator) < TOLERANCE) {
      return makeFraction(numerator, denominator);
    }
  }
  let best = makeFraction(Math.max(1, Math.round(value)), 1);
  let bestError = Math.abs(value - best.numerator / best.denominator);
  for (let denominator = 2; denominator <= MAX_DENOMINATOR; denominator++) {
    const numerator = Math.round(value * denominator);
    if (numerator <= 0) continue;
    const error = Math.abs(value - numerator / denominator);
    if (error < bestError) {
      best = makeFraction(numerator, denominator);
      bestError = error;
    }
  }
  return best;
}
