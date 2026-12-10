import type { ReadonlyDeep } from "type-fest";
import type { ExportSource } from "../../export/buildExport.ts";
import type { RecipeBookExport } from "../../export/recipeBookExport.ts";
import { copyMeasurement } from "../../import/importPlan.ts";
import { ingredientNameKey } from "../../names/nameKey.ts";
import { wouldCreateParentLoop } from "../../types/ancestry.ts";
import { stableId } from "../../types/ids.ts";
import { type Ingredient, IngredientId } from "../../types/kitchenware.ts";
import type { Measurement } from "../../types/measurement.ts";
import { type IngredientNode, ingredientNodes } from "./ingredientNodes.ts";
import type { ParentSuggestion } from "./organizeWire.ts";

/** One ingredient moving under one parent, for a person to accept or reject. */
export type ParentChangeRow = {
  /** Identifies the change: one ingredient is only ever offered one parent. */
  suggestion_id: string;
  child_name: string;
  parent_name: string;
  /** Whether the parent is an ingredient this change would create. */
  new_parent: boolean;
  /** Whether accepting it would do anything. */
  applies: boolean;
  /** Why it would not. */
  reason?: string;
};

export type ApplyParentOptions = ReadonlyDeep<{
  /** The `suggestion_id`s the person turned down. */
  rejected?: ReadonlySet<string>;
  /** Whether ingredients the book already has may be moved. */
  overwrite: boolean;
}>;

export type AppliedParents = {
  bundle: ReadonlyDeep<RecipeBookExport>;
  rows: ParentChangeRow[];
};

type Proposal = {
  child: IngredientNode;
  /** An ingredient that exists, or one to be created under this key. */
  parent: { node: IngredientNode } | { key: string; name: string };
};

const NEEDS_OVERWRITE =
  'Tick "Overwrite my kitchenware" to move an ingredient the book already has.';
const WOULD_LOOP = "Would make a loop of parents.";

function propose(
  nodes: ReadonlyMap<string, IngredientNode>,
  suggestions: ReadonlyDeep<ParentSuggestion[]>,
): Proposal[] {
  const byKey = new Map<string, IngredientNode>();
  for (const node of [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const key = ingredientNameKey(node.name);
    if (!byKey.has(key)) byKey.set(key, node);
  }
  const proposals = new Map<string, Proposal>();
  const offer = (child: IngredientNode, parent: Proposal["parent"]) => {
    if (proposals.has(child.id)) return;
    if ("node" in parent && (parent.node.id === child.id || parent.node.id === child.parent))
      return;
    proposals.set(child.id, { child, parent });
  };

  for (const suggestion of suggestions) {
    const item = nodes.get(suggestion.item_id);
    if (item === undefined) continue;
    if (suggestion.decision === "existing") {
      const parent = nodes.get(suggestion.parent_id);
      if (parent !== undefined) offer(item, { node: parent });
      continue;
    }
    const name = suggestion.parent_name.trim().replace(/\s+/g, " ");
    const key = ingredientNameKey(name);
    if (key === "" || key === ingredientNameKey(item.name)) continue;
    // A made-up parent only groups names that say its words: a model asked about "Tomato Sauce"
    // will otherwise file "Tomato" under "Sauce"
    const words = key.split(" ");
    const children = [item, ...suggestion.sibling_ids.flatMap((id) => nodes.get(id) ?? [])].filter(
      (child) => {
        const childKey = ingredientNameKey(child.name);
        const childWords = new Set(childKey.split(" "));
        return childKey !== key && words.every((word) => childWords.has(word));
      },
    );
    const existing = byKey.get(key);
    // A parent made for a single ingredient groups nothing
    if (existing === undefined && new Set(children.map((c) => c.id)).size < 2) continue;
    for (const child of children) {
      offer(child, existing === undefined ? { key, name } : { node: existing });
    }
  }
  return [...proposals.values()];
}

/**
 * Applies a model's suggested parents to a copy of the file's ingredients, so the ordinary import
 * plan then creates, moves, and (with overwrite) updates them. Nothing is written here.
 *
 * - An ingredient only the file has gets its `parent_id` set.
 * - One the book already has is moved only when `overwrite` is on, by putting it in the file with
 *   its new parent (otherwise the book's entry as it stands).
 * - A new parent is created once however many suggestions name it, and slots in **between**: it
 *   takes the parent its children shared before.
 */
export function applyParentSuggestions(
  bundle: ReadonlyDeep<RecipeBookExport>,
  book: ExportSource,
  suggestions: ReadonlyDeep<ParentSuggestion[]>,
  options: ApplyParentOptions,
): AppliedParents {
  const nodes = ingredientNodes(bundle, book, options.overwrite);
  const proposals = propose(nodes, suggestions);
  const blocked = (p: Proposal) => !options.overwrite && p.child.book !== undefined;
  const accepted = proposals.filter((p) => !blocked(p) && !options.rejected?.has(p.child.id));

  // What each new parent's children shared before anything moved
  const sharedParents = new Map<string, string | undefined>();
  for (const { child, parent } of accepted) {
    if ("node" in parent) continue;
    if (!sharedParents.has(parent.key)) sharedParents.set(parent.key, child.parent);
    else if (sharedParents.get(parent.key) !== child.parent) {
      sharedParents.set(parent.key, undefined);
    }
  }

  const parents = new Map<string, string | undefined>(
    [...nodes.values()].map((n) => [n.id, n.parent]),
  );
  const parentOf = (id: string) => parents.get(id);
  const created = new Map<string, { id: string; name: string; amount: Measurement }>();
  const moved = new Map<string, string>();
  const looping = new Set<string>();

  const amountOf = (node: IngredientNode): Measurement | undefined => {
    const source = node.book ?? bundle.ingredients.find((i) => node.fileIds.includes(i.id));
    return source === undefined ? undefined : copyMeasurement(source.default_measurement_value);
  };

  for (const { child, parent } of accepted) {
    let parentId: string;
    if ("node" in parent) {
      parentId = parent.node.id;
    } else {
      const made = created.get(parent.key);
      if (made !== undefined) {
        parentId = made.id;
      } else {
        const amount = amountOf(child);
        if (amount === undefined) continue;
        parentId = stableId(IngredientId, `ai-parent|${parent.key}`);
        const above = sharedParents.get(parent.key);
        if (above !== undefined && wouldCreateParentLoop(parentOf, parentId, above)) {
          looping.add(child.id);
          continue;
        }
        parents.set(parentId, above);
        created.set(parent.key, { id: parentId, name: parent.name, amount });
      }
    }
    if (wouldCreateParentLoop(parentOf, child.id, parentId)) {
      looping.add(child.id);
      continue;
    }
    parents.set(child.id, parentId);
    moved.set(child.id, parentId);
  }

  const loadParent = (id: string | undefined) =>
    id === undefined ? {} : { parent_id: IngredientId.type.assert(id) };

  const ingredients: ReadonlyDeep<Ingredient>[] = bundle.ingredients.map((entry) => {
    for (const [childId, parentId] of moved) {
      if (nodes.get(childId)?.fileIds.includes(entry.id)) {
        return { ...entry, ...loadParent(parentId) };
      }
    }
    return entry;
  });
  for (const [childId, parentId] of moved) {
    const node = nodes.get(childId);
    if (node?.book !== undefined && node.fileIds.length === 0) {
      ingredients.push({ ...node.book, ...loadParent(parentId) });
    }
  }
  for (const { id, name, amount } of created.values()) {
    // Left out when every one of its children turned out to make a loop
    if (![...moved.values()].includes(id)) continue;
    ingredients.push({
      kind: "ingredient",
      id: IngredientId.type.assert(id),
      name,
      default_measurement_value: amount,
      labels: new Set<never>(),
      ...loadParent(parents.get(id)),
    });
  }

  const rows = proposals.map((proposal): ParentChangeRow => {
    const { child, parent } = proposal;
    const reason = blocked(proposal)
      ? NEEDS_OVERWRITE
      : looping.has(child.id)
        ? WOULD_LOOP
        : undefined;
    return {
      suggestion_id: child.id,
      child_name: child.name,
      parent_name: "node" in parent ? parent.node.name : parent.name,
      new_parent: !("node" in parent),
      applies: reason === undefined,
      ...(reason !== undefined && { reason }),
    };
  });
  rows.sort((a, b) => a.child_name.localeCompare(b.child_name));

  return { bundle: { ...bundle, ingredients }, rows };
}
