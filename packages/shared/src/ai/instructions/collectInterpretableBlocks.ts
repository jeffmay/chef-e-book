import type { ReadonlyDeep } from "type-fest";
import type { ExportSource } from "../../export/buildExport.ts";
import type { RecipeBookExport } from "../../export/recipeBookExport.ts";
import type { RecipeVersion, Section, SectionItem, TextBlock } from "../../types/recipe.ts";
import { collectIngredientItems } from "../../types/sections.ts";
import type { InterpretBlock } from "./interpretWire.ts";

/** One recipe's text to interpret, with the ingredients its steps may mention. */
export type InterpretJob = {
  recipe_id: string;
  ingredients: { id: string; name: string }[];
  blocks: InterpretBlock[];
};

/**
 * The text blocks of a version that could be steps. A leading section with no header, holding only
 * text, ahead of other sections, is the recipe's introduction rather than part of the method.
 */
export function interpretableBlocks(
  version: ReadonlyDeep<RecipeVersion>,
): ReadonlyDeep<TextBlock>[] {
  const found: ReadonlyDeep<TextBlock>[] = [];
  function walk(contents: ReadonlyDeep<SectionItem[]>) {
    for (const item of contents) {
      if (item.kind === "text_block") {
        if (item.text.trim() !== "") found.push(item);
      } else if (item.kind === "section") {
        walk(item.contents);
      }
    }
  }
  const isIntro = (section: ReadonlyDeep<Section>, index: number) =>
    index === 0 &&
    version.sections.length > 1 &&
    section.header === undefined &&
    section.contents.every((item) => item.kind === "text_block");
  version.sections.forEach((section, index) => {
    if (!isIntro(section, index)) walk(section.contents);
  });
  return found;
}

/**
 * What to ask a model about: the latest version of each recipe in the file. With `skipPresent`,
 * recipes the book already holds that very version of are left out, since importing them writes
 * nothing.
 */
export function collectInterpretableBlocks(
  bundle: ReadonlyDeep<RecipeBookExport>,
  book: ExportSource,
  { skipPresent }: Readonly<{ skipPresent: boolean }>,
): InterpretJob[] {
  const names = new Map<string, string>(
    [...book.ingredients, ...bundle.ingredients].map((i) => [i.id, i.name]),
  );
  const present = new Set<string>(book.recipes.flatMap((r) => r.versions.map((v) => v.id)));
  return bundle.recipes.flatMap((recipe) => {
    const version = recipe.versions.at(-1);
    if (version === undefined || (skipPresent && present.has(version.id))) return [];
    const blocks = interpretableBlocks(version).map(({ id, text }) => ({ id: String(id), text }));
    if (blocks.length === 0) return [];
    const used = new Set<string>([
      ...version.ingredients.map((i) => i.ingredient_id),
      ...collectIngredientItems(version.sections).map((i) => i.ingredient_id),
    ]);
    const ingredients = [...used].flatMap((id) => {
      const name = names.get(id);
      return name === undefined ? [] : [{ id, name }];
    });
    return [{ recipe_id: String(recipe.id), ingredients, blocks }];
  });
}
