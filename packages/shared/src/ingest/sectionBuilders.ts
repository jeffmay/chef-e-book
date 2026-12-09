import type { ReadonlyDeep } from "type-fest";
import { stableId } from "../types/ids.ts";
import {
  type IngredientItem,
  type Section,
  SectionItemId,
  type TextBlock,
} from "../types/recipe.ts";
import { decodeHtmlEntities } from "./ingestText.ts";

/**
 * Section rows for text a source gave us, each usable on its own (to bring in just a recipe's
 * directions, say). `idSeed` is unique to the thing the rows belong to, so ids are stable.
 */

/** A section holding the ingredient rows, headed "Ingredients". */
export function buildIngredientsSection(
  items: ReadonlyDeep<IngredientItem[]>,
  idSeed: string,
): Section {
  return {
    kind: "section",
    id: stableId(SectionItemId, `${idSeed}|section|ingredients`),
    header: "Ingredients",
    contents: items.map((item) => ({
      kind: "ingredient" as const,
      id: item.id,
      ingredient_id: item.ingredient_id,
      ...(item.customAmount !== undefined && {
        customAmount: {
          value: { ...item.customAmount.value },
          unit: item.customAmount.unit,
        },
      }),
      ...(item.notes !== undefined && { notes: [...item.notes] }),
    })),
  };
}

/**
 * One plain text block per step, in order, headed "Directions". Steps are text, not `Instruction`s:
 * an instruction is a short verb ("bake"), and turning a sentence into one is a job for a parser
 * that understands sentences.
 */
export function buildDirectionsSection(steps: readonly string[], idSeed: string): Section {
  const contents: TextBlock[] = steps
    .map((step) => decodeHtmlEntities(step).trim())
    .filter((text) => text !== "")
    .map((text, index) => ({
      kind: "text_block" as const,
      id: stableId(SectionItemId, `${idSeed}|step|${index}|${text}`),
      text,
    }));
  return {
    kind: "section",
    id: stableId(SectionItemId, `${idSeed}|section|directions`),
    header: "Directions",
    contents,
  };
}

/**
 * A header-less section with a description and a few facts about the recipe (author, yield,
 * source) as the block's notes. `undefined` when there is nothing to say.
 */
export function buildIntroSection(
  description: string | undefined,
  notes: readonly string[] | undefined,
  idSeed: string,
): Section | undefined {
  const text = decodeHtmlEntities(description ?? "").trim();
  const noteList = (notes ?? []).map((n) => decodeHtmlEntities(n).trim()).filter((n) => n !== "");
  if (text === "" && noteList.length === 0) return undefined;
  return {
    kind: "section",
    id: stableId(SectionItemId, `${idSeed}|section|intro`),
    contents: [
      {
        kind: "text_block",
        id: stableId(SectionItemId, `${idSeed}|intro`),
        text,
        ...(noteList.length > 0 && { notes: noteList }),
      },
    ],
  };
}
