import type { ReadonlyDeep } from "type-fest";
import { labelNameKey } from "../names/nameKey.ts";
import { stableId } from "../types/ids.ts";
import { makeRecipeLabel, type RecipeLabel, RecipeLabelId } from "../types/recipeLabel.ts";
import type { LabelPair } from "./recipeCandidate.ts";

/**
 * The `key:value` recipe labels an ingest run puts on recipes, one per distinct name
 * (`cuisine:chinese` once, however many recipes carry it). Ids are **stable**, derived from the
 * name, so the same input gives the same file; a seeded label (one the book already has) keeps the
 * book's own id.
 */
export class RecipeLabelCatalog {
  private readonly byKey = new Map<string, RecipeLabel>();
  private readonly used = new Map<RecipeLabelId, RecipeLabel>();

  public constructor(seed: ReadonlyDeep<RecipeLabel[]> = []) {
    for (const label of seed) {
      const key = labelNameKey(label.name);
      const existing = this.byKey.get(key);
      if (existing === undefined || label.id < existing.id) this.byKey.set(key, { ...label });
    }
  }

  /**
   * The id of the label for `pair`, created if new.
   * @returns `undefined` for a pair with an empty key or value, or a key containing `:`, which
   *   names nothing.
   */
  public idFor(pair: ReadonlyDeep<LabelPair>): RecipeLabelId | undefined {
    if (labelNameKey(pair.key) === "" || labelNameKey(pair.value) === "") return undefined;
    if (labelNameKey(pair.key).includes(":")) return undefined;
    const probe = makeRecipeLabel(stableId(RecipeLabelId, "probe"), pair.key, pair.value);
    const key = labelNameKey(probe.name);
    let label = this.byKey.get(key);
    if (label === undefined) {
      label = { ...probe, id: stableId(RecipeLabelId, `label|${key}`) };
      this.byKey.set(key, label);
    }
    this.used.set(label.id, label);
    return label.id;
  }

  /** Every label that was asked for, sorted by name. */
  public usedLabels(): RecipeLabel[] {
    return [...this.used.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}
