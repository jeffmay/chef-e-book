import type { ReadonlyDeep } from "type-fest";
import type { ExportSource } from "../../export/buildExport.ts";
import type { RecipeBookExport } from "../../export/recipeBookExport.ts";
import { buildNameIndex, findNameClash } from "../../names/nameIndex.ts";
import { ingredientNameKey } from "../../names/nameKey.ts";
import type { Ingredient } from "../../types/kitchenware.ts";

/**
 * One ingredient as it will be once the file is imported: the book's, the file's, or both when the
 * import would match them. Matching is the same as `planImport`'s: by id, else by name key.
 */
export type IngredientNode = {
  /** The book's id when the book has it, else the file's. */
  id: string;
  name: string;
  /** The node id of its parent, as things stand before any suggestion. */
  parent?: string;
  book?: ReadonlyDeep<Ingredient>;
  /** The ids the file knows it by. */
  fileIds: string[];
};

export function ingredientNodes(
  bundle: ReadonlyDeep<RecipeBookExport>,
  book: ExportSource,
  overwrite: boolean,
): Map<string, IngredientNode> {
  const inBook = new Map<string, ReadonlyDeep<Ingredient>>(book.ingredients.map((i) => [i.id, i]));
  const index = buildNameIndex(
    book.ingredients.map((i) => ({ id: String(i.id), key: ingredientNameKey(i.name) })),
  );
  const nodes = new Map<string, IngredientNode>();
  for (const entry of book.ingredients) {
    nodes.set(entry.id, { id: entry.id, name: entry.name, book: entry, fileIds: [] });
  }

  const toNode = new Map<string, string>();
  const createdByKey = new Map<string, string>();
  for (const entry of bundle.ingredients) {
    const key = ingredientNameKey(entry.name);
    const matched =
      inBook.get(entry.id)?.id ?? findNameClash(index, key) ?? createdByKey.get(key) ?? entry.id;
    toNode.set(entry.id, matched);
    const node = nodes.get(matched);
    if (node === undefined) {
      nodes.set(matched, { id: matched, name: entry.name, fileIds: [entry.id] });
      createdByKey.set(key, matched);
    } else {
      node.fileIds.push(entry.id);
    }
  }

  const resolve = (id: string | undefined) =>
    id === undefined ? undefined : (toNode.get(id) ?? (inBook.has(id) ? id : undefined));
  const fileParents = new Map<string, string>();
  for (const entry of bundle.ingredients) {
    const node = toNode.get(entry.id);
    const parent = resolve(entry.parent_id);
    if (node !== undefined && parent !== undefined && !fileParents.has(node)) {
      fileParents.set(node, parent);
    }
  }
  for (const node of nodes.values()) {
    // The book's own entry stands unless overwriting, when the file's parent (if any) replaces it
    const parent =
      node.book === undefined || overwrite
        ? (fileParents.get(node.id) ?? node.book?.parent_id)
        : node.book.parent_id;
    if (parent !== undefined && parent !== node.id && nodes.has(parent)) node.parent = parent;
  }
  return nodes;
}
