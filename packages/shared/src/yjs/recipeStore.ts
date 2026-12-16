import { type } from "arktype";
import type * as Y from "yjs";
import { Companion } from "../types/companion.ts";
import { loadId, randomId } from "../types/ids.ts";
import { ContainerId, EquipmentId, IngredientId } from "../types/kitchenware.ts";
import { RecipeLabelId } from "../types/recipeLabel.ts";
import type { Measurement } from "../types/measurement.ts";
import {
  type ContainerItem,
  type IngredientItem,
  type Instruction,
  type Recipe,
  type RecipeIngredient,
  type RecipeVersion,
  type Section,
  type SectionItem,
  type TextBlock,
  RecipeId,
  RecipeIngredientId,
  RecipeVersionId,
  SectionItemId,
} from "../types/recipe.ts";
import { RecipeFolderId } from "../types/recipeFolder.ts";
import { computeTopIngredients } from "../types/sections.ts";
import type { ReadonlyDeep } from "type-fest";
import type { ValidationError } from "./validation.ts";
import { hasRecipeFolder } from "./recipeFolderStore.ts";
import { isInvalid, isValid, validateByIdOrLog } from "./validation.ts";

const MAP_KEY = "recipes";

export function getRecipeYmap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(MAP_KEY);
}

// ---------------------------------------------------------------------------
// Stored shape validation (uses `unknown` for nested arrays to avoid deep
// ArkType schemas; individual sub-objects are validated structurally).
// ---------------------------------------------------------------------------

const StoredRecipe = Companion(
  "StoredRecipe",
  type({
    title: "string",
    "subtitle?": "string",
    "source_url?": "string",
    "parent_folder_id?": RecipeFolderId.type,
    "labels?": RecipeLabelId.type.array(),
    versions: "unknown[]",
    created_at: "number.epoch",
    updated_at: "number.epoch",
  }),
);

type StoredRecipe = typeof StoredRecipe.type.infer;

function validateIngredientItem(raw: unknown): IngredientItem | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r["kind"] !== "ingredient") return null;
  if (typeof r["id"] !== "string" || typeof r["ingredient_id"] !== "string") return null;
  // Older writes stored the amount under "amount"; the model field is customAmount.
  const customAmount = r["customAmount"] ?? r["amount"];
  return {
    kind: "ingredient",
    id: loadId(SectionItemId, r["id"]),
    ingredient_id: loadId(IngredientId, r["ingredient_id"]),
    ...(customAmount !== undefined && { customAmount: customAmount as Measurement }),
    ...(Array.isArray(r["notes"]) && { notes: r["notes"] as string[] }),
  };
}

function validateContainerItem(raw: unknown): ContainerItem | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r["kind"] !== "container") return null;
  if (typeof r["id"] !== "string" || typeof r["container_id"] !== "string") return null;
  const contents: IngredientItem[] = [];
  if (Array.isArray(r["contents"])) {
    for (const c of r["contents"]) {
      const item = validateIngredientItem(c);
      if (item !== null) contents.push(item);
    }
  }
  return {
    kind: "container",
    id: loadId(SectionItemId, r["id"]),
    container_id: loadId(ContainerId, r["container_id"] as string),
    descriptor: typeof r["descriptor"] === "string" ? r["descriptor"] : "",
    ...(typeof r["ordered"] === "boolean" && { ordered: r["ordered"] }),
    contents,
    ...(Array.isArray(r["notes"]) && { notes: r["notes"] as string[] }),
  };
}

function validateTextBlock(raw: unknown): TextBlock | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r["kind"] !== "text_block") return null;
  if (typeof r["id"] !== "string" || typeof r["text"] !== "string") return null;
  return {
    kind: "text_block",
    id: loadId(SectionItemId, r["id"]),
    text: r["text"],
    ...(Array.isArray(r["notes"]) && { notes: r["notes"] as string[] }),
  };
}

function validateInstruction(raw: unknown): Instruction | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r["kind"] !== "instruction") return null;
  if (typeof r["id"] !== "string" || typeof r["instruction"] !== "string") return null;
  return {
    kind: "instruction",
    id: loadId(SectionItemId, r["id"]),
    instruction: r["instruction"],
    ...(typeof r["description"] === "string" && { description: r["description"] }),
    ...(typeof r["equipment_id"] === "string" && {
      equipment_id: loadId(EquipmentId, r["equipment_id"] as string),
    }),
    ...(Array.isArray(r["ingredient_ids"]) && {
      ingredient_ids: (r["ingredient_ids"] as string[]).map((id) => loadId(IngredientId, id)),
    }),
    ...(typeof r["duration_seconds"] === "number" && { duration_seconds: r["duration_seconds"] }),
    ...(Array.isArray(r["notes"]) && { notes: r["notes"] as string[] }),
  };
}

/** A stored section, keeping every item that can be read; `null` when it is not a section. */
export function validateSection(raw: unknown): Section | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (r["kind"] !== "section") return null;
  if (typeof r["id"] !== "string") return null;
  const contents: SectionItem[] = [];
  if (Array.isArray(r["contents"])) {
    for (const c of r["contents"]) {
      const item = validateSectionItem(c);
      if (item !== null) contents.push(item);
    }
  }
  return {
    kind: "section",
    id: loadId(SectionItemId, r["id"]),
    ...(typeof r["header"] === "string" && { header: r["header"] }),
    contents,
    ...(Array.isArray(r["notes"]) && { notes: r["notes"] as string[] }),
  };
}

function validateSectionItem(raw: unknown): SectionItem | null {
  if (typeof raw !== "object" || raw === null) return null;
  const kind = (raw as Record<string, unknown>)["kind"];
  if (kind === "ingredient") return validateIngredientItem(raw);
  if (kind === "container") return validateContainerItem(raw);
  if (kind === "text_block") return validateTextBlock(raw);
  if (kind === "instruction") return validateInstruction(raw);
  if (kind === "section") return validateSection(raw);
  return null;
}

function validateRecipeIngredient(raw: unknown): RecipeIngredient | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r["id"] !== "string" || typeof r["ingredient_id"] !== "string") return null;
  return {
    id: loadId(RecipeIngredientId, r["id"]),
    ingredient_id: loadId(IngredientId, r["ingredient_id"]),
    ...(r["amount"] !== undefined && { amount: r["amount"] as Measurement }),
  };
}

function validateRecipeVersion(raw: unknown): RecipeVersion | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r["id"] !== "string" ||
    typeof r["recipe_id"] !== "string" ||
    typeof r["description"] !== "string" ||
    typeof r["created_at"] !== "number"
  )
    return null;

  const ingredients: RecipeIngredient[] = [];
  if (Array.isArray(r["ingredients"])) {
    for (const i of r["ingredients"]) {
      const ri = validateRecipeIngredient(i);
      if (ri !== null) ingredients.push(ri);
    }
  }
  const sections: Section[] = [];
  if (Array.isArray(r["sections"])) {
    for (const s of r["sections"]) {
      const section = validateSection(s);
      if (section !== null) sections.push(section);
    }
  }
  return {
    id: loadId(RecipeVersionId, r["id"]),
    recipe_id: loadId(RecipeId, r["recipe_id"]),
    description: r["description"],
    ingredients,
    sections,
    ...(typeof r["estimated_time_seconds"] === "number" && {
      estimated_time_seconds: r["estimated_time_seconds"],
    }),
    ...(typeof r["seconds_per_ingredient"] === "number" && {
      seconds_per_ingredient: r["seconds_per_ingredient"],
    }),
    created_at: r["created_at"],
    // created_by: r["created_by"],
  };
}

function validateStored(id: RecipeId, raw: unknown): Recipe | ValidationError {
  const result = validateByIdOrLog(StoredRecipe, id, raw, { dataFrom: "localstorage" });
  if (isInvalid(result)) return result;

  const versions: RecipeVersion[] = [];
  for (const v of result.versions) {
    const version = validateRecipeVersion(v);
    if (version !== null) versions.push(version);
  }
  return {
    id,
    title: result.title,
    versions,
    created_at: result.created_at,
    updated_at: result.updated_at,
    ...(result.subtitle !== undefined && { subtitle: result.subtitle }),
    ...(result.source_url !== undefined && { source_url: result.source_url }),
    ...(result.parent_folder_id !== undefined && { parent_folder_id: result.parent_folder_id }),
    ...(result.labels !== undefined && result.labels.length > 0 && { labels: result.labels }),
  };
}

/**
 * A stored recipe as the book shows it. One naming a folder the book does not have (deleted on one
 * device while another put the recipe in it) is at the top level. Nothing is written: the stored id
 * stays until an edit rewrites the recipe, so until then a folder that comes back takes it back.
 */
function readRecipe(doc: Y.Doc, id: RecipeId, raw: unknown): Recipe | ValidationError {
  const recipe = validateStored(id, raw);
  if (isInvalid(recipe)) return recipe;
  const { parent_folder_id, ...rest } = recipe;
  return parent_folder_id === undefined || hasRecipeFolder(doc, parent_folder_id) ? recipe : rest;
}

/** `labels` as stored: omitted when empty, so a recipe without labels looks like it always did. */
function labelsField(labels: readonly RecipeLabelId[] | undefined): {
  labels?: RecipeLabelId[];
} {
  return labels !== undefined && labels.length > 0 ? { labels: [...new Set(labels)] } : {};
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function getRecipes(doc: Y.Doc): Recipe[] {
  const map = getRecipeYmap(doc);
  const results: Recipe[] = [];
  map.forEach((value, id) => {
    const recipe = readRecipe(doc, loadId(RecipeId, id), value);
    if (isValid(recipe)) results.push(recipe);
  });
  return results.sort((a, b) => b.updated_at - a.updated_at);
}

export function getRecipe(doc: Y.Doc, id: RecipeId): Recipe | ValidationError {
  return readRecipe(doc, id, getRecipeYmap(doc).get(id));
}

/** Fallback `RecipeVersion.description` for a new recipe's first version when none is given. */
export const DEFAULT_VERSION_DESCRIPTION = "Initial version";

export type CreateRecipeInput = {
  title: string;
  subtitle?: string;
  source_url?: string;
  parent_folder_id?: RecipeFolderId;
  labels?: RecipeLabelId[];
  description?: string;
  /** The first version's sections; its ingredient list is derived from them. */
  sections?: Section[];
  /** The first version's time fields. */
  estimated_time_seconds?: number;
  seconds_per_ingredient?: number;
  // created_by: string;
};

export function createRecipe(doc: Y.Doc, input: ReadonlyDeep<CreateRecipeInput>): Recipe {
  const now = Date.now();
  const recipeId = randomId(RecipeId);
  // The same copy a read would give, so the returned recipe shares nothing with the input.
  const sections = (input.sections ?? []).flatMap((s) => validateSection(s) ?? []);
  const initialVersion: RecipeVersion = {
    id: randomId(RecipeVersionId),
    recipe_id: recipeId,
    // `||`, not `??`: an empty description is normalized to the default too,
    // since every version needs a name in the version history.
    description: input.description || DEFAULT_VERSION_DESCRIPTION,
    ingredients: computeTopIngredients(sections),
    sections,
    ...(input.estimated_time_seconds !== undefined && {
      estimated_time_seconds: input.estimated_time_seconds,
    }),
    ...(input.seconds_per_ingredient !== undefined && {
      seconds_per_ingredient: input.seconds_per_ingredient,
    }),
    created_at: now,
    // created_by: input.created_by,
  };
  const recipe: Recipe = {
    id: recipeId,
    title: input.title,
    versions: [initialVersion],
    created_at: now,
    updated_at: now,
    ...(input.subtitle !== undefined && { subtitle: input.subtitle }),
    ...(input.source_url !== undefined && { source_url: input.source_url }),
    ...(input.parent_folder_id !== undefined && { parent_folder_id: input.parent_folder_id }),
    ...labelsField(input.labels),
  };
  getRecipeYmap(doc).set(recipeId, recipe);
  return recipe;
}

export type SaveRecipeInput = {
  title: string;
  subtitle?: string;
  source_url?: string;
  parent_folder_id?: RecipeFolderId;
  /** Omitted: the recipe keeps its labels. An empty array clears them. */
  labels?: RecipeLabelId[];
  /** The version to save. */
  version: RecipeVersion;
  /** When true, adds the version as a new entry instead of replacing the one with its id. */
  create_new_version: boolean;
  // created_by: string;
};

export function saveRecipe(
  doc: Y.Doc,
  recipe_id: RecipeId,
  input: ReadonlyDeep<SaveRecipeInput>,
): ReadonlyDeep<Recipe> {
  const existing = getRecipe(doc, recipe_id);
  if (isInvalid(existing)) throw existing;

  const now = Date.now();
  let versions: ReadonlyDeep<RecipeVersion>[];
  if (input.create_new_version) {
    const newVersion: ReadonlyDeep<RecipeVersion> = {
      ...input.version,
      id: randomId(RecipeVersionId),
      recipe_id,
      created_at: now,
      // created_by: input.created_by,
    };
    versions = [...existing.versions, newVersion];
  } else {
    // Replace the version with the same id, never another one: the version being edited may be
    // older than the latest.
    const updatedVersion: ReadonlyDeep<RecipeVersion> = {
      ...input.version,
      recipe_id,
      created_at: input.version.created_at,
      // created_by: input.version.created_by,
    };
    versions = existing.versions.some((v) => v.id === updatedVersion.id)
      ? existing.versions.map((v) => (v.id === updatedVersion.id ? updatedVersion : v))
      : // It is no longer stored (deleted while it was being edited), so put it back where its
        // date places it rather than overwriting whatever is there now.
        [...existing.versions, updatedVersion].sort((a, b) => a.created_at - b.created_at);
  }

  const updated: ReadonlyDeep<Recipe> = {
    id: existing.id,
    title: input.title,
    versions,
    created_at: existing.created_at,
    updated_at: now,
    ...(input.subtitle !== undefined && { subtitle: input.subtitle }),
    ...(input.source_url !== undefined && { source_url: input.source_url }),
    ...(input.parent_folder_id !== undefined && { parent_folder_id: input.parent_folder_id }),
    ...labelsField(input.labels ?? existing.labels),
  };
  getRecipeYmap(doc).set(recipe_id, updated);
  return updated;
}

export function copyRecipe(
  doc: Y.Doc,
  recipe_id: RecipeId,
  new_title: string,
  new_folder_id: RecipeFolderId | undefined,
  // created_by: string,
): Recipe {
  const original = getRecipe(doc, recipe_id);
  if (isInvalid(original)) throw original;
  const now = Date.now();
  const newRecipeId = randomId(RecipeId);
  const copiedVersions: RecipeVersion[] = original.versions.map((v) => ({
    ...v,
    id: randomId(RecipeVersionId),
    recipe_id: newRecipeId,
    created_at: now,
    // created_by,
  }));
  const copy: Recipe = {
    id: newRecipeId,
    title: new_title,
    versions: copiedVersions,
    created_at: now,
    updated_at: now,
    ...(original.subtitle !== undefined && { subtitle: original.subtitle }),
    ...(original.source_url !== undefined && { source_url: original.source_url }),
    ...(new_folder_id !== undefined && { parent_folder_id: new_folder_id }),
    ...labelsField(original.labels),
  };
  getRecipeYmap(doc).set(newRecipeId, copy);
  return copy;
}

/** Writes a whole recipe under its own id (used by import, which keeps ids when it can). */
export function addRecipe(doc: Y.Doc, recipe: ReadonlyDeep<Recipe>): void {
  getRecipeYmap(doc).set(recipe.id, recipe);
}

/**
 * Appends `version` to an existing recipe's versions (they are append-only) and stamps
 * `updated_at`. Returns the updated recipe, or throws if the recipe does not exist.
 */
export function appendRecipeVersion(
  doc: Y.Doc,
  recipe_id: RecipeId,
  version: ReadonlyDeep<RecipeVersion>,
  now: number = Date.now(),
): ReadonlyDeep<Recipe> {
  const existing = getRecipe(doc, recipe_id);
  if (isInvalid(existing)) throw existing;
  const updated: ReadonlyDeep<Recipe> = {
    ...existing,
    versions: [...existing.versions, { ...version, recipe_id }],
    updated_at: now,
  };
  getRecipeYmap(doc).set(recipe_id, updated);
  return updated;
}

export function deleteRecipe(doc: Y.Doc, id: RecipeId): void {
  getRecipeYmap(doc).delete(id);
}

export function deleteRecipes(doc: Y.Doc, ids: readonly RecipeId[]): void {
  const map = getRecipeYmap(doc);
  doc.transact(() => {
    for (const id of ids) {
      map.delete(id);
    }
  });
}

/** One version of one recipe, as selected for deletion. */
export type RecipeVersionRef = { recipe_id: RecipeId; version_id: RecipeVersionId };

/**
 * Deletes individual versions, in one transaction, stamping `updated_at` on each recipe that
 * loses one. A recipe may be left with no versions (it is still a valid recipe, and a new version
 * can be saved onto it). Refs to a recipe or version that no longer exists are skipped.
 * @returns the number of versions actually deleted.
 */
export function deleteRecipeVersions(
  doc: Y.Doc,
  refs: ReadonlyDeep<RecipeVersionRef[]>,
  now: number = Date.now(),
): number {
  const doomedByRecipe = new Map<RecipeId, Set<RecipeVersionId>>();
  for (const { recipe_id, version_id } of refs) {
    const doomed = doomedByRecipe.get(recipe_id) ?? new Set<RecipeVersionId>();
    doomed.add(version_id);
    doomedByRecipe.set(recipe_id, doomed);
  }

  const map = getRecipeYmap(doc);
  let deleted = 0;
  doc.transact(() => {
    for (const [recipe_id, doomed] of doomedByRecipe) {
      const recipe = getRecipe(doc, recipe_id);
      if (isInvalid(recipe)) continue;
      const versions = recipe.versions.filter((v) => !doomed.has(v.id));
      if (versions.length === recipe.versions.length) continue;
      deleted += recipe.versions.length - versions.length;
      map.set(recipe_id, { ...recipe, versions, updated_at: now });
    }
  });
  return deleted;
}

export function mergeRecipes(
  doc: Y.Doc,
  recipe_ids: readonly RecipeId[],
  new_title: string,
  new_folder_id?: RecipeFolderId,
): Recipe {
  if (recipe_ids.length < 2) {
    throw new Error(`mergeRecipes requires at least 2 recipes, received: ${recipe_ids.length}`);
  }

  const recipes = recipe_ids.map((id) => {
    const r = getRecipe(doc, id);
    if (isInvalid(r)) throw r;
    return r;
  });

  const now = Date.now();
  const newRecipeId = randomId(RecipeId);

  const allVersions: RecipeVersion[] = recipes
    .flatMap((r) => r.versions)
    .sort((a, b) => a.created_at - b.created_at)
    .map((v) => ({ ...v, id: randomId(RecipeVersionId), recipe_id: newRecipeId }));

  const merged: Recipe = {
    id: newRecipeId,
    title: new_title,
    versions: allVersions,
    created_at: Math.min(...recipes.map((r) => r.created_at)),
    updated_at: now,
    ...(new_folder_id !== undefined && { parent_folder_id: new_folder_id }),
    ...labelsField(recipes.flatMap((r) => r.labels ?? [])),
  };

  const map = getRecipeYmap(doc);
  doc.transact(() => {
    map.set(newRecipeId, merged);
    for (const id of recipe_ids) {
      map.delete(id);
    }
  });

  return merged;
}

/** Takes a label off every recipe that carries it (used when the label is deleted). */
export function removeLabelFromAllRecipes(doc: Y.Doc, labelId: RecipeLabelId): void {
  replaceLabelInAllRecipes(doc, [labelId], undefined);
}

/**
 * Rewrites every recipe that carries any of `oldLabelIds` to carry `newLabelId` instead (or, with
 * no `newLabelId`, to carry none of them). Used when labels are merged or deleted.
 */
export function replaceLabelInAllRecipes(
  doc: Y.Doc,
  oldLabelIds: readonly RecipeLabelId[],
  newLabelId: RecipeLabelId | undefined,
): void {
  const oldSet = new Set<string>(oldLabelIds);
  const map = getRecipeYmap(doc);
  doc.transact(() => {
    map.forEach((value, id) => {
      const recipe = validateStored(loadId(RecipeId, id), value);
      if (isInvalid(recipe)) return;
      const labels = recipe.labels ?? [];
      if (!labels.some((l) => oldSet.has(l))) return;
      const kept = labels.filter((l) => !oldSet.has(l));
      const { labels: _dropped, ...rest } = recipe;
      map.set(id, {
        ...rest,
        ...labelsField(newLabelId === undefined ? kept : [...kept, newLabelId]),
      });
    });
  });
}
