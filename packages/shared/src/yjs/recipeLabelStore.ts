import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import type * as Y from "yjs";
import { parseKeyValueLabelName } from "../names/keyValueLabel.ts";
import type { NameClash } from "../names/nameClash.ts";
import type { NameIndex } from "../names/nameIndex.ts";
import { labelNameKey } from "../names/nameKey.ts";
import { Companion } from "../types/companion.ts";
import { loadId, randomId } from "../types/ids.ts";
import { makeRecipeLabel, RecipeLabelId, type RecipeLabel } from "../types/recipeLabel.ts";
import { type NamedStore, nameClashIn, nameIndexOf, rekeyIn } from "./storedNames.ts";
import type { ValidationError } from "./validation.ts";
import { isInvalid, isValid, validate } from "./validation.ts";

const RECIPE_LABELS_MAP_KEY = "recipe_labels";

/**
 * What is stored per label. `name` is written (the shared name-key machinery reads it) but never
 * trusted on read: the label's name is always derived from `key` and `value`.
 */
const StoredRecipeLabel = Companion(
  "StoredRecipeLabel",
  type({
    "name?": "string",
    key: "string > 0",
    value: "string > 0",
    "name_key?": "string",
  }),
);

export function getRecipeLabelsYmap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(RECIPE_LABELS_MAP_KEY);
}

function validateRecipeLabel(id: string, raw: unknown): RecipeLabel | ValidationError {
  const result = validate(StoredRecipeLabel, raw);
  if (isInvalid(result)) return result;
  const labelId = validate(RecipeLabelId, id);
  if (isInvalid(labelId)) return labelId;
  return makeRecipeLabel(labelId, result.key, result.value);
}

/** Every write goes through here, so the stored `name_key` is always derived from the name. */
function toStored(label: ReadonlyDeep<RecipeLabel>) {
  const normalized = makeRecipeLabel(label.id, label.key, label.value);
  return {
    name: normalized.name,
    key: normalized.key,
    value: normalized.value,
    name_key: labelNameKey(normalized.name),
  };
}

function namedStore(doc: Y.Doc): NamedStore<RecipeLabelId, RecipeLabel> {
  return {
    map: getRecipeLabelsYmap(doc),
    keyOf: labelNameKey,
    toId: (raw) => loadId(RecipeLabelId, raw),
    read: validateRecipeLabel,
    write: (label) => getRecipeLabelsYmap(doc).set(label.id, toStored(label)),
  };
}

export function getRecipeLabels(doc: Y.Doc): RecipeLabel[] {
  const results: RecipeLabel[] = [];
  getRecipeLabelsYmap(doc).forEach((value, id) => {
    const label = validateRecipeLabel(id, value);
    if (isValid(label)) results.push(label);
  });
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

/** The ids by name key, from the keys stored with each label. */
export function getRecipeLabelNameIndex(doc: Y.Doc): NameIndex<RecipeLabelId> {
  return nameIndexOf(namedStore(doc));
}

/** Writes a label under its own id (used by import, which keeps ids when it can). */
export function putRecipeLabel(doc: Y.Doc, label: ReadonlyDeep<RecipeLabel>): void {
  getRecipeLabelsYmap(doc).set(label.id, toStored(label));
}

/** @throws if `key` or `value` is empty once normalized, or `key` contains `:`. */
export function addRecipeLabel(doc: Y.Doc, key: string, value: string): RecipeLabelId {
  const label = makeRecipeLabel(randomId(RecipeLabelId), key, value);
  putRecipeLabel(doc, label);
  return label.id;
}

/**
 * The existing label that already holds `key:value` — ignoring case, accents and surrounding
 * whitespace, but not plurals — or `undefined` if it is free. `exclude` is the label being renamed.
 */
export function findRecipeLabelNameClash(
  doc: Y.Doc,
  name: string,
  exclude?: RecipeLabelId | readonly RecipeLabelId[],
): NameClash<RecipeLabelId> | undefined {
  return nameClashIn(namedStore(doc), name, exclude);
}

/** The label that holds `name` (`key:value`), or `null`. */
export function findRecipeLabelByName(doc: Y.Doc, name: string): RecipeLabel | null {
  const clash = findRecipeLabelNameClash(doc, name);
  if (clash === undefined) return null;
  const label = validateRecipeLabel(clash.id, getRecipeLabelsYmap(doc).get(clash.id));
  return isInvalid(label) ? null : label;
}

/** Reuses the label that holds `key:value`, or creates it. Never clashes. */
export function findOrCreateRecipeLabel(doc: Y.Doc, key: string, value: string): RecipeLabelId {
  const wanted = makeRecipeLabel(randomId(RecipeLabelId), key, value);
  return findRecipeLabelByName(doc, wanted.name)?.id ?? addRecipeLabel(doc, key, value);
}

/**
 * `findOrCreateRecipeLabel` for a name a person typed (`Cuisine: Chinese`).
 * @returns `undefined` when the text is not a `key:value` pair.
 */
export function findOrCreateRecipeLabelByName(doc: Y.Doc, name: string): RecipeLabelId | undefined {
  const pair = parseKeyValueLabelName(name);
  return pair === undefined ? undefined : findOrCreateRecipeLabel(doc, pair.key, pair.value);
}

export function deleteRecipeLabels(doc: Y.Doc, ids: readonly RecipeLabelId[]): void {
  const map = getRecipeLabelsYmap(doc);
  doc.transact(() => {
    for (const id of ids) map.delete(id);
  });
}

/** Rewrites every label whose stored `name_key` is missing or differs from the current rules. */
export function rekeyRecipeLabels(doc: Y.Doc): void {
  rekeyIn(doc, namedStore(doc));
}
