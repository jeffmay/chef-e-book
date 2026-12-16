import type { ReadonlyDeep } from "type-fest";
import { ingredientNameKey } from "../names/nameKey.ts";
import { stableId } from "../types/ids.ts";
import {
  type Ingredient,
  type IngredientId,
  IngredientId as IngredientIdCompanion,
} from "../types/kitchenware.ts";
import type { Measurement } from "../types/measurement.ts";
import { type IngredientItem, SectionItemId } from "../types/recipe.ts";
import type { IngredientNormalizer } from "./ingredientNormalizer.ts";
import { baselineIngredientNormalizer } from "./ingredientNormalizer.ts";
import type { RawIngredientLine } from "./recipeCandidate.ts";

/** The amount an ingredient gets as its default when its first line had no quantity. */
const FALLBACK_AMOUNT = {
  value: { numerator: 1, denominator: 1 },
  unit: "whole",
} as const satisfies Measurement;

/**
 * The ingredients an ingest run uses, one per `ingredientNameKey` ("Eggs" and "egg" are one).
 *
 * A new ingredient gets a **stable id** from its name key, so the same input gives the same file.
 * Seed it with a book's existing ingredients and a name the book already has resolves to the
 * book's own id instead of a new ingredient, which is how a by-URL import reuses what is there.
 * An ingredient's default amount is the first amount seen for it.
 */
export class KitchenwareCatalog {
  private readonly byKey = new Map<string, Ingredient>();
  private readonly used = new Map<IngredientId, Ingredient>();

  public constructor(seed: ReadonlyDeep<Ingredient[]> = []) {
    for (const ingredient of seed) {
      const key = ingredientNameKey(ingredient.name);
      // The lowest id wins a duplicate, the same rule the name index uses.
      const existing = this.byKey.get(key);
      if (existing === undefined || ingredient.id < existing.id) {
        this.byKey.set(key, { ...ingredient, labels: new Set(ingredient.labels) });
      }
    }
  }

  /** The id of the ingredient called `name`, created (with `amount` as its default) if new. */
  public idFor(name: string, amount: Measurement | undefined): IngredientId {
    const key = ingredientNameKey(name);
    let ingredient = this.byKey.get(key);
    if (ingredient === undefined) {
      ingredient = {
        kind: "ingredient",
        id: stableId(IngredientIdCompanion, `ingredient|${key}`),
        name: name.trim(),
        default_measurement_value: amount ?? FALLBACK_AMOUNT,
        labels: new Set(),
      };
      this.byKey.set(key, ingredient);
    }
    this.used.set(ingredient.id, ingredient);
    return ingredient.id;
  }

  /** Every ingredient that was asked for, in the order first used. */
  public usedIngredients(): Ingredient[] {
    return [...this.used.values()];
  }
}

export type IngestIngredientLinesResult = {
  items: IngredientItem[];
  /** Lines the normalizer was not sure of. */
  needs_review: Array<{ raw: string; reason: string }>;
};

/**
 * Normalizes ingredient lines into section rows, registering each ingredient in `catalog`.
 *
 * This is the entry point for bringing in "just the ingredients": a recipe's list, a pasted
 * shopping list, a scraped page. `idSeed` should be unique to the thing the rows belong to (a
 * recipe's seed), so the same rows always get the same ids.
 */
export function ingestIngredientLines(
  lines: ReadonlyDeep<RawIngredientLine[]>,
  catalog: KitchenwareCatalog,
  options: { idSeed: string; normalizer?: IngredientNormalizer },
): IngestIngredientLinesResult {
  const normalize = options.normalizer ?? baselineIngredientNormalizer;
  const items: IngredientItem[] = [];
  const needsReview: Array<{ raw: string; reason: string }> = [];
  lines.forEach((line, index) => {
    const normalized = normalize(line);
    if (normalized.needs_review === true) {
      needsReview.push({ raw: line.raw, reason: normalized.review_reason ?? "needs review" });
    }
    items.push({
      kind: "ingredient",
      id: stableId(SectionItemId, `${options.idSeed}|ingredient|${index}|${line.raw}`),
      ingredient_id: catalog.idFor(normalized.name, normalized.amount),
      ...(normalized.amount !== undefined && { customAmount: normalized.amount }),
      ...(normalized.note !== undefined && { notes: [normalized.note] }),
    });
  });
  return { items, needs_review: needsReview };
}
