import type { ReadonlyDeep } from "type-fest";
import { keyValueLabelName } from "../names/keyValueLabel.ts";
import { labelNameKey } from "../names/nameKey.ts";
import { stableId } from "../types/ids.ts";
import { type KitchenwareLabel, KitchenwareLabelId } from "../types/kitchenware.ts";
import type { LabelPair } from "./recipeCandidate.ts";

/**
 * The `key:value` labels an ingest run puts on recipes, one per distinct name
 * (`cuisine:chinese` once, however many recipes carry it). Ids are **stable**, derived from the
 * name, so the same input gives the same file; a seeded label (one the book already has) keeps the
 * book's own id.
 */
export class LabelCatalog {
  private readonly byKey = new Map<string, KitchenwareLabel>();
  private readonly used = new Map<KitchenwareLabelId, KitchenwareLabel>();

  public constructor(seed: ReadonlyDeep<KitchenwareLabel[]> = []) {
    for (const label of seed) {
      const key = labelNameKey(label.name);
      const existing = this.byKey.get(key);
      if (existing === undefined || label.id < existing.id) {
        this.byKey.set(key, { ...label, kinds: new Set(label.kinds) });
      }
    }
  }

  /**
   * The id of the label for `pair`, creating it as a `"recipe"` label if new.
   * @returns `undefined` for a pair with an empty key or value, which names nothing.
   */
  public idFor(pair: ReadonlyDeep<LabelPair>): KitchenwareLabelId | undefined {
    if (labelNameKey(pair.key) === "" || labelNameKey(pair.value) === "") return undefined;
    const name = keyValueLabelName(pair.key, pair.value);
    const key = labelNameKey(name);
    let label = this.byKey.get(key);
    if (label === undefined) {
      label = {
        id: stableId(KitchenwareLabelId, `label|${key}`),
        name,
        kinds: new Set(["recipe"]),
      };
      this.byKey.set(key, label);
    } else if (!label.kinds.has("recipe")) {
      label = { ...label, kinds: new Set([...label.kinds, "recipe" as const]) };
      this.byKey.set(key, label);
    }
    this.used.set(label.id, label);
    return label.id;
  }

  /** Every label that was asked for, sorted by name. */
  public usedLabels(): KitchenwareLabel[] {
    return [...this.used.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}
