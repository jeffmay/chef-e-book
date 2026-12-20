# Recipe ingest pipeline

How recipes from any source (a scraped CSV, a web page) become the `RecipeBookExport`
the Import button reads. The code is in `packages/shared/src/ingest/`; this page says what each
stage and step does, what it costs, and how to swap one for something better or cheaper.

Run `npm run parse:datasets -- --list-stages` to print the live list with each piece's cost.

## Shape

```
source ──read──▶ RecipeCandidate[] ──┬─ per recipe ───────────────────────────────┐
                                     │ validate_candidate                          │
                                     │ ingredients  (a chain of steps)             │
                                     │ labels                                      │
                                     │ sections     (a list of section steps)      │
                                     │ recipe                                      │
                                     │ validate_recipe                             │
                                     └─────────────────────────────────────────────┘
                                     └─ once ─▶ bundle ──▶ RecipeBookExport + IngestReport
```

A **stage** is `{ info, run(input, context) }`: a plain **synchronous** function plus a record that
documents it (`id`, `summary`, `input`, `output`, `cost`, `deterministic`). A few stages are made of
**steps** (`{ info, apply | build }`), so one job can be replaced without rewriting its neighbours.

Synchronous is deliberate. An expensive approach (a classifier, a language model, a web fetch) runs
**ahead of time**, saves its answers in a lookup, and is wrapped as a stage or step that reads the
lookup. A run then stays fast, repeatable and testable, and a failed call never leaves half a run.

What a run keeps for itself, because it is not worth swapping: the per-run catalogs (ingredients and
recipe labels, so ids and ingredient defaults are shared across the run and nothing leaks into the
next), the destination folder, stable recipe ids (`stableId`), skipping a recipe that repeats an
earlier one, and the report. It **never throws**: a stage that does (a model call timing out) has its
recipe skipped with a warning, and a failing reader or bundle is reported and the run still ends with
a file.

## Stages

| Stage (`id`)         | In → out                                   | Default                                                                          | Cost         |
| -------------------- | ------------------------------------------ | -------------------------------------------------------------------------------- | ------------ |
| `read_*` (reader)    | source → `RecipeCandidate[]`               | `candidateReader` (already candidates), `datasetCsvReader` (papaparse + arktype) | free / cheap |
| `validate_candidate` | candidate → candidate or skip              | arktype `RecipeCandidate`                                                        | free         |
| `ingredients`        | `RawIngredientLine[]` → `IngredientItem[]` | runs the ingredient step chain, dedupes into the run's `KitchenwareCatalog`      | free         |
| `labels`             | `{key,value}[]` → `RecipeLabelId[]`        | `RecipeLabelCatalog` (deduped by name key, stable ids)                           | free         |
| `sections`           | candidate + rows → `Section[]`             | runs the section steps                                                           | free         |
| `recipe`             | pieces → one `Recipe`, one version         | stable ids, the version's ingredient list, time estimate, folder                 | free         |
| `validate_recipe`    | `Recipe` → `Recipe` or skip                | arktype `Recipe`; a bad `source_url` is dropped with a warning                   | free         |
| `bundle`             | `Recipe[]` → `RecipeBookExport`            | ingredients and labels the run used, folder, sorted by name then id              | free         |

The reader is the only stage that knows where recipes came from. Everything after it sees only
`RecipeCandidate` (`recipeCandidate.ts`), so a new source is one new reader, not a new pipeline.

A web page is read ahead of the run, because reading it takes a network call:
`createJustTheRecipeExtractor` (`ingest/web/justTheRecipeExtractor.ts`), which the web app and the
sync server share, asks JustTheRecipe for the page and turns its JSON into a `RecipeCandidate`
(`ingest/web/justTheRecipe.ts`), and `buildWebRecipeExport` runs the pipeline on it without
`split_package_size` and `close_parentheses`, which repair a dataset's parser: the version says what
the page says.

A candidate can name runs of its lines and steps (`ingredient_groups`, `step_groups`: "For the
frosting"), and a line can carry `notes` the source already separated from its name.

## Ingredient steps

`ingredients` runs a chain over an `IngredientDraft`; each step returns a new draft. The chain's last
draft becomes the `NormalizedIngredient` (`createIngredientNormalizer`), and a chain that leaves the
name empty falls back to the raw line, so a row never has no name. Order matters where one step reads
what an earlier one set.

| #   | Step (`id`)          | Does                                                                                                                                                                                                   |
| --- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `decode_entities`    | Decodes HTML entities in the line and name; trims both.                                                                                                                                                |
| 2   | `map_unit`           | Maps the source's unit word to an app unit (`ounce` is settled by `metric_unit`). A word that is not a unit (`egg`, `clove`) becomes the name when there is none, else a note, and the row is flagged. |
| 3   | `recover_name`       | Names a still-nameless row from the raw line (amount and unit stripped), else the whole line; flagged.                                                                                                 |
| 4   | `split_package_size` | `8 ounce) package cream cheese` → name `cream cheese`, note `8 ounce package`.                                                                                                                         |
| 5   | `close_parentheses`  | Closes a parenthesis the source's parser cut off.                                                                                                                                                      |
| 6   | `convert_quantity`   | Float → exact fraction (`0.33333334326744` → 1/3) paired with the mapped unit.                                                                                                                         |

The baseline trusts the source's parsed name. It does not split prep notes (`, chopped`), merge
synonyms or fix spelling; those are what better steps are for.

## Section steps

`sections` runs a list of builders; each returns a `Section` or `undefined`. Defaults, in section
order: `intro_section` (description, with author, yield and source as notes), `ingredients_section`,
`directions_section` (one plain `TextBlock` per step: an `Instruction` is a short verb, and turning a
sentence into one needs a sentence parser). Each named group becomes a sub-section, after the rows in
no group. Ingredient groups are used only while there is one row per line, since they count lines.

## Swapping things

```ts
import {
  createIngestPipelineFrom,
  datasetCsvReader,
  DEFAULT_INGREDIENT_STEPS,
  lookupStep,
} from "@recipe-book/shared";

const pipeline = createIngestPipelineFrom(datasetCsvReader, {
  // 1. Answer lines a classifier or model already did, then let the default steps handle the rest.
  ingredient_steps: [...DEFAULT_INGREDIENT_STEPS, lookupStep(answersByRawLine)],
});
const { export: file, report } = pipeline.run(csvText, { source_label: "x", now: Date.now() });
```

- **Replace one ingredient step**: map over `DEFAULT_INGREDIENT_STEPS`, swapping the step with that
  `info.id`. Keep the id if it does the same job, so reports stay comparable.
- **Add a precomputed answer source**: `lookupStep(table, { id, cost })` after the defaults. Run the
  expensive thing once over the raw lines, save `{ raw: { name?, amount?, note? } }`, and load it.
  A hit overrides the row and clears its review flag.
- **Replace a section step**: `section_steps: [intro, ingredients, mySentenceParserDirections]`.
- **Replace a whole stage**: `stages: { labels: myLabelCleaner }`. Annotate it as
  `IngestStages["labels"]` and build it with `stage(info, run)`; use `context.warn(...)` to report
  and return `undefined` where the type allows it to skip a recipe.
- **Replace the whole ingredient chain with one function**: the run options' `normalizer`
  (`IngredientNormalizer`). Prefer steps.
- **Read another source**: write a `Reader<Source>` (`stage({ id: "read_url", ... }, run)`) and
  build with `createIngestPipelineFrom(reader)`.

Every pipeline answers `describe()`: the reader, stages and steps with their `info`. A run's
`report.stages` lists the ids it actually used, so a result says how it was made.

## Costs and determinism

`free` is pure code, `cheap` is a lookup, a local model or a file read, `expensive` is a network call
or a language model. `deterministic: false` marks a step whose answer can change between runs; a
pipeline with one gives up "the same input gives the same file", so keep such work in a precompute
pass and put only the saved answers in the run.

## Ids and re-importing

Ids are `stableId(companion, seed)`: an ingredient's from its name key, a recipe label's from its
name, a recipe's from its `source_url` (else its title). The same input gives the same file apart
from `exported_at`, and importing it twice writes nothing the second time. A replacement stage that
makes ids must derive them the same way or lose that.

## Tests

Each default stage and step has a test that feeds it a hand-written input (no CSV), and the pipeline
tests swap a stage, a step and a reader and check the output changed and `describe()` and
`report.stages` followed. Copy that pattern for a replacement.
