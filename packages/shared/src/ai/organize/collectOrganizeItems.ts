import type { ReadonlyDeep } from "type-fest";
import type { ExportSource } from "../../export/buildExport.ts";
import type { RecipeBookExport } from "../../export/recipeBookExport.ts";
import { ingredientNodes } from "./ingredientNodes.ts";
import type { OrganizeItem } from "./organizeWire.ts";
import { parentCandidates } from "./parentCandidates.ts";

/**
 * What to ask a model about: each ingredient in the file that has some plausible parent or sibling,
 * with the short list it may choose from. An ingredient with no candidates is never sent.
 */
export function collectOrganizeItems(
  bundle: ReadonlyDeep<RecipeBookExport>,
  book: ExportSource,
): OrganizeItem[] {
  const nodes = ingredientNodes(bundle, book, false);
  const pool = [...nodes.values()].map(({ id, name }) => ({ id, name }));
  const items: OrganizeItem[] = [];
  for (const node of nodes.values()) {
    if (node.fileIds.length === 0) continue;
    const candidates = parentCandidates(
      node,
      pool.filter((entry) => entry.id !== node.parent),
    );
    if (candidates.length === 0) continue;
    const parentName = node.parent === undefined ? undefined : nodes.get(node.parent)?.name;
    items.push({
      id: node.id,
      name: node.name,
      candidates,
      ...(parentName !== undefined && { parent_name: parentName }),
    });
  }
  return items.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
