import type { ReadonlyDeep } from "type-fest";
import { ingredientNameKey } from "../../names/nameKey.ts";
import type { OrganizeItem, ParentSuggestion } from "./organizeWire.ts";

/** Words that say what to do with an ingredient, not what it is. */
const SERVING_PHRASES = [
  "plus (?:more|extra)(?: (?:for [\\p{L} ]+|to taste|as needed))?",
  "for (?:garnish(?:ing)?|serving|dusting|drizzling|sprinkling|greasing|frying)",
  "to (?:garnish|serve|taste)",
  "as needed",
  "optional",
  "divided",
];

// "to garnish with" says no more than "to garnish", but "to serve with rice" names something else
const DANGLING_WITH = "(?: with(?=\\s*(?:[,;)]|$)))?";

const SERVING = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${SERVING_PHRASES.join("|")})${DANGLING_WITH}(?![\\p{L}\\p{N}])`,
  "giu",
);

/** The name without its serving phrases, or `undefined` when it has none. */
function withoutServingPhrases(name: string): string | undefined {
  const stripped = name.replace(SERVING, " ");
  if (stripped === name) return undefined;
  return (
    stripped
      // Brackets and punctuation the phrase left behind
      .replace(/\(\s*[,;]?\s*\)/g, " ")
      .replace(/\s+([,;)])/g, "$1")
      .replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, "")
      .replace(/\s+/g, " ")
  );
}

/**
 * The merges that need no model: an ingredient whose name, less phrases such as "for garnish", is
 * the name of one of its candidates. Only the `remaining` items are worth asking a model about.
 */
export function servingPhraseMerges(items: ReadonlyDeep<OrganizeItem[]>): {
  suggestions: ParentSuggestion[];
  remaining: ReadonlyDeep<OrganizeItem>[];
} {
  const suggestions: ParentSuggestion[] = [];
  const remaining: ReadonlyDeep<OrganizeItem>[] = [];
  for (const item of items) {
    const stripped = withoutServingPhrases(item.name);
    const key = stripped === undefined ? "" : ingredientNameKey(stripped);
    const target =
      key === "" ? undefined : item.candidates.find((c) => ingredientNameKey(c.name) === key);
    if (target === undefined) remaining.push(item);
    else suggestions.push({ item_id: item.id, decision: "merge", target_id: target.id });
  }
  return { suggestions, remaining };
}
