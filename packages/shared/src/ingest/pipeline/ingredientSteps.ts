import type { ReadonlyDeep } from "type-fest";
import type { Measurement } from "../../types/measurement.ts";
import { decimalToFraction } from "../decimalToFraction.ts";
import { decodeHtmlEntities } from "../ingestText.ts";
import { KNOWN_UNIT_WORDS, mapSourceUnit, type MappedUnit } from "../ingestUnits.ts";
import type { RawIngredientLine } from "../recipeCandidate.ts";
import type { StepInfo } from "./stage.ts";

/**
 * The ingredient stage as a chain of small steps.
 *
 * One raw line goes in; each step reads the draft so far and returns a better one; the chain's last
 * draft becomes the `NormalizedIngredient` (see `createIngredientNormalizer`). Each step does one
 * job, so a better or cheaper way of doing that job replaces that one step and the rest stay: swap
 * `split_package_size` for a model that understands "1 (14 ounce) can", or add a `lookupStep` in
 * front for lines a classifier has already answered.
 */

/** An ingredient line part-way through the chain. */
export type IngredientDraft = {
  /** The line as the source wrote it. */
  raw: string;
  /** What the ingredient is called. Empty until a step finds one; the chain never ends empty. */
  name: string;
  /** The source's quantity, if it had one. */
  quantity?: number;
  /** The unit the source named, once `map_unit` has read it. */
  unit?: MappedUnit;
  /** The finished amount, once `convert_quantity` has made it. */
  amount?: Measurement;
  /** Text that belongs with the row but not in the name, in the order the steps found it. */
  notes: string[];
  /** Why a person should look at this row. The last step to set it wins. */
  review?: string;
};

/** One job in the ingredient chain. Return a new draft; never change the one you were given. */
export type IngredientStep = {
  readonly info: StepInfo;
  readonly apply: (
    draft: ReadonlyDeep<IngredientDraft>,
    line: ReadonlyDeep<RawIngredientLine>,
  ) => IngredientDraft;
};

/** The draft a chain starts from: the line as given, nothing decided yet. */
export function startIngredientDraft(line: ReadonlyDeep<RawIngredientLine>): IngredientDraft {
  return {
    raw: line.raw,
    name: line.name ?? "",
    ...(line.quantity !== undefined && { quantity: line.quantity }),
    notes: [...(line.notes ?? [])],
  };
}

function withDraft(
  draft: ReadonlyDeep<IngredientDraft>,
  changes: Partial<IngredientDraft>,
): IngredientDraft {
  return {
    raw: draft.raw,
    name: draft.name,
    ...(draft.quantity !== undefined && { quantity: draft.quantity }),
    ...(draft.unit !== undefined && { unit: { ...draft.unit } }),
    ...(draft.amount !== undefined && {
      amount: { value: { ...draft.amount.value }, unit: draft.amount.unit },
    }),
    notes: [...draft.notes],
    ...(draft.review !== undefined && { review: draft.review }),
    ...changes,
  };
}

// ---------------------------------------------------------------------------
// Default steps, in the order they run
// ---------------------------------------------------------------------------

/** Turns `&#39;` and friends into the characters they stand for, and trims the line and name. */
export const decodeEntitiesStep: IngredientStep = {
  info: {
    id: "decode_entities",
    summary: "Decodes HTML entities in the line and the name, and trims both.",
    cost: "free",
    deterministic: true,
  },
  apply: (draft) =>
    withDraft(draft, {
      raw: decodeHtmlEntities(draft.raw).trim(),
      name: decodeHtmlEntities(draft.name).trim(),
    }),
};

/**
 * Reads the source's unit word. A word that is a unit (`cup`) is kept; one that is not (`clove`,
 * `egg`) is a count of that thing, so it becomes the name when the source gave none ("4 eggs") and
 * a note otherwise ("3 cloves garlic"), and the row is flagged. `ounce` is settled by the source's
 * metric unit: `ml` means fluid ounces, anything else weight.
 */
export const mapUnitStep: IngredientStep = {
  info: {
    id: "map_unit",
    summary:
      "Maps the source's unit word to an app unit; a word that is not a unit becomes the name or a note.",
    cost: "free",
    deterministic: true,
  },
  apply: (draft, line) => {
    const mapped = mapSourceUnit(line.unit, line.metric_unit);
    if (mapped.recognized) return withDraft(draft, { unit: mapped });
    if (draft.name === "") {
      return withDraft(draft, {
        unit: mapped,
        name: mapped.word,
        review: `name taken from the unit "${mapped.word}"`,
      });
    }
    return withDraft(draft, {
      unit: mapped,
      notes: [...draft.notes, mapped.word],
      review: `"${mapped.word}" is not a unit; kept as a note`,
    });
  },
};

const QUANTITY_PREFIX = /^\s*(?:[\d.,/¼-¾⅐-⅞\s-]+|\d+\s*(?:to|or)\s*\d+)\s*/i;

/** The raw line with its leading amount and unit word removed: `"4 eggs"` is `"eggs"`. */
function stripAmountAndUnit(raw: string): string {
  let rest = raw.replace(QUANTITY_PREFIX, "").trim();
  const unitMatch = /^([a-z.]+)\b\.?\s*(?:of\s+)?/i.exec(rest);
  if (unitMatch?.[1] !== undefined && KNOWN_UNIT_WORDS.has(unitMatch[1].toLowerCase())) {
    rest = rest.slice(unitMatch[0].length).trim();
  }
  return rest;
}

/** Gives a still-nameless row a name from the raw line (amount and unit stripped), else the whole line. */
export const recoverNameStep: IngredientStep = {
  info: {
    id: "recover_name",
    summary: "Names a still-nameless row from the raw line, or the whole line as a last resort.",
    cost: "free",
    deterministic: true,
  },
  apply: (draft) => {
    if (draft.name !== "") return withDraft(draft, {});
    const stripped = stripAmountAndUnit(draft.raw);
    if (stripped !== "") {
      return withDraft(draft, { name: stripped, review: "name taken from the raw line" });
    }
    return withDraft(draft, {
      name: draft.raw,
      review: "no name could be found; the raw line is used",
    });
  },
};

/** Words for what an ingredient is sold in, as a regular expression fragment. */
export const CONTAINER_WORDS =
  "cans?|packages?|pkgs?|jars?|containers?|bottles?|boxe?s?|cartons?|bags?|packets?|envelopes?|pouch(?:es)?|tubs?|tins?|sticks?|bars?|squares?";

/**
 * A package size the source's parser left stuck to the front of a name. For `1 (14 ounce) can
 * sweetened condensed milk` it hands back `14 ounce) can sweetened condensed milk`: the size
 * (`14 ounce`, with its opening parenthesis lost), then the container word (`can`), then the name.
 */
const PACKAGE_PREFIX = new RegExp(
  `^(\\d+(?:\\.\\d+)?(?:\\s*(?:to|-)\\s*\\d+(?:\\.\\d+)?)?\\s*[a-z. ]*?)\\)\\s*(?:(${CONTAINER_WORDS})\\b\\s*(?:of\\s+)?)?`,
  "i",
);

/** `8 ounce) package cream cheese, softened` is the name `cream cheese, softened`, noted `8 ounce package`. */
export const splitPackageSizeStep: IngredientStep = {
  info: {
    id: "split_package_size",
    summary:
      "Moves a package size stuck to the front of the name (`14 ounce) can …`) into the notes.",
    cost: "free",
    deterministic: true,
  },
  apply: (draft) => {
    const match = PACKAGE_PREFIX.exec(draft.name);
    if (match === null) return withDraft(draft, {});
    const rest = draft.name.slice(match[0].length).trim();
    if (rest === "") return withDraft(draft, {});
    const size = (match[1] ?? "").replace(/\s+/g, " ").trim();
    const note = [size, match[2]?.toLowerCase()]
      .filter((part) => part !== undefined && part !== "")
      .join(" ");
    return withDraft(draft, {
      name: rest,
      notes: note === "" ? [...draft.notes] : [...draft.notes, note],
    });
  },
};

/** Closes a parenthesis the source's parser cut off: `filet mignon (beef tenderloin` gains a `)`. */
export const closeParenthesesStep: IngredientStep = {
  info: {
    id: "close_parentheses",
    summary: "Closes a parenthesis the source's parser left open in the name.",
    cost: "free",
    deterministic: true,
  },
  apply: (draft) => {
    const open = (draft.name.match(/\(/g) ?? []).length;
    const close = (draft.name.match(/\)/g) ?? []).length;
    return withDraft(draft, open > close ? { name: draft.name + ")".repeat(open - close) } : {});
  },
};

/** Turns the source's float (`0.33333334326744`) into an exact fraction and pairs it with the unit. */
export const convertQuantityStep: IngredientStep = {
  info: {
    id: "convert_quantity",
    summary:
      "Converts the quantity to an exact fraction and builds the amount with the mapped unit.",
    cost: "free",
    deterministic: true,
  },
  apply: (draft) => {
    const fraction = draft.quantity === undefined ? undefined : decimalToFraction(draft.quantity);
    return withDraft(
      draft,
      fraction === undefined
        ? {}
        : { amount: { value: fraction, unit: draft.unit?.unit ?? "whole" } },
    );
  },
};

/**
 * The steps the baseline normalizer runs, in order. The order matters where one step reads what an
 * earlier one set: `recover_name` needs the unit `map_unit` found, and `split_package_size` needs a
 * name to split.
 */
export const DEFAULT_INGREDIENT_STEPS: readonly IngredientStep[] = [
  decodeEntitiesStep,
  mapUnitStep,
  recoverNameStep,
  splitPackageSizeStep,
  closeParenthesesStep,
  convertQuantityStep,
];

// ---------------------------------------------------------------------------
// Replacing steps with precomputed answers
// ---------------------------------------------------------------------------

/** What a precomputed answer may override on a row. Anything left out keeps the chain's result. */
export type IngredientOverride = {
  name?: string;
  amount?: Measurement;
  /** Replaces all the notes found so far. */
  note?: string;
};

/**
 * A step that answers some lines from a table, keyed by the raw line as the source wrote it, and
 * leaves the rest to the steps around it.
 *
 * This is how an expensive normalizer fits a synchronous chain: run the classifier or language
 * model once over the lines ahead of time, save `{ raw: answer }`, and put this step after the
 * default steps. A line found in the table takes the table's name, amount and note and is no longer
 * flagged for review.
 */
export function lookupStep(
  table: ReadonlyMap<string, ReadonlyDeep<IngredientOverride>>,
  info: Partial<StepInfo> = {},
): IngredientStep {
  return {
    info: {
      id: "lookup",
      summary:
        "Answers lines found in a precomputed table (a classifier's or model's saved answers).",
      cost: "cheap",
      deterministic: true,
      ...info,
    },
    apply: (draft, line) => {
      const answer = table.get(line.raw);
      if (answer === undefined) return withDraft(draft, {});
      const { review: _cleared, ...kept } = withDraft(draft, {});
      return {
        ...kept,
        ...(answer.name !== undefined && { name: answer.name }),
        ...(answer.amount !== undefined && {
          amount: { value: { ...answer.amount.value }, unit: answer.amount.unit },
        }),
        ...(answer.note !== undefined && { notes: [answer.note] }),
      };
    },
  };
}
