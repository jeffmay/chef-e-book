import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { fractionToDecimal, makeFraction } from "../../math/fraction.ts";
import { convertVolume, convertWeight } from "../../math/units.ts";
import { Companion } from "../../types/companion.ts";
import { VolumeUnit, WeightUnit } from "../../types/measurement.ts";
import { splitList } from "../ingestText.ts";
import { mapSourceUnit } from "../ingestUnits.ts";
import { CONTAINER_WORDS } from "../pipeline/ingredientSteps.ts";
import type {
  LabelPair,
  LineGroup,
  RawIngredientLine,
  RecipeCandidate,
} from "../recipeCandidate.ts";
import { parseRecipeUrl } from "./recipeUrl.ts";

/** A stretch of an ingredient's text: `start` up to, not including, `end`. */
const Span = type({ start: "number.integer >= 0", end: "number.integer >= 0" });
const Quantity = Span.and({ value: "number" });
const Unit = Span.and({ id: "string" });

/** One ingredient line, with where its amounts are. `name` is the whole line. */
export const JustTheRecipeIngredient = Companion(
  "JustTheRecipeIngredient",
  type({
    name: "string",
    "items?": type({ "state?": "string" }).array(),
    /** Amounts of the ingredient, in order: `3/4` and `170` in "3/4 cup (170g) butter". */
    "quantities?": Quantity.array(),
    "units?": Unit.array(),
    /** Sizes of what it is sold in: `15` in "2 15oz. cans beans". */
    "sizes?": Quantity.array(),
  }),
);
export type JustTheRecipeIngredient = typeof JustTheRecipeIngredient.type.infer;

const Step = type({ type: "'step'", text: "string" });
const StepGroup = type({ type: "'group'", "name?": "string", steps: Step.array() });

/**
 * What JustTheRecipe's `extractRecipeAtUrl` answers (the fields this app reads). Every recipe site
 * comes out in this one shape.
 */
export const JustTheRecipeResponse = Companion(
  "JustTheRecipeResponse",
  type({
    name: "string",
    "sourceUrl?": "string",
    "servings?": "number",
    /** Durations are in microseconds. */
    "cookTime?": "number",
    "prepTime?": "number",
    "totalTime?": "number",
    "categories?": "string[]",
    "cuisines?": "string[]",
    /** The page's own notes, as one text. */
    "notes?": "string",
    "ingredients?": JustTheRecipeIngredient.type.array(),
    "ingredientGroups?": type({ "name?": "string", start: "number", count: "number" }).array(),
    "instructions?": Step.or(StepGroup).array(),
  }),
);
export type JustTheRecipeResponse = typeof JustTheRecipeResponse.type.infer;

const MICROSECONDS = 1_000_000;

// ---------------------------------------------------------------------------
// Ingredient lines
// ---------------------------------------------------------------------------

/** Words that count an ingredient rather than measure it, when the ingredient follows them. */
const COUNT_WORD = new RegExp(
  `^(${CONTAINER_WORDS}|packs?|cloves?|slices?|sprigs?|stalks?|heads?|bunch(?:es)?|ears?)\\b\\.?\\s*(?:of\\s+)?`,
  "i",
);
const RANGE = /^\s*(?:-|–|—|to|or)\s*$/i;
const COMBINED = /^\s*(plus|and|minus)\s*$/i;
const BARE_PINCH = /^(?:an?\s+)?(?:(?:small|large|big|good)\s+)?(pinch|dash)\s+(?:of\s+)?(?=\S)/i;

type Units = ReadonlyDeep<NonNullable<JustTheRecipeIngredient["units"]>>;

/** The unit written straight after `position`, with nothing but spaces or a hyphen between. */
function unitAfter(text: string, units: Units, position: number) {
  return units.find(
    (unit) => unit.start >= position && /^[\s-]*$/.test(text.slice(position, unit.start)),
  );
}

/** The unit id as a word `mapSourceUnit` reads. */
const unitWord = (id: string) => id.replaceAll("_", " ").toLowerCase();

/** How many of `to` make one `from`, or `undefined` when they do not convert exactly. */
function unitsPer(from: string, to: string): number | undefined {
  const [a, b] = [mapSourceUnit(from, undefined).unit, mapSourceUnit(to, undefined).unit];
  const one = makeFraction(1, 1);
  try {
    const [va, vb] = [VolumeUnit.type(a), VolumeUnit.type(b)];
    if (!(va instanceof type.errors) && !(vb instanceof type.errors)) {
      return fractionToDecimal(convertVolume(one, va, vb));
    }
    const [wa, wb] = [WeightUnit.type(a), WeightUnit.type(b)];
    if (!(wa instanceof type.errors) && !(wb instanceof type.errors)) {
      return fractionToDecimal(convertWeight(one, wa, wb));
    }
  } catch {
    // Different systems (cups and millilitres)
  }
  return undefined;
}

const tidy = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .replace(/ ,/g, ",")
    .replace(/^[\s,.;:/–—-]+/, "")
    .trim();

/**
 * One line split into its amount, its name and the rest. The first amount counts; others for the
 * same thing (`(170g)`, `/ 750 g`), a package size and the top of a range become notes, so they do
 * not end up in the ingredient's name. Prep words ("softened") stay in the name: telling them apart
 * is the organize step's job.
 */
export function justTheRecipeLine(
  ingredient: ReadonlyDeep<JustTheRecipeIngredient>,
): RawIngredientLine {
  const text = ingredient.name;
  const raw = text.trim();
  const { quantities = [], units = [], sizes = [] } = ingredient;
  const [first, second] = quantities;

  if (first === undefined || text.slice(0, first.start).trim() !== "") {
    const pinch = BARE_PINCH.exec(raw);
    return pinch?.[1] === undefined
      ? { raw, name: tidy(raw) }
      : { raw, quantity: 1, unit: pinch[1].toLowerCase(), name: tidy(raw.slice(pinch[0].length)) };
  }

  const notes: string[] = [];
  let quantity = first.value;
  let position = first.end;
  if (second !== undefined && RANGE.test(text.slice(first.end, second.start))) {
    position = second.end;
    const unit = unitAfter(text, units, position);
    notes.push(tidy(text.slice(first.start, unit?.end ?? second.end)));
  }
  let unit = unitAfter(text, units, position);
  if (unit !== undefined) {
    position = unit.end;
    // "1 cup plus 2 tablespoons sugar" is one amount, in the smaller unit
    const next = quantities.find((q) => q.start >= position);
    const nextUnit = next === undefined ? undefined : unitAfter(text, units, next.end);
    const joined =
      next === undefined ? undefined : COMBINED.exec(text.slice(position, next.start))?.[1];
    if (next !== undefined && nextUnit !== undefined && joined !== undefined) {
      const ratio = unitsPer(unitWord(unit.id), unitWord(nextUnit.id));
      if (ratio !== undefined) {
        const sign = joined.toLowerCase() === "minus" ? -1 : 1;
        notes.push(tidy(text.slice(first.start, nextUnit.end)));
        quantity = quantity * ratio + sign * next.value;
        unit = nextUnit;
        position = nextUnit.end;
      }
    }
  }

  /** Moves past other amounts and sizes from `from`, returning where they end and what they said. */
  function skipAmounts(from: number): { position: number; notes: string[] } {
    const found: string[] = [];
    let at = from;
    for (;;) {
      at += /^[\s.]*/.exec(text.slice(at))?.[0].length ?? 0;
      const rest = text.slice(at);
      const aside = /^\(([^()]*)\)/.exec(rest);
      if (aside?.[1] !== undefined) {
        found.push(tidy(aside[1]));
        at += aside[0].length;
        continue;
      }
      const slash = /^\/\s*/.exec(rest)?.[0].length ?? 0;
      const other = [...quantities, ...sizes].find((q) => q.start === at + slash);
      const otherUnit = other === undefined ? undefined : unitAfter(text, units, other.end);
      if (other === undefined || otherUnit === undefined) return { position: at, notes: found };
      found.push(tidy(text.slice(other.start, otherUnit.end)));
      at = otherUnit.end;
    }
  }

  const after = skipAmounts(position);
  let name = text.slice(after.position).replace(/^of\s+/i, "");
  let kept = after.notes;
  let word = unit === undefined ? undefined : unitWord(unit.id);
  const counted = COUNT_WORD.exec(name);
  if (counted?.[1] !== undefined) {
    const behind = skipAmounts(text.length - name.length + counted[0].length);
    const rest = text.slice(behind.position);
    // "2 cloves, crushed" is about cloves; "2 cloves garlic" is about garlic
    if (/^\p{L}/u.test(rest)) {
      name = rest;
      kept = [...kept, ...behind.notes];
      if (word === undefined) word = counted[1].toLowerCase();
      else kept.push(counted[1].toLowerCase());
    }
  }
  notes.push(...kept.filter((note) => note !== ""));
  name = tidy(name);
  if (name === "") return { raw, name: tidy(raw) };

  const liquid = ingredient.items?.some((item) => item.state === "liquid") === true;
  return {
    raw,
    quantity,
    ...(word !== undefined && { unit: word }),
    // An ounce of a liquid is a fluid ounce
    ...(liquid && { metric_unit: "ml" }),
    name,
    ...(notes.length > 0 && { notes }),
  };
}

// ---------------------------------------------------------------------------
// The whole recipe
// ---------------------------------------------------------------------------

/** A heading without the colon pages put after it. */
const heading = (name: string | undefined) => (name ?? "").replace(/[\s:]+$/, "").trim();

function group(name: string | undefined, start: number, count: number): LineGroup[] {
  const title = heading(name);
  return title === "" ||
    !Number.isInteger(start) ||
    start < 0 ||
    !Number.isInteger(count) ||
    count < 1
    ? []
    : [{ name: title, start, count }];
}

function labels(answer: ReadonlyDeep<JustTheRecipeResponse>): LabelPair[] {
  const values = (key: string, texts: readonly string[] | undefined) =>
    (texts ?? []).flatMap((text) => splitList(text).map((value) => ({ key, value })));
  return [...values("category", answer.categories), ...values("cuisine", answer.cuisines)];
}

function totalSeconds(answer: ReadonlyDeep<JustTheRecipeResponse>): number | undefined {
  const micros = answer.totalTime ?? (answer.prepTime ?? 0) + (answer.cookTime ?? 0);
  return micros > 0 ? Math.round(micros / MICROSECONDS) : undefined;
}

/**
 * JustTheRecipe's answer for the page at `url` as a `RecipeCandidate`, or `undefined` when it found
 * neither ingredients nor steps there. The page's notes become the description, which an import
 * keeps as the recipe's introduction; a page without any is introduced by its servings and site, so
 * the introduction is never an empty text with only notes.
 */
export function justTheRecipeToCandidate(
  answer: ReadonlyDeep<JustTheRecipeResponse>,
  url: string,
): RecipeCandidate | undefined {
  const lines = answer.ingredients ?? [];
  const steps: string[] = [];
  const stepGroups: LineGroup[] = [];
  for (const entry of answer.instructions ?? []) {
    if (entry.type === "step") {
      steps.push(entry.text);
      continue;
    }
    stepGroups.push(...group(entry.name, steps.length, entry.steps.length));
    steps.push(...entry.steps.map((step) => step.text));
  }
  if (lines.length === 0 && steps.every((step) => step.trim() === "")) return undefined;

  const source = parseRecipeUrl(answer.sourceUrl ?? "") ?? url;
  const { hostname } = new URL(source);
  const title = answer.name.trim();
  const description = (answer.notes ?? "").trim();
  const facts = [
    ...(answer.servings !== undefined ? [`Yield: ${answer.servings} servings`] : []),
    `Source: ${hostname}`,
  ];
  const total = totalSeconds(answer);
  const ingredientGroups = (answer.ingredientGroups ?? []).flatMap((g) =>
    group(g.name, g.start, g.count),
  );
  return {
    title: title === "" ? `Recipe from ${hostname}` : title,
    source_url: source,
    description: description === "" ? facts.join(" · ") : description,
    ingredient_lines: lines.map(justTheRecipeLine),
    ...(ingredientGroups.length > 0 && { ingredient_groups: ingredientGroups }),
    steps,
    ...(stepGroups.length > 0 && { step_groups: stepGroups }),
    labels: labels(answer),
    ...(total !== undefined && { total_seconds: total }),
    ...(description !== "" && { notes: facts }),
  };
}
