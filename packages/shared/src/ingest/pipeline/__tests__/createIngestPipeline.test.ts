import { describe, expect, it } from "vitest";
import { fixedId } from "../../../types/ids.ts";
import { SectionItemId } from "../../../types/recipe.ts";
import type { RecipeCandidate } from "../../recipeCandidate.ts";
import { assembleRecipeExport } from "../../assembleRecipeExport.ts";
import {
  createIngestPipeline,
  createIngestPipelineFrom,
  type Reader,
} from "../createIngestPipeline.ts";
import {
  bundleStage,
  ingredientsStage,
  type IngestStages,
  labelsStage,
  recipeStage,
} from "../defaultStages.ts";
import { DEFAULT_INGREDIENT_STEPS, lookupStep } from "../ingredientSteps.ts";
import { type SectionStep } from "../sectionSteps.ts";
import { stage } from "../stage.ts";

const NOW = Date.UTC(2026, 10, 24);
const options = { source_label: "test", folder_name: "Tests", now: NOW } as const;

const SOUP = {
  title: "Soup",
  source_url: "https://example.com/soup",
  description: "Warm.",
  ingredient_lines: [
    { raw: "1 (14 ounce) can tomato sauce", quantity: 1, name: "14 ounce) can tomato sauce" },
    { raw: "4 eggs", quantity: 4, unit: "egg", name: "" },
  ],
  steps: ["Boil.", "Serve."],
  labels: [{ key: "Category", value: "Soup" }],
} as const satisfies RecipeCandidate;
const SALAD = {
  title: "Salad",
  ingredient_lines: [{ raw: "2 cups lettuce", quantity: 2, unit: "cup", name: "lettuce" }],
  steps: [],
  labels: [],
} as const satisfies RecipeCandidate;

describe("createIngestPipeline", () => {
  it("with no config gives the same file as assembleRecipeExport", () => {
    expect(createIngestPipeline().run([SOUP, SALAD], options)).toEqual(
      assembleRecipeExport([SOUP, SALAD], options),
    );
  });

  it("records the stages and steps a run used, in order", () => {
    const { report } = createIngestPipeline().run([SOUP], options);
    expect(report.stages.map((s) => s.id)).toEqual([
      "read_candidates",
      "validate_candidate",
      "ingredients",
      "labels",
      "sections",
      "recipe",
      "validate_recipe",
      "bundle",
    ]);
    expect(report.stages.find((s) => s.id === "ingredients")?.steps).toEqual(
      DEFAULT_INGREDIENT_STEPS.map((s) => s.info.id),
    );
    expect(report.stages.find((s) => s.id === "sections")?.steps).toEqual([
      "intro_section",
      "ingredients_section",
      "directions_section",
    ]);
  });

  describe("describe()", () => {
    const description = createIngestPipeline().describe();

    it("lists every stage with its documentation, reader first", () => {
      expect(description.stages.map((s) => s.id)).toEqual([
        "read_candidates",
        "validate_candidate",
        "ingredients",
        "labels",
        "sections",
        "recipe",
        "validate_recipe",
        "bundle",
      ]);
      for (const info of description.stages) {
        expect(info.summary.length).toBeGreaterThan(10);
        expect(info.input).not.toBe("");
        expect(info.output).not.toBe("");
        expect(["free", "cheap", "expensive"]).toContain(info.cost);
      }
    });

    it("lists the ingredient and section steps", () => {
      expect(description.ingredient_steps).toHaveLength(6);
      expect(description.section_steps).toHaveLength(3);
    });

    it("reflects what was swapped", () => {
      const custom = createIngestPipeline({
        ingredient_steps: [DEFAULT_INGREDIENT_STEPS[0]!],
      }).describe();
      expect(custom.ingredient_steps.map((s) => s.id)).toEqual(["decode_entities"]);
    });
  });

  describe("swapping a stage", () => {
    it("uses a replacement labels stage and nothing else changes", () => {
      const noLabels: IngestStages["labels"] = stage(
        { ...labelsStage.info, id: "labels_none", summary: "Puts no labels on any recipe." },
        () => [],
      );
      const { export: out, report } = createIngestPipeline({
        stages: { labels: noLabels },
      }).run([SOUP], options);
      expect(out.recipes[0]?.labels).toBeUndefined();
      expect(out.recipe_labels).toEqual([]);
      expect(report.stages.map((s) => s.id)).toContain("labels_none");
      expect(out.ingredients).toHaveLength(2);
    });

    it("uses a replacement recipe stage", () => {
      const renamed: IngestStages["recipe"] = stage(
        { ...recipeStage.info, id: "recipe_shout" },
        (input, context) => {
          const base = recipeStage.run(input, context);
          return { ...base, title: base.title.toUpperCase() };
        },
      );
      const out = createIngestPipeline({ stages: { recipe: renamed } }).run([SOUP], options).export;
      expect(out.recipes[0]?.title).toBe("SOUP");
    });

    it("uses a replacement ingredients stage that reports through the context", () => {
      const spy: IngestStages["ingredients"] = stage(
        { ...ingredientsStage.info, id: "ingredients_spy" },
        (input, context) => {
          context.warn(`saw ${input.lines.length} lines`);
          return ingredientsStage.run(input, context);
        },
      );
      const { report } = createIngestPipeline({ stages: { ingredients: spy } }).run(
        [SOUP],
        options,
      );
      expect(report.warnings).toContain("saw 2 lines");
    });
  });

  describe("swapping a step", () => {
    it("answers a line from a precomputed table through a lookup step", () => {
      const pipeline = createIngestPipeline({
        ingredient_steps: [
          ...DEFAULT_INGREDIENT_STEPS,
          lookupStep(new Map([["4 eggs", { name: "large egg" }]])),
        ],
      });
      const { export: out, report } = pipeline.run([SOUP], options);
      expect(out.ingredients.map((i) => i.name)).toContain("large egg");
      expect(report.needs_review).toEqual([]);
    });

    it("builds the version from a replacement section step", () => {
      const directions: SectionStep = {
        info: {
          id: "directions_numbered",
          summary: "Numbers the steps.",
          cost: "free",
          deterministic: true,
        },
        build: () => ({
          kind: "section",
          id: fixedId(SectionItemId, "numbered"),
          header: "Method",
          contents: [],
        }),
      };
      const out = createIngestPipeline({ section_steps: [directions] }).run([SOUP], options).export;
      expect(out.recipes[0]?.versions[0]?.sections.map((s) => s.header)).toEqual(["Method"]);
    });

    it("lets the normalizer option replace the whole chain, and says so in the report", () => {
      const { export: out, report } = createIngestPipeline().run([SOUP], {
        ...options,
        normalizer: (line) => ({ name: `x ${line.raw}` }),
      });
      expect(out.ingredients.map((i) => i.name)).toEqual([
        "x 1 (14 ounce) can tomato sauce",
        "x 4 eggs",
      ]);
      expect(report.stages.find((s) => s.id === "ingredients")?.steps).toBeUndefined();
    });
  });

  describe("a stage that fails", () => {
    const boom: IngestStages["ingredients"] = stage(
      { ...ingredientsStage.info, id: "ingredients_boom" },
      (input) => {
        if (input.recipe_title === "Salad") throw new Error("model timed out");
        return [];
      },
    );

    it("skips only that recipe, with a warning", () => {
      const { export: out, report } = createIngestPipeline({ stages: { ingredients: boom } }).run(
        [SOUP, SALAD],
        options,
      );
      expect(out.recipes.map((r) => r.title)).toEqual(["Soup"]);
      expect(report.warnings).toEqual([
        'Skipped "Salad": the "ingredients_boom" stage failed (model timed out).',
      ]);
    });

    it("falls back to the default bundle when a replacement bundle fails", () => {
      const brokenBundle: IngestStages["bundle"] = stage(
        { ...bundleStage.info, id: "bundle_broken" },
        () => {
          throw new Error("disk full");
        },
      );
      const { export: out, report } = createIngestPipeline({
        stages: { bundle: brokenBundle },
      }).run([SOUP], options);
      expect(out.recipes).toHaveLength(1);
      expect(report.warnings.some((w) => w.includes("disk full"))).toBe(true);
    });
  });

  it("skips an unusable candidate and a repeated one, and still builds the rest", () => {
    const { export: out, report } = createIngestPipeline().run(
      [SOUP, { ...SOUP, title: "Soup again" }, { ...SALAD, title: "" }, SALAD],
      options,
    );
    expect(out.recipes.map((r) => r.title)).toEqual(["Salad", "Soup"]);
    expect(report.warnings).toHaveLength(2);
  });

  it("is deterministic", () => {
    expect(createIngestPipeline().run([SOUP, SALAD], options)).toEqual(
      createIngestPipeline().run([SOUP, SALAD], options),
    );
  });
});

describe("createIngestPipelineFrom", () => {
  const titleReader: Reader<string[]> = stage(
    {
      id: "read_titles",
      summary: "Makes a bare candidate from each title.",
      input: "string[]",
      output: "RecipeCandidate[]",
      cost: "free",
      deterministic: true,
    },
    (titles) => titles.map((title) => ({ title, ingredient_lines: [], steps: [], labels: [] })),
  );

  it("reads its source with the reader it is given, then runs the same stages", () => {
    const pipeline = createIngestPipelineFrom(titleReader);
    const { export: out, report } = pipeline.run(["Toast", "Tea"], options);
    expect(out.recipes.map((r) => r.title)).toEqual(["Tea", "Toast"]);
    expect(report.stages[0]).toEqual({ id: "read_titles" });
    expect(pipeline.describe().stages[0]?.id).toBe("read_titles");
  });

  it("reports a reader that fails and still returns a file", () => {
    const broken: Reader<string[]> = stage({ ...titleReader.info, id: "read_broken" }, () => {
      throw new Error("no such file");
    });
    const { export: out, report } = createIngestPipelineFrom(broken).run([], options);
    expect(out.recipes).toEqual([]);
    expect(report.warnings).toEqual([
      'Skipped the source: the "read_broken" stage failed (no such file).',
    ]);
  });
});
