import type { ReadonlyDeep } from "type-fest";
import type { ExportSource } from "../../export/buildExport.ts";
import type { RecipeBookExport } from "../../export/recipeBookExport.ts";
import { copyMeasurement } from "../../import/importPlan.ts";
import { ingredientNameKey } from "../../names/nameKey.ts";
import { wouldCreateParentLoop } from "../../types/ancestry.ts";
import { stableId } from "../../types/ids.ts";
import { type Ingredient, IngredientId, type KitchenwareLabelId } from "../../types/kitchenware.ts";
import type { Measurement } from "../../types/measurement.ts";
import { type IngredientNode, ingredientNodes } from "./ingredientNodes.ts";
import { type MergedReference, mergeNote, mergeVersionReferences } from "./mergeReferences.ts";
import type { ParentSuggestion } from "./organizeWire.ts";

/** Merge an ingredient into the target, or put it under the target. */
export type SuggestionAction = "merge" | "parent";

/** What a person chose in place of a suggestion. */
export type SuggestionEdit = {
  action: SuggestionAction;
  /** An ingredient the book or the file has, else one to create. */
  target_name: string;
};

/** One change to one ingredient, for a person to accept, reject, or edit. */
export type OrganizeRow = {
  /** Identifies the change: one ingredient is only ever offered one. */
  suggestion_id: string;
  child_name: string;
  action: SuggestionAction;
  /** The ingredient it is merged into or put under. */
  target_name: string;
  /** Whether the target is an ingredient this change would create. */
  new_target: boolean;
  /** For a merge, what the ingredient's recipe rows keep of its name. */
  note?: string;
  /** Whether a person changed it. */
  edited: boolean;
  /** The other rows whose new target is the same one. */
  shared_with: string[];
  /** Why this ingredient cannot be merged, whatever the action says now. */
  merge_blocked?: string;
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
  /** What the person chose instead, by `suggestion_id`. */
  edits?: Record<string, SuggestionEdit>;
}>;

export type AppliedParents = {
  bundle: ReadonlyDeep<RecipeBookExport>;
  rows: OrganizeRow[];
};

type Target =
  | { kind: "existing"; node: IngredientNode }
  /** One to be created under this key. */
  | { kind: "new"; key: string; name: string };

type Proposal = {
  child: IngredientNode;
  action: SuggestionAction;
  target: Target;
  edited: boolean;
};

type Created = {
  id: string;
  name: string;
  amount: Measurement;
  labels: ReadonlySet<KitchenwareLabelId>;
};

const NEEDS_OVERWRITE =
  'Tick "Overwrite my kitchenware" to move an ingredient the book already has.';
const IN_THE_BOOK = "Only ingredients being imported can be merged away.";
const WOULD_LOOP = "Would make a loop of parents.";
const INTO_ITSELF = "Would merge an ingredient into itself.";

const cleanName = (name: string) => name.trim().replace(/\s+/g, " ");

function propose(
  nodes: ReadonlyMap<string, IngredientNode>,
  suggestions: ReadonlyDeep<ParentSuggestion[]>,
  edits: ReadonlyDeep<Record<string, SuggestionEdit>>,
): Proposal[] {
  const byKey = new Map<string, IngredientNode>();
  for (const node of [...nodes.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const key = ingredientNameKey(node.name);
    if (!byKey.has(key)) byKey.set(key, node);
  }
  const proposals = new Map<string, Proposal>();
  const offer = (child: IngredientNode, action: SuggestionAction, target: Target) => {
    if (proposals.has(child.id)) return;
    if (target.kind === "existing") {
      if (target.node.id === child.id) return;
      if (action === "parent" && target.node.id === child.parent) return;
    }
    proposals.set(child.id, { child, action, target, edited: false });
  };

  for (const suggestion of suggestions) {
    const item = nodes.get(suggestion.item_id);
    if (item === undefined) continue;
    if (suggestion.decision === "existing" || suggestion.decision === "merge") {
      const merge = suggestion.decision === "merge";
      const node = nodes.get(merge ? suggestion.target_id : suggestion.parent_id);
      if (node !== undefined) {
        offer(item, merge ? "merge" : "parent", { kind: "existing", node });
      }
      continue;
    }
    const name = cleanName(suggestion.parent_name);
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
      offer(
        child,
        "parent",
        existing === undefined ? { kind: "new", key, name } : { kind: "existing", node: existing },
      );
    }
  }

  // A person's choice stands as made: the rules above are for what a model says
  for (const [id, proposal] of proposals) {
    const edit = edits[id];
    if (edit === undefined) continue;
    const name = cleanName(edit.target_name);
    const key = ingredientNameKey(name);
    const node = byKey.get(key);
    if (key === "" || node?.id === id || key === ingredientNameKey(proposal.child.name)) continue;
    proposals.set(id, {
      child: proposal.child,
      action: edit.action,
      target: node === undefined ? { kind: "new", key, name } : { kind: "existing", node },
      edited: true,
    });
  }
  return [...proposals.values()];
}

/**
 * Applies suggested merges and parents to a copy of the file, so the ordinary import plan then
 * creates, moves, and (with overwrite) updates them. Nothing is written here.
 *
 * - A merged ingredient is left out, and the recipes (and any ingredient under it) point at the
 *   target. Only an ingredient the file alone has can be merged away.
 * - An ingredient only the file has gets its `parent_id` set.
 * - One the book already has is moved only when `overwrite` is on, by putting it in the file with
 *   its new parent (otherwise the book's entry as it stands).
 * - A new ingredient is created once however many changes name it, and slots in **between**: it
 *   takes the parent its children shared before.
 */
export function applyParentSuggestions(
  bundle: ReadonlyDeep<RecipeBookExport>,
  book: ExportSource,
  suggestions: ReadonlyDeep<ParentSuggestion[]>,
  options: ApplyParentOptions,
): AppliedParents {
  const nodes = ingredientNodes(bundle, book, options.overwrite);
  const proposals = propose(nodes, suggestions, options.edits ?? {});
  const blockedBy = ({ child, action }: Proposal) => {
    if (child.book === undefined) return undefined;
    if (action === "merge") return IN_THE_BOOK;
    return options.overwrite ? undefined : NEEDS_OVERWRITE;
  };
  const accepted = proposals.filter(
    (p) => blockedBy(p) === undefined && !options.rejected?.has(p.child.id),
  );
  const refused = new Map<string, string>();

  const sourceOf = (node: IngredientNode) =>
    node.book ?? bundle.ingredients.find((i) => node.fileIds.includes(i.id));
  const amountOf = (node: IngredientNode): Measurement | undefined => {
    const source = sourceOf(node);
    return source === undefined ? undefined : copyMeasurement(source.default_measurement_value);
  };
  const newId = (key: string) => stableId(IngredientId, `ai-parent|${key}`);
  const idOf = (target: Target) => (target.kind === "new" ? newId(target.key) : target.node.id);

  // Merges first: everything after has to know what is going away. `into` follows chains
  const merges = new Map<string, string>();
  const into = (id: string): string => {
    const next = merges.get(id);
    return next === undefined ? id : into(next);
  };
  for (const { child, action, target } of accepted) {
    if (action !== "merge") continue;
    if (into(idOf(target)) === child.id) refused.set(child.id, INTO_ITSELF);
    else merges.set(child.id, idOf(target));
  }

  // The parent each ingredient has once the merged ones are gone, before anything moves
  const parents = new Map<string, string>();
  const parentOf = (id: string) => parents.get(id);
  const effectiveParent = (node: IngredientNode): string | undefined => {
    let parent = node.parent;
    const seen = new Set<string>();
    // An ingredient under one that merges into it takes that one's parent
    while (parent !== undefined && !seen.has(parent) && into(parent) === node.id) {
      seen.add(parent);
      parent = nodes.get(parent)?.parent;
    }
    return parent === undefined ? undefined : into(parent);
  };
  for (const node of nodes.values()) {
    if (merges.has(node.id)) continue;
    const parent = effectiveParent(node);
    if (parent !== undefined && !wouldCreateParentLoop(parentOf, node.id, parent)) {
      parents.set(node.id, parent);
    }
  }

  // What each new ingredient's children shared before anything moved
  const sharedParents = new Map<string, string | undefined>();
  for (const { child, target } of accepted) {
    if (target.kind === "existing" || refused.has(child.id)) continue;
    const parent = child.parent === undefined ? undefined : into(child.parent);
    if (!sharedParents.has(target.key)) sharedParents.set(target.key, parent);
    else if (sharedParents.get(target.key) !== parent) sharedParents.set(target.key, undefined);
  }

  const created = new Map<string, Created>();
  for (const { child, action, target } of accepted) {
    if (target.kind === "existing" || refused.has(child.id)) continue;
    // Merged into a name nothing has yet, an ingredient is only renamed: its labels come along
    const labels = action === "merge" ? [...(sourceOf(child)?.labels ?? [])] : [];
    const earlier = created.get(target.key);
    if (earlier !== undefined) {
      created.set(target.key, { ...earlier, labels: new Set([...earlier.labels, ...labels]) });
      continue;
    }
    const amount = amountOf(child);
    if (amount === undefined) continue;
    const id = newId(target.key);
    const above = sharedParents.get(target.key);
    if (above !== undefined && !wouldCreateParentLoop(parentOf, id, above)) parents.set(id, above);
    created.set(target.key, { id, name: target.name, amount, labels: new Set(labels) });
  }

  const moved = new Set<string>();
  for (const { child, action, target } of accepted) {
    if (action !== "parent" || refused.has(child.id)) continue;
    if (target.kind === "new" && !created.has(target.key)) continue;
    const parent = into(idOf(target));
    if (wouldCreateParentLoop(parentOf, child.id, parent)) {
      refused.set(child.id, WOULD_LOOP);
      continue;
    }
    parents.set(child.id, parent);
    moved.add(child.id);
  }

  // ----- the changed file ---------------------------------------------------------------------
  const gone = new Set<string>([...merges.keys()].flatMap((id) => nodes.get(id)?.fileIds ?? []));
  const nodeIdOf = new Map<string, string>(
    [...nodes.values()].flatMap((node) => node.fileIds.map((id) => [id, node.id] as const)),
  );
  const under = (
    entry: ReadonlyDeep<Ingredient>,
    parent: string | undefined,
  ): ReadonlyDeep<Ingredient> => {
    const { parent_id: _, ...rest } = entry;
    return {
      ...rest,
      ...(parent !== undefined && { parent_id: IngredientId.type.assert(parent) }),
    };
  };

  const ingredients = bundle.ingredients
    .filter((entry) => !gone.has(entry.id))
    .map((entry) => {
      const node = nodeIdOf.get(entry.id) ?? entry.id;
      const lostParent = entry.parent_id !== undefined && gone.has(entry.parent_id);
      return moved.has(node) || lostParent ? under(entry, parents.get(node)) : entry;
    });
  for (const childId of moved) {
    const node = nodes.get(childId);
    if (node?.book !== undefined && node.fileIds.length === 0) {
      ingredients.push(under(node.book, parents.get(childId)));
    }
  }
  const used = new Set([...[...moved].map((id) => parents.get(id)), ...merges.values()]);
  for (const { id, name, amount, labels } of created.values()) {
    // Left out when every one of its children turned out to make a loop
    if (!used.has(id)) continue;
    const parent = parents.get(id);
    ingredients.push(
      under(
        {
          kind: "ingredient",
          id: IngredientId.type.assert(id),
          name,
          default_measurement_value: amount,
          labels,
        },
        parent,
      ),
    );
  }

  const createdWith = (id: string) => [...created.values()].find((c) => c.id === id);
  const nameOf = (id: string) => nodes.get(id)?.name ?? createdWith(id)?.name;

  const references = new Map<string, MergedReference>();
  for (const sourceId of merges.keys()) {
    const node = nodes.get(sourceId);
    const target = into(sourceId);
    const targetName = nameOf(target);
    if (node === undefined || targetName === undefined) continue;
    const targetNode = nodes.get(target);
    // A new ingredient took its default from one of those merged into it, which others may not share
    const targetAmount =
      targetNode === undefined ? createdWith(target)?.amount : amountOf(targetNode);
    const amount = amountOf(node);
    const note = mergeNote(node.name, targetName);
    const reference: MergedReference = {
      target: IngredientId.type.assert(target),
      ...(note !== undefined && { note }),
      // Only worth writing on a row when the two defaults differ
      ...(amount !== undefined &&
        targetAmount !== undefined &&
        JSON.stringify(amount) !== JSON.stringify(targetAmount) && { amount }),
    };
    for (const id of node.fileIds) references.set(id, reference);
  }
  const recipes =
    references.size === 0
      ? bundle.recipes
      : bundle.recipes.map((recipe) => ({
          ...recipe,
          versions: recipe.versions.map((v) => mergeVersionReferences(v, references)),
        }));

  const rows = proposals.map((proposal): OrganizeRow => {
    const { child, action, target, edited } = proposal;
    // A target that is itself merged away is shown as what it becomes
    const id = idOf(target);
    const targetName =
      nameOf(into(id) === child.id ? id : into(id)) ?? (target.kind === "new" ? target.name : "");
    const reason = blockedBy(proposal) ?? refused.get(child.id);
    const note = action === "merge" ? mergeNote(child.name, targetName) : undefined;
    return {
      suggestion_id: child.id,
      child_name: child.name,
      action,
      target_name: targetName,
      new_target: target.kind === "new",
      ...(note !== undefined && { note }),
      edited,
      shared_with:
        target.kind === "new"
          ? proposals
              .filter(
                (p) => p !== proposal && p.target.kind === "new" && p.target.key === target.key,
              )
              .map((p) => p.child.id)
          : [],
      ...(child.book !== undefined && { merge_blocked: IN_THE_BOOK }),
      applies: reason === undefined,
      ...(reason !== undefined && { reason }),
    };
  });
  rows.sort((a, b) => a.child_name.localeCompare(b.child_name));

  return { bundle: { ...bundle, ingredients, recipes }, rows };
}
