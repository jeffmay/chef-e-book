import { type } from "arktype";
import Papa from "papaparse";
import {
  createIngestPipelineFrom,
  type IngestPipelineConfig,
  type Reader,
} from "../pipeline/createIngestPipeline.ts";
import { stage } from "../pipeline/stage.ts";
import type { AssembleOptions, AssembleResult } from "../pipeline/types.ts";
import type { RecipeCandidate } from "../recipeCandidate.ts";
import { datasetRowToCandidate } from "./datasetRowToCandidate.ts";
import { RecipeDatasetRow, withoutMissingCells } from "./recipeDatasetRow.ts";

/**
 * The reader stage for a `recipes_*.csv` dataset: CSV text in, one `RecipeCandidate` per row out.
 *
 * The CSV is read with quoting and multi-line cells; each row is validated (`\N` and blank cells
 * count as missing, the JSON columns are decoded) and mapped by `datasetRowToCandidate`. A row that
 * fails (not JSON where JSON is expected, no name) is skipped with a warning naming its line, and
 * the rest still go through. Replace it to read another file layout; everything after it only knows
 * `RecipeCandidate`.
 */
export const datasetCsvReader: Reader<string> = stage(
  {
    id: "read_dataset_csv",
    summary:
      "Reads a scraped recipe dataset CSV (papaparse, then arktype per row) into recipe candidates.",
    input: "CSV text",
    output: "RecipeCandidate[]",
    cost: "cheap",
    deterministic: true,
  },
  (csvText, context) => {
    const parsed = Papa.parse<Record<string, string>>(csvText, {
      header: true,
      skipEmptyLines: "greedy",
    });
    for (const error of parsed.errors) {
      context.warn(`CSV row ${error.row === undefined ? "?" : error.row + 2}: ${error.message}`);
    }
    const candidates: RecipeCandidate[] = [];
    parsed.data.forEach((raw, index) => {
      const row = RecipeDatasetRow.type(withoutMissingCells(raw));
      if (row instanceof type.errors) {
        context.warn(`CSV row ${index + 2}: skipped (${row.summary})`);
        return;
      }
      candidates.push(datasetRowToCandidate(row));
    });
    return candidates;
  },
);

/**
 * Reads a `recipes_*.csv` dataset into a `RecipeBookExport` (and a report of what was done): the
 * default pipeline behind `datasetCsvReader`. Pass `config` to swap stages or steps. Never throws.
 */
export function parseRecipeDataset(
  csvText: string,
  options: AssembleOptions,
  config?: IngestPipelineConfig,
): AssembleResult {
  return createIngestPipelineFrom(datasetCsvReader, config).run(csvText, options);
}
