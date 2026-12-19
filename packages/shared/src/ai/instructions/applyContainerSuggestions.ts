import type { ReadonlyDeep } from "type-fest";
import type { RecipeBookExport } from "../../export/recipeBookExport.ts";
import { COMMON_CONTAINERS } from "../../kitchenware/commonContainers.ts";
import { stableId } from "../../types/ids.ts";
import {
  type ContainerItem,
  type IngredientItem,
  type Section,
  type SectionItem,
  SectionItemId,
} from "../../types/recipe.ts";
import type { InterpretedRecipe } from "./applyInstructionSuggestions.ts";
import type { InterpretJob } from "./collectInterpretableBlocks.ts";
import type { InferredContainer } from "./interpretWire.ts";

/** Ingredients of one recipe being grouped into a container, for a person to accept or reject. */
export type ContainerChangeRow = {
  suggestion_id: string;
  recipe_title: string;
  container_name: string;
  /** What the container holds ("dry ingredients"); may be empty. */
  descriptor: string;
  ingredient_names: string[];
};

export type AppliedContainers = {
  bundle: ReadonlyDeep<RecipeBookExport>;
  rows: ContainerChangeRow[];
};

/** Fewer ingredients than this are not a group. */
const MIN_CONTENTS = 2;

type Group = { container: ReadonlyDeep<ContainerItem>; rowIds: ReadonlySet<SectionItemId> };

/** The ingredient rows lying loose in each section and sub-section, in document order. */
function looseRows(sections: ReadonlyDeep<Section[]>): ReadonlyDeep<IngredientItem>[][] {
  return sections.flatMap((section) => [
    section.contents.filter((item) => item.kind === "ingredient"),
    ...looseRows(section.contents.filter((item) => item.kind === "section")),
  ]);
}

/**
 * The rows `inferred` takes: those of the one section that has the most of its ingredients, since a
 * container lives in one section. An ingredient listed in several rows ("butter", twice) gives its
 * rows out in order, one to each container that uses it. `taken` gains the rows given out.
 */
function rowsFor(
  inferred: ReadonlyDeep<InferredContainer>,
  lists: readonly ReadonlyDeep<IngredientItem>[][],
  taken: Set<SectionItemId>,
): ReadonlyDeep<IngredientItem>[] {
  let best: ReadonlyDeep<IngredientItem>[] = [];
  for (const list of lists) {
    const wanted = new Set(inferred.ingredient_ids);
    const found = list.filter((row) => !taken.has(row.id) && wanted.delete(row.ingredient_id));
    if (found.length > best.length) best = found;
  }
  if (best.length < MIN_CONTENTS) return [];
  for (const row of best) taken.add(row.id);
  return best;
}

/** Puts each group's container where the first of its rows was, and takes the rows out. */
function groupRows<S extends ReadonlyDeep<Section>>(section: S, groups: readonly Group[]) {
  const contents = section.contents.flatMap((item): ReadonlyDeep<SectionItem>[] => {
    if (item.kind === "section") return [groupRows(item, groups)];
    const group = groups.find((g) => g.rowIds.has(item.id));
    if (group === undefined) return [item];
    return group.container.contents[0]?.id === item.id ? [group.container] : [];
  });
  return { ...section, contents };
}

/**
 * Groups, in a copy of the file's recipes, the ingredient rows a model found are combined in the same
 * container. Only the latest version of each recipe is touched, and only rows not in a container
 * already. The rows themselves (ids, amounts, notes) are kept as they are. Nothing is written here.
 */
export function applyContainerSuggestions(
  bundle: ReadonlyDeep<RecipeBookExport>,
  jobs: ReadonlyDeep<InterpretJob[]>,
  interpreted: ReadonlyDeep<InterpretedRecipe[]>,
  options: ReadonlyDeep<{ rejected?: ReadonlySet<string> }> = {},
): AppliedContainers {
  const rows: ContainerChangeRow[] = [];

  const recipes = bundle.recipes.map((recipe) => {
    const answer = interpreted.find((r) => r.recipe_id === recipe.id);
    const job = jobs.find((j) => j.recipe_id === recipe.id);
    const version = recipe.versions.at(-1);
    if (answer?.containers === undefined || job === undefined || version === undefined) {
      return recipe;
    }

    const names = new Map(job.ingredients.map((i) => [i.id, i.name]));
    const lists = looseRows(version.sections);
    const taken = new Set<SectionItemId>();
    const groups: Group[] = [];
    answer.containers.forEach((inferred, index) => {
      const common = COMMON_CONTAINERS.find((c) => c.id === inferred.container_id);
      if (common === undefined) return;
      // Rows are given out before looking at what was rejected, so that rejecting one container
      // never changes another
      const contents = rowsFor(inferred, lists, taken);
      const first = contents[0];
      if (first === undefined) return;
      const suggestionId = `${recipe.id}/container/${index}`;
      rows.push({
        suggestion_id: suggestionId,
        recipe_title: recipe.title,
        container_name: common.name,
        descriptor: inferred.descriptor,
        ingredient_names: contents.flatMap((row) => names.get(row.ingredient_id) ?? []),
      });
      if (options.rejected?.has(suggestionId)) return;
      groups.push({
        container: {
          kind: "container",
          id: stableId(SectionItemId, `${first.id}|ai|container`),
          container_id: common.id,
          descriptor: inferred.descriptor,
          contents,
        },
        rowIds: new Set(contents.map((row) => row.id)),
      });
    });
    if (groups.length === 0) return recipe;

    const sections = version.sections.map((section) => groupRows(section, groups));
    return { ...recipe, versions: [...recipe.versions.slice(0, -1), { ...version, sections }] };
  });

  return { bundle: { ...bundle, recipes }, rows };
}
