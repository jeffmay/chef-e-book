import type { ReadonlyDeep } from "type-fest";
import type { ExportSource } from "../export/buildExport.ts";
import type { RecipeBookExport } from "../export/recipeBookExport.ts";
import { labelNameKey } from "../names/nameKey.ts";
import { stableId } from "../types/ids.ts";
import { KitchenwareLabelId } from "../types/kitchenware.ts";
import type { Section, SectionItem } from "../types/recipe.ts";
import { ingredientNodes } from "./organize/ingredientNodes.ts";

/** The label an ingredient the model did not answer about is imported with. */
export const AI_SKIPPED_LABEL_NAME = "ai-skipped";
/** The note a block of text the model did not interpret is imported with. */
export const AI_SKIPPED_NOTE = "ai-skipped: the AI did not interpret this text";

/** What the model gave no answer about, by the ids it was asked with. */
export type SkippedItems = {
  /** `OrganizeItem` ids. */
  ingredients: string[];
  /** Blocks of recipe text. */
  blocks: { recipe_id: string; block_id: string }[];
  /** Recipes whose containers it did not infer. */
  containers?: string[];
};

/** One skipped thing, for a person to see and come back to. */
export type SkippedRow =
  | {
      kind: "ingredient";
      id: string;
      name: string;
      /** False for one the book has and the import leaves alone. */
      tagged: boolean;
    }
  | { kind: "block"; id: string; recipe_id: string; recipe_title: string; text: string }
  /** Its ingredients are left ungrouped; nothing in the file is marked. */
  | { kind: "containers"; id: string; recipe_id: string; recipe_title: string };

export type TaggedSkipped = {
  bundle: ReadonlyDeep<RecipeBookExport>;
  rows: SkippedRow[];
};

/**
 * Marks, in a copy of the file, what the model did not answer about: ingredients get the
 * `ai-skipped` label and blocks of text a note, so they can be found and dealt with later.
 *
 * `original` is the file as the model was asked about it; `changed` is the same file with the
 * accepted suggestions applied, which is what gets marked. Nothing is written here.
 */
export function tagSkippedItems(
  changed: ReadonlyDeep<RecipeBookExport>,
  original: ReadonlyDeep<RecipeBookExport>,
  book: ExportSource,
  skipped: ReadonlyDeep<SkippedItems>,
  { overwrite }: Readonly<{ overwrite: boolean }>,
): TaggedSkipped {
  const unanswered: Extract<SkippedRow, { kind: "ingredient" }>[] = [];

  const nodes = ingredientNodes(original, book, overwrite);
  const kept = new Set<string>(changed.ingredients.map((i) => i.id));
  const toTag = new Set<string>();
  for (const id of new Set(skipped.ingredients)) {
    const node = nodes.get(id);
    if (node === undefined) continue;
    // The book's own entry is only touched when the file's version is to replace it
    const tagged = node.book === undefined || overwrite;
    if (tagged) {
      // One a suggestion merged away is no longer imported, so there is nothing to label
      if (!node.fileIds.some((fileId) => kept.has(fileId))) continue;
      for (const fileId of node.fileIds) toTag.add(fileId);
    }
    unanswered.push({ kind: "ingredient", id, name: node.name, tagged });
  }
  const rows: SkippedRow[] = unanswered.sort((a, b) => a.name.localeCompare(b.name));

  let { ingredients, labels } = changed;
  if (ingredients.some((i) => toTag.has(i.id))) {
    const key = labelNameKey(AI_SKIPPED_LABEL_NAME);
    const existing = labels.find((l) => labelNameKey(l.name) === key);
    const labelId = existing?.id ?? stableId(KitchenwareLabelId, key);
    if (existing === undefined) {
      labels = [
        ...labels,
        {
          label_type: "kitchenware",
          id: labelId,
          name: AI_SKIPPED_LABEL_NAME,
          kinds: new Set(["ingredient"]),
        },
      ];
    }
    ingredients = ingredients.map((entry) =>
      toTag.has(entry.id)
        ? { ...entry, labels: new Set([...entry.labels, KitchenwareLabelId.type.assert(labelId)]) }
        : entry,
    );
  }

  const ungrouped = new Set(skipped.containers);
  const recipes = changed.recipes.map((recipe) => {
    if (ungrouped.has(recipe.id)) {
      rows.push({
        kind: "containers",
        id: recipe.id,
        recipe_id: recipe.id,
        recipe_title: recipe.title,
      });
    }
    const ids = new Set(
      skipped.blocks.filter((b) => b.recipe_id === recipe.id).map((b) => b.block_id),
    );
    const version = recipe.versions.at(-1);
    if (ids.size === 0 || version === undefined) return recipe;

    const mark = (contents: ReadonlyDeep<SectionItem[]>): ReadonlyDeep<SectionItem>[] =>
      contents.map((item) => {
        if (item.kind === "section") return { ...item, contents: mark(item.contents) };
        if (item.kind !== "text_block" || !ids.has(item.id)) return item;
        rows.push({
          kind: "block",
          id: item.id,
          recipe_id: recipe.id,
          recipe_title: recipe.title,
          text: item.text,
        });
        if (item.notes?.includes(AI_SKIPPED_NOTE)) return item;
        return { ...item, notes: [...(item.notes ?? []), AI_SKIPPED_NOTE] };
      });
    const sections: ReadonlyDeep<Section>[] = version.sections.map((section) => ({
      ...section,
      contents: mark(section.contents),
    }));
    return { ...recipe, versions: [...recipe.versions.slice(0, -1), { ...version, sections }] };
  });

  return { bundle: { ...changed, ingredients, labels, recipes }, rows };
}
