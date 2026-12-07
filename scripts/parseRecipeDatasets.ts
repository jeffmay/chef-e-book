/**
 * Turns recipe dataset CSVs into files the app's Import button reads.
 *
 *   npm run parse:datasets -- datasets/recipes_sample_20261124.csv
 *
 * Each `<name>.csv` becomes `<name>_folder.json` beside it: a recipe book export holding one folder
 * (named after the file) with every recipe in it, plus the ingredients and `key:value` labels they
 * use. There is deliberately no default: name the files you mean, so a generated file can never be
 * read back in as input.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  type IngestReport,
  parseRecipeBookExport,
  parseRecipeDataset,
  serializeRecipeBookExport,
} from "@recipe-book/shared";

const USAGE = `Usage: npm run parse:datasets -- <file.csv> [more.csv ...]

Writes <file>_folder.json next to each CSV. Give the files explicitly; there is no default.`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** `datasets/recipes_sample_20261124.csv` is `{ dir: "datasets", stem: "recipes_sample_20261124" }`. */
function splitCsvPath(path: string): { dir: string; stem: string } {
  if (!path.toLowerCase().endsWith(".csv")) {
    fail(`Not a .csv file: ${path}\n\n${USAGE}`);
  }
  return { dir: dirname(path), stem: basename(path).slice(0, -".csv".length) };
}

function printReport(report: IngestReport): void {
  const keys = Object.entries(report.labels_by_key)
    .map(([key, count]) => `${key}: ${count}`)
    .join(", ");
  console.log(`  recipes:     ${report.recipes}`);
  console.log(`  ingredients: ${report.ingredients} (from ${report.ingredient_lines} lines)`);
  console.log(`  labels:      ${report.labels}${keys === "" ? "" : ` (${keys})`}`);
  console.log(`  to review:   ${report.needs_review.length} ingredient lines`);
  for (const entry of report.needs_review.slice(0, 10)) {
    console.log(`    - ${JSON.stringify(entry.raw)} (${entry.reason})`);
  }
  if (report.needs_review.length > 10)
    console.log(`    ... and ${report.needs_review.length - 10} more`);
  for (const warning of report.warnings) console.warn(`  warning: ${warning}`);
}

const paths = process.argv.slice(2);
if (paths.length === 0) fail(USAGE);

for (const path of paths) {
  const { dir, stem } = splitCsvPath(path);
  const name = stem.replaceAll("_", " ");
  const { export: bundle, report } = parseRecipeDataset(readFileSync(path, "utf8"), {
    source_label: name,
    folder_name: name,
    now: Date.now(),
  });

  // Read the file back the way the app will, so a file the app would refuse is never written.
  const text = serializeRecipeBookExport(bundle);
  const check = parseRecipeBookExport(text);
  if (!check.ok)
    fail(`${path}: the result is not a valid export (${check.error}); nothing written.`);

  const out = join(dir, `${stem}_folder.json`);
  writeFileSync(out, `${text}\n`);
  console.log(`${path} -> ${out}`);
  printReport(report);
}
