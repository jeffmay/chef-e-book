import type { ReadonlyDeep } from "type-fest";
import type { IngredientItem, Section } from "../../types/recipe.ts";
import type { RecipeCandidate } from "../recipeCandidate.ts";
import {
  buildDirectionsSection,
  buildIngredientsSection,
  buildIntroSection,
} from "../sectionBuilders.ts";
import type { StepInfo } from "./stage.ts";

/**
 * The sections stage as a list of builders, each making one section (or none) of a recipe version.
 *
 * The default list is an intro (description plus author, yield and source as notes), an
 * "Ingredients" section and a "Directions" section. Replace the one you want to do better: the
 * directions step is the place for a sentence-structure parser or a language model that turns steps
 * into `Instruction`s, and nothing else needs to know.
 */

/** What a section step gets. */
export type SectionStepInput = ReadonlyDeep<{
  candidate: RecipeCandidate;
  /** The recipe's ingredient rows, already normalized and registered in the run's catalog. */
  items: IngredientItem[];
  /** Unique to the recipe: derive every id from it so the same input gives the same ids. */
  seed: string;
}>;

/** One section builder. Return `undefined` when there is nothing to put in the section. */
export type SectionStep = {
  readonly info: StepInfo;
  readonly build: (input: SectionStepInput) => Section | undefined;
};

export const introSectionStep: SectionStep = {
  info: {
    id: "intro_section",
    summary:
      "A header-less section with the description, and author, yield and source as the block's notes.",
    cost: "free",
    deterministic: true,
  },
  build: ({ candidate, seed }) => buildIntroSection(candidate.description, candidate.notes, seed),
};

export const ingredientsSectionStep: SectionStep = {
  info: {
    id: "ingredients_section",
    summary:
      'An "Ingredients" section holding the normalized ingredient rows, with a sub-section for each ingredient group.',
    cost: "free",
    deterministic: true,
  },
  build: ({ candidate, items, seed }) => {
    if (items.length === 0) return undefined;
    // Groups count the source's lines, so they only fit rows made one for one
    const fits = items.length === candidate.ingredient_lines.length;
    return buildIngredientsSection(items, seed, fits ? candidate.ingredient_groups : undefined);
  },
};

export const directionsSectionStep: SectionStep = {
  info: {
    id: "directions_section",
    summary:
      'A "Directions" section with one plain text block per step, and a sub-section for each step group (not `Instruction`s: turning a sentence into one needs a sentence parser).',
    cost: "free",
    deterministic: true,
  },
  build: ({ candidate, seed }) =>
    candidate.steps.length > 0
      ? buildDirectionsSection(candidate.steps, seed, candidate.step_groups)
      : undefined,
};

/** The steps the sections stage runs, in the order their sections appear. */
export const DEFAULT_SECTION_STEPS: readonly SectionStep[] = [
  introSectionStep,
  ingredientsSectionStep,
  directionsSectionStep,
];
