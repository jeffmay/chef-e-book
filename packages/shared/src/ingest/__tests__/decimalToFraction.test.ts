import { describe, expect, it } from "vitest";
import { decimalToFraction } from "../decimalToFraction.ts";

describe("decimalToFraction", () => {
  it.each([
    [0.33333334326744, 1, 3],
    [0.6666666865348816, 2, 3],
    [0.25, 1, 4],
    [0.75, 3, 4],
    [1.5, 3, 2],
    [2, 2, 1],
    [0.125, 1, 8],
    [2.25, 9, 4],
    [0.2, 1, 5],
  ])("turns %f into %i/%i", (value, numerator, denominator) => {
    expect(decimalToFraction(value)).toEqual({ numerator, denominator });
  });

  it("falls back to the closest small fraction for an unusual quantity", () => {
    const fraction = decimalToFraction(0.4375 + 0.0004);
    expect(fraction).toBeDefined();
    expect(
      Math.abs(0.4379 - (fraction?.numerator ?? 0) / (fraction?.denominator ?? 1)),
    ).toBeLessThan(0.005);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("has no fraction for %f", (value) => {
    expect(decimalToFraction(value)).toBeUndefined();
  });
});
