import type { Ingredient, IngredientId } from "@recipe-book/shared";
import { useId } from "react";
import type { ReadonlyDeep } from "type-fest";
import { MultiSelectFilter } from "../ingredients_table/MultiSelectFilter.tsx";
import {
  isRecipeFilterActive,
  NO_RECIPE_FILTER,
  type BulkRecipeFilter,
  type IngredientMatchMode,
} from "./bulkRecipeFilter.ts";
import "./BulkRecipeFilterBar.css";

export type BulkRecipeFilterBarProps = ReadonlyDeep<{
  filter: BulkRecipeFilter;
  /** Every ingredient in the book; the dropdown lists them by name. */
  ingredients: Pick<Ingredient, "id" | "name">[];
  /** How many recipes the filter lets through, and how many the book has. */
  shownRecipeCount: number;
  totalRecipeCount: number;
  onChange: (filter: BulkRecipeFilter) => void;
}>;

function mutable(filter: ReadonlyDeep<BulkRecipeFilter>): BulkRecipeFilter {
  return { ...filter, ingredient_ids: [...filter.ingredient_ids] };
}

const MODES = [
  { mode: "any", text: "Any" },
  { mode: "all", text: "All" },
] as const satisfies readonly { mode: IngredientMatchMode; text: string }[];

/**
 * The filter above the recipe table: words to find in a recipe's name or a version's comment, and
 * ingredients to find in a version, matched by "any" or "all" of them.
 *
 * It holds no state of its own: the page owns the `filter` and works out what it shows.
 */
export function BulkRecipeFilterBar({
  filter,
  ingredients,
  shownRecipeCount,
  totalRecipeCount,
  onChange,
}: BulkRecipeFilterBarProps) {
  const uid = useId();
  const active = isRecipeFilterActive(filter);

  // The dropdown works in names; ingredients that share a name are picked together.
  const names = [...new Set(ingredients.map((i) => i.name))].sort((a, b) => a.localeCompare(b));
  const selectedIds = new Set<IngredientId>(filter.ingredient_ids);
  const selectedNames = names.filter((name) =>
    ingredients.some((i) => i.name === name && selectedIds.has(i.id)),
  );

  function changeIngredients(chosen: readonly string[]): void {
    onChange({
      ...mutable(filter),
      ingredient_ids: ingredients.filter((i) => chosen.includes(i.name)).map((i) => i.id),
    });
  }

  return (
    <div className="bulk-recipe-filter-bar" role="search" aria-label="Filter recipes">
      <div className="bulk-recipe-filter-bar__field bulk-recipe-filter-bar__field--text">
        <label className="bulk-recipe-filter-bar__caption" htmlFor={`${uid}-text`}>
          Name or comment
        </label>
        <input
          type="text"
          id={`${uid}-text`}
          className="bulk-recipe-filter-bar__text"
          value={filter.text}
          onChange={(e) => onChange({ ...mutable(filter), text: e.target.value })}
          aria-label="Filter by recipe name or version comment"
        />
      </div>

      <div className="bulk-recipe-filter-bar__field bulk-recipe-filter-bar__field--ingredients">
        <span className="bulk-recipe-filter-bar__caption">Ingredients</span>
        <MultiSelectFilter
          value={selectedNames}
          onChange={changeIngredients}
          allOptions={names}
          ariaLabel="Filter by ingredients"
        />
      </div>

      <div className="bulk-recipe-filter-bar__field">
        <span className="bulk-recipe-filter-bar__caption">Match</span>
        <div
          className="bulk-recipe-filter-bar__modes"
          role="group"
          aria-label="Match any or all of the selected ingredients"
        >
          {MODES.map(({ mode, text }) => (
            <button
              key={mode}
              type="button"
              className={`bulk-recipe-filter-bar__mode${filter.ingredient_mode === mode ? " bulk-recipe-filter-bar__mode--on" : ""}`}
              aria-pressed={filter.ingredient_mode === mode}
              disabled={filter.ingredient_ids.length === 0}
              onClick={() => onChange({ ...mutable(filter), ingredient_mode: mode })}
              aria-label={`Recipes with ${mode} of the selected ingredients`}
            >
              {text}
            </button>
          ))}
        </div>
      </div>

      {active && (
        <div className="bulk-recipe-filter-bar__result">
          <span role="status" className="bulk-recipe-filter-bar__count">
            {shownRecipeCount} of {totalRecipeCount} recipe{totalRecipeCount !== 1 ? "s" : ""} shown
          </span>
          <button
            type="button"
            className="bulk-recipe-filter-bar__clear"
            onClick={() => onChange({ ...NO_RECIPE_FILTER, ingredient_ids: [] })}
          >
            Clear filter
          </button>
        </div>
      )}
    </div>
  );
}
