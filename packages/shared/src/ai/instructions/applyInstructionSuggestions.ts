import type { ReadonlyDeep } from "type-fest";
import type { RecipeBookExport } from "../../export/recipeBookExport.ts";
import { COMMON_EQUIPMENT } from "../../kitchenware/commonEquipment.ts";
import { stableId } from "../../types/ids.ts";
import type { IngredientId } from "../../types/kitchenware.ts";
import {
  type Instruction,
  type Section,
  type SectionItem,
  SectionItemId,
  type TextBlock,
} from "../../types/recipe.ts";
import { type InterpretJob, interpretableBlocks } from "./collectInterpretableBlocks.ts";
import type { InferredContainer, InterpretedBlock, InterpretedStep } from "./interpretWire.ts";

/** What a model made of one recipe's text. */
export type InterpretedRecipe = {
  recipe_id: string;
  blocks: InterpretedBlock[];
  /** What its ingredients are combined in, when that was asked. */
  containers?: InferredContainer[];
};

/** One block of text becoming steps, for a person to accept or reject. */
export type InstructionChangeRow = {
  suggestion_id: string;
  recipe_title: string;
  text: string;
  steps: {
    instruction: string;
    ingredient_names: string[];
    equipment_name?: string;
    duration_seconds?: number;
  }[];
};

export type AppliedInstructions = {
  bundle: ReadonlyDeep<RecipeBookExport>;
  rows: InstructionChangeRow[];
};

const collapse = (text: string) => text.trim().replace(/\s+/g, " ");

/**
 * Each step's share of the block's text. A model only has to show where each step starts: the text
 * is then cut there, so nothing is lost or reworded. When its pieces cannot be found in order, the
 * whole text goes to the first step and the others are dropped.
 */
function shareText(
  text: string,
  steps: ReadonlyDeep<InterpretedStep[]>,
): { step: ReadonlyDeep<InterpretedStep>; description: string }[] {
  const whole = collapse(text);
  const lower = whole.toLowerCase();
  const starts: number[] = [];
  let after = 0;
  for (const step of steps) {
    const piece = collapse(step.description).toLowerCase();
    const at = piece === "" ? -1 : lower.indexOf(piece, after);
    if (at === -1) {
      const first = steps[0];
      return first === undefined ? [] : [{ step: first, description: whole }];
    }
    starts.push(at);
    after = at + piece.length;
  }
  return steps.map((step, i) => ({
    step,
    description: whole.slice(i === 0 ? 0 : starts[i], starts[i + 1]).trim(),
  }));
}

function toInstructions(
  block: ReadonlyDeep<TextBlock>,
  steps: ReadonlyDeep<InterpretedStep[]>,
  ingredients: ReadonlyMap<string, IngredientId>,
): Instruction[] {
  return shareText(block.text, steps).map(({ step, description }, index) => {
    const ingredientIds = [...new Set(step.ingredient_ids)].flatMap(
      (id) => ingredients.get(id) ?? [],
    );
    const equipment = COMMON_EQUIPMENT.find((e) => e.id === step.equipment_id);
    return {
      kind: "instruction",
      id: index === 0 ? block.id : stableId(SectionItemId, `${block.id}|ai|${index}`),
      instruction: step.instruction,
      description,
      ...(ingredientIds.length > 0 && { ingredient_ids: ingredientIds }),
      ...(equipment !== undefined && { equipment_id: equipment.id }),
      ...(step.duration_seconds !== undefined && { duration_seconds: step.duration_seconds }),
      // The block's notes stay with the step that keeps its id
      ...(index === 0 && block.notes !== undefined && { notes: [...block.notes] }),
    };
  });
}

function row(
  suggestionId: string,
  title: string,
  block: ReadonlyDeep<TextBlock>,
  instructions: readonly Instruction[],
  names: ReadonlyMap<string, string>,
): InstructionChangeRow {
  return {
    suggestion_id: suggestionId,
    recipe_title: title,
    text: block.text,
    steps: instructions.map((i) => {
      const equipment = COMMON_EQUIPMENT.find((e) => e.id === i.equipment_id);
      return {
        instruction: i.instruction,
        ingredient_names: (i.ingredient_ids ?? []).flatMap((id) => names.get(id) ?? []),
        ...(equipment !== undefined && { equipment_name: equipment.name }),
        ...(i.duration_seconds !== undefined && { duration_seconds: i.duration_seconds }),
      };
    }),
  };
}

/**
 * Replaces, in a copy of the file's recipes, each accepted block of text with the instructions a
 * model read in it. Only the latest version of each recipe is touched, and only what `jobs` asked
 * about. Nothing is written here.
 */
export function applyInstructionSuggestions(
  bundle: ReadonlyDeep<RecipeBookExport>,
  jobs: ReadonlyDeep<InterpretJob[]>,
  interpreted: ReadonlyDeep<InterpretedRecipe[]>,
  options: ReadonlyDeep<{ rejected?: ReadonlySet<string> }> = {},
): AppliedInstructions {
  const rows: InstructionChangeRow[] = [];

  const recipes = bundle.recipes.map((recipe) => {
    const answer = interpreted.find((r) => r.recipe_id === recipe.id);
    const job = jobs.find((j) => j.recipe_id === recipe.id);
    const version = recipe.versions.at(-1);
    if (answer === undefined || job === undefined || version === undefined) return recipe;

    // The recipe's own ids, by their plain-string form on the wire
    const ids = new Map<string, IngredientId>();
    for (const { id } of bundle.ingredients) ids.set(id, id);
    for (const { ingredient_id } of version.ingredients) ids.set(ingredient_id, ingredient_id);
    const offered = new Set(job.ingredients.map((i) => i.id));
    const ingredients = new Map([...ids].filter(([id]) => offered.has(id)));
    const names = new Map(job.ingredients.map((i) => [i.id, i.name]));

    const replacements = new Map<string, Instruction[]>();
    for (const block of interpretableBlocks(version)) {
      const found = answer.blocks.find((b) => b.id === block.id);
      if (found === undefined) continue;
      const instructions = toInstructions(block, found.steps, ingredients);
      if (instructions.length === 0) continue;
      const suggestionId = `${recipe.id}/${block.id}`;
      rows.push(row(suggestionId, recipe.title, block, instructions, names));
      if (!options.rejected?.has(suggestionId)) replacements.set(block.id, instructions);
    }
    if (replacements.size === 0) return recipe;

    const replace = (contents: ReadonlyDeep<SectionItem[]>): ReadonlyDeep<SectionItem>[] =>
      contents.flatMap((item): ReadonlyDeep<SectionItem>[] => {
        if (item.kind === "section") return [{ ...item, contents: replace(item.contents) }];
        return replacements.get(item.id) ?? [item];
      });
    const sections: ReadonlyDeep<Section>[] = version.sections.map((section) => ({
      ...section,
      contents: replace(section.contents),
    }));
    return { ...recipe, versions: [...recipe.versions.slice(0, -1), { ...version, sections }] };
  });

  return { bundle: { ...bundle, recipes }, rows };
}
