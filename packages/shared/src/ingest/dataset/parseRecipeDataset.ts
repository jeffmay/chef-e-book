import { type } from "arktype";
import Papa from "papaparse";
import {
  type AssembleOptions,
  assembleRecipeExport,
  type AssembleResult,
} from "../assembleRecipeExport.ts";
import { datasetRowToCandidate } from "./datasetRowToCandidate.ts";
import { RecipeDatasetRow, withoutMissingCells } from "./recipeDatasetRow.ts";
import type { RecipeCandidate } from "../recipeCandidate.ts";

/**
 * Reads a `recipes_*.csv` dataset into a `RecipeBookExport` (and a report of what was done).
 *
 * The CSV is read with quoting and multi-line cells; each row is validated, turned into a
 * `RecipeCandidate`, and handed to `assembleRecipeExport`. A row that fails (not JSON where JSON is
 * expected, no name) is skipped with a warning naming its line, and the rest still go through.
 * Never throws.
 */
export function parseRecipeDataset(csvText: string, options: AssembleOptions): AssembleResult {
  const parsed = Papa.parse<Record<string, string>>(csvText, {
    header: true,
    skipEmptyLines: "greedy",
  });
  const warnings: string[] = parsed.errors.map(
    (error) => `CSV row ${error.row === undefined ? "?" : error.row + 2}: ${error.message}`,
  );

  const candidates: RecipeCandidate[] = [];
  parsed.data.forEach((raw, index) => {
    const row = RecipeDatasetRow.type(withoutMissingCells(raw));
    if (row instanceof type.errors) {
      warnings.push(`CSV row ${index + 2}: skipped (${row.summary})`);
      return;
    }
    candidates.push(datasetRowToCandidate(row));
  });

  const result = assembleRecipeExport(candidates, options);
  result.report.warnings.unshift(...warnings);
  return result;
}
