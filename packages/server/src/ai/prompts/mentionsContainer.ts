import { ingredientNameKey } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";

/** What a step's words may call a container by. */
export type NamedContents = {
  /** What it holds, such as "dry ingredients" or "marinade". */
  descriptor: string;
  ingredient_names: string[];
};

/** Words that stand for a container's whole contents when its descriptor says them. */
const CONTENTS_NOUNS = new Set([
  "dressing",
  "filling",
  "frosting",
  "glaze",
  "icing",
  "marinade",
  "sauce",
  "syrup",
  "topping",
]);

/** The words of a text, each in a form that ignores case and plurals. */
const wordsOf = (text: string) => (text.match(/[\p{L}'’-]+/gu) ?? []).map(ingredientNameKey);

/**
 * The containers a step's words refer to as a whole, as indexes into `containers`: "the flour
 * mixture" is the one that holds flour, "the dry ingredients" and "the marinade" the ones described
 * so. Small models list only the flour for "add the flour mixture", so this is read from the words.
 */
export function mentionedContainers(
  text: string,
  containers: ReadonlyDeep<NamedContents[]>,
): number[] {
  const described = containers.map((c) => new Set(wordsOf(c.descriptor)));
  const holding = containers.map((c) => new Set(c.ingredient_names.flatMap(wordsOf)));
  const words = wordsOf(text);
  const found = new Set<number>();
  words.forEach((word, i) => {
    const next = words[i + 1];
    if (next === "mixture" || next === "ingredient") {
      // What a container is called says more than what happens to be in it
      let index = described.findIndex((d) => d.has(word));
      if (index === -1 && next === "mixture") index = holding.findIndex((h) => h.has(word));
      if (index !== -1) found.add(index);
    } else if (CONTENTS_NOUNS.has(word)) {
      const index = described.findIndex((d) => d.has(word));
      if (index !== -1) found.add(index);
    }
  });
  return [...found].sort((a, b) => a - b);
}
