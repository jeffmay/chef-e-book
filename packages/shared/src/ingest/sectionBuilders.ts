import type { ReadonlyDeep } from "type-fest";
import { stableId } from "../types/ids.ts";
import {
  type IngredientItem,
  type Section,
  type SectionItem,
  SectionItemId,
  type TextBlock,
} from "../types/recipe.ts";
import { decodeHtmlEntities } from "./ingestText.ts";
import type { LineGroup } from "./recipeCandidate.ts";

/**
 * Section rows for text a source gave us, each usable on its own (to bring in just a recipe's
 * directions, say). `idSeed` is unique to the thing the rows belong to, so ids are stable.
 */

/**
 * `rows` with each group's rows moved into a sub-section headed by its name. Rows in no group keep
 * their place ahead of them. `rows[i]` is what line `i` became (`undefined` when it became
 * nothing). A row two groups claim goes to the first, and a group left empty makes no section.
 */
function groupRows<Row extends SectionItem>(
  rows: readonly (Row | undefined)[],
  groups: ReadonlyDeep<LineGroup[]>,
  idSeed: string,
): SectionItem[] {
  const taken = new Set<number>();
  const sections: Section[] = [];
  groups.forEach((group, index) => {
    const contents: Row[] = [];
    for (let i = group.start; i < Math.min(group.start + group.count, rows.length); i++) {
      const row = rows[i];
      if (row === undefined || taken.has(i)) continue;
      taken.add(i);
      contents.push(row);
    }
    if (contents.length === 0) return;
    sections.push({
      kind: "section",
      id: stableId(SectionItemId, `${idSeed}|group|${index}|${group.name}`),
      header: decodeHtmlEntities(group.name).trim(),
      contents,
    });
  });
  const loose = rows.flatMap((row, i) => (row === undefined || taken.has(i) ? [] : [row]));
  return [...loose, ...sections];
}

/**
 * A section holding the ingredient rows, headed "Ingredients", with a sub-section for each of
 * `groups` (which count `items`).
 */
export function buildIngredientsSection(
  items: ReadonlyDeep<IngredientItem[]>,
  idSeed: string,
  groups: ReadonlyDeep<LineGroup[]> = [],
): Section {
  const rows = items.map((item) => ({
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
  }));
  return {
    kind: "section",
    id: stableId(SectionItemId, `${idSeed}|section|ingredients`),
    header: "Ingredients",
    contents: groupRows(rows, groups, `${idSeed}|ingredients`),
  };
}

/**
 * One plain text block per step, in order, headed "Directions". Steps are text, not `Instruction`s:
 * an instruction is a short verb ("bake"), and turning a sentence into one is a job for a parser
 * that understands sentences. Each of `groups` (which count `steps`) gets a sub-section.
 */
export function buildDirectionsSection(
  steps: readonly string[],
  idSeed: string,
  groups: ReadonlyDeep<LineGroup[]> = [],
): Section {
  let count = 0;
  const rows = steps.map((step): TextBlock | undefined => {
    const text = decodeHtmlEntities(step).trim();
    if (text === "") return undefined;
    return {
      kind: "text_block",
      id: stableId(SectionItemId, `${idSeed}|step|${count++}|${text}`),
      text,
    };
  });
  return {
    kind: "section",
    id: stableId(SectionItemId, `${idSeed}|section|directions`),
    header: "Directions",
    contents: groupRows(rows, groups, `${idSeed}|directions`),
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
