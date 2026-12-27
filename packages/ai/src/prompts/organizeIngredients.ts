import {
  Companion,
  isBroaderName,
  type OrganizeItem,
  type ParentSuggestion,
} from "@recipe-book/shared";
import { type } from "arktype";
import type { AiRunner } from "../aiRunner.ts";
import { isSkippable } from "../skippable.ts";

/** How many ingredients go in one prompt; small models lose track of longer lists. */
export const ITEMS_PER_PROMPT = 10;
/** An answer is a few dozen tokens, more for a new parent with many siblings. */
const maxTokensFor = (items: number) => 300 + 150 * items;

/**
 * What the model answers with. It picks by number rather than by id, which small models copy
 * badly, and the shape is flat because they do better with it than with a union.
 */
const OrganizeModelOutput = Companion(
  "OrganizeModelOutput",
  type({
    answers: type({
      item: "number.integer",
      decision: "'keep' | 'same' | 'existing' | 'new_parent'",
      "candidate?": "number.integer",
      "parent_name?": "string",
      "siblings?": "number.integer[]",
    }).array(),
  }),
);
type OrganizeModelOutput = typeof OrganizeModelOutput.type.infer;

const SYSTEM = `You organize a cook's ingredient list into a hierarchy where each parent is a broader kind of its child, such as Cheddar Cheese under Cheese.

For each numbered item, choose one decision:
- "same": one of its candidates is the very same ingredient, and the item only adds how to prepare or serve it. Set "candidate" to its number.
- "existing": one of its candidates is a broader kind of the item. Set "candidate" to its number.
- "new_parent": the item and one or more candidates are kinds of the same thing that is not listed. Set "parent_name" to that thing and "siblings" to the candidates' numbers.
- "keep": neither. Choose this when unsure.

A parent is a kind of food, never an ingredient the item is made from: Tomato is not the parent of Tomato Sauce.

Examples:
Item "Chopped Fresh Parsley for sprinkling on top", candidates 1 "Chopped Fresh Parsley" -> {"decision":"same","candidate":1}
Item "Mature Cheddar Cheese", candidates 1 "Cheese" -> {"decision":"existing","candidate":1}
Item "Shredded Cheddar Cheese", candidates 1 "Cheddar Cheese", 2 "Cheese" -> {"decision":"existing","candidate":1}
Item "Red Onion", candidates 1 "Green Onion", 2 "White Onion" -> {"decision":"new_parent","parent_name":"Onion","siblings":[1,2]}
Item "Peanut Butter", candidates 1 "Butter" -> {"decision":"keep"}
Item "Coconut Milk", candidates 1 "Whole Milk" -> {"decision":"keep"}`;

function describe(item: OrganizeItem, index: number): string {
  const current = item.parent_name === undefined ? "" : ` (now under "${item.parent_name}")`;
  const candidates = item.candidates.map((c, i) => `${i + 1} "${c.name}"`).join(", ");
  return `Item ${index + 1}: "${item.name}"${current}, candidates ${candidates}`;
}

/**
 * The model's answers as suggestions, keeping only those about things it was actually offered, and
 * only a parent or a merge target whose name is made of words in the item's.
 */
function toSuggestions(
  items: readonly OrganizeItem[],
  output: OrganizeModelOutput,
): ParentSuggestion[] {
  const suggestions: ParentSuggestion[] = [];
  const answered = new Set<string>();
  for (const answer of output.answers) {
    const item = items[answer.item - 1];
    if (item === undefined || answered.has(item.id)) continue;
    answered.add(item.id);
    const candidateId = (n: number) => item.candidates[n - 1]?.id;
    if (answer.decision === "existing" || answer.decision === "same") {
      const target =
        answer.candidate === undefined ? undefined : item.candidates[answer.candidate - 1];
      if (target === undefined || !isBroaderName(target.name, item.name)) continue;
      suggestions.push(
        answer.decision === "same"
          ? { item_id: item.id, decision: "merge", target_id: target.id }
          : { item_id: item.id, decision: "existing", parent_id: target.id },
      );
    } else if (answer.decision === "new_parent") {
      const name = answer.parent_name?.trim() ?? "";
      const siblings = (answer.siblings ?? []).flatMap((n) => candidateId(n) ?? []);
      if (name !== "") {
        suggestions.push({
          item_id: item.id,
          decision: "new_parent",
          parent_name: name,
          sibling_ids: [...new Set(siblings)],
        });
      }
    }
  }
  return suggestions;
}

/**
 * Asks about a few ingredients at a time. When a prompt times out or comes back unusable, its
 * ingredients are asked about one by one, so only the one at fault is skipped.
 */
export async function organizeIngredients(
  runner: AiRunner,
  items: readonly OrganizeItem[],
  signal?: AbortSignal,
): Promise<{ suggestions: ParentSuggestion[]; skipped: string[] }> {
  const suggestions: ParentSuggestion[] = [];
  const skipped: string[] = [];

  async function ask(batch: readonly OrganizeItem[]): Promise<void> {
    try {
      const output = await runner.generateObject({
        system: SYSTEM,
        prompt: batch.map(describe).join("\n"),
        schema: OrganizeModelOutput,
        maxTokens: maxTokensFor(batch.length),
        ...(signal && { signal }),
      });
      suggestions.push(...toSuggestions(batch, output));
    } catch (error) {
      if (!isSkippable(error)) throw error;
      const [only] = batch;
      if (batch.length === 1 && only !== undefined) {
        console.warn(`Skipped the ingredient "${only.name}":`, error.message);
        skipped.push(only.id);
        return;
      }
      for (const item of batch) await ask([item]);
    }
  }

  for (let start = 0; start < items.length; start += ITEMS_PER_PROMPT) {
    await ask(items.slice(start, start + ITEMS_PER_PROMPT));
  }
  return { suggestions, skipped };
}
