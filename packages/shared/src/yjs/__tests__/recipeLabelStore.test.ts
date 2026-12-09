import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { fixedId } from "../../types/ids.ts";
import { RecipeLabelId } from "../../types/recipeLabel.ts";
import { getLabels, addLabel } from "../labelStore.ts";
import { createBookUndoManager } from "../undo.ts";
import {
  addRecipeLabel,
  deleteRecipeLabels,
  findOrCreateRecipeLabel,
  findOrCreateRecipeLabelByName,
  findRecipeLabelByName,
  findRecipeLabelNameClash,
  getRecipeLabelNameIndex,
  getRecipeLabels,
  getRecipeLabelsYmap,
  rekeyRecipeLabels,
} from "../recipeLabelStore.ts";

describe("recipeLabelStore", () => {
  it("stores key and value, and reads back a label whose name is key:value", () => {
    const doc = new Y.Doc();
    const id = addRecipeLabel(doc, "Cuisine", "Café");
    expect(getRecipeLabels(doc)).toEqual([
      { label_type: "recipe", id, name: "cuisine:cafe", key: "cuisine", value: "cafe" },
    ]);
    expect(getRecipeLabelsYmap(doc).get(id)).toEqual({
      name: "cuisine:cafe",
      key: "cuisine",
      value: "cafe",
      name_key: "cuisine:cafe",
    });
  });

  it("keeps recipe labels out of the kitchenware label list, and the other way round", () => {
    const doc = new Y.Doc();
    addRecipeLabel(doc, "cuisine", "thai");
    addLabel(doc, "dairy", new Set(["ingredient"]));
    expect(getRecipeLabels(doc).map((l) => l.name)).toEqual(["cuisine:thai"]);
    expect(getLabels(doc).map((l) => l.name)).toEqual(["dairy"]);
  });

  it("finds a label by name ignoring case, spacing and accents", () => {
    const doc = new Y.Doc();
    const id = addRecipeLabel(doc, "cuisine", "thai");
    expect(findRecipeLabelByName(doc, " Cuisine:THAI ")?.id).toBe(id);
    expect(findRecipeLabelNameClash(doc, "cuisine:thai")?.id).toBe(id);
    expect(findRecipeLabelNameClash(doc, "cuisine:thai", id)).toBeUndefined();
    expect(findRecipeLabelByName(doc, "cuisine:lao")).toBeNull();
    expect(getRecipeLabelNameIndex(doc).size).toBe(1);
  });

  it("find-or-create reuses a label and never duplicates", () => {
    const doc = new Y.Doc();
    const a = findOrCreateRecipeLabel(doc, "category", "soup");
    const b = findOrCreateRecipeLabel(doc, "Category", " Soup ");
    expect(a).toBe(b);
    expect(getRecipeLabels(doc)).toHaveLength(1);
  });

  it("find-or-create by typed name needs a key:value", () => {
    const doc = new Y.Doc();
    expect(findOrCreateRecipeLabelByName(doc, "dairy")).toBeUndefined();
    const id = findOrCreateRecipeLabelByName(doc, "Cuisine: Thai");
    expect(getRecipeLabels(doc).map((l) => [l.id, l.name])).toEqual([[id, "cuisine:thai"]]);
  });

  it("refuses an empty half or a key with a colon", () => {
    const doc = new Y.Doc();
    expect(() => addRecipeLabel(doc, "", "x")).toThrow();
    expect(() => addRecipeLabel(doc, "a:b", "x")).toThrow();
  });

  it("deletes labels", () => {
    const doc = new Y.Doc();
    const a = addRecipeLabel(doc, "a", "1");
    addRecipeLabel(doc, "a", "2");
    deleteRecipeLabels(doc, [a]);
    expect(getRecipeLabels(doc).map((l) => l.name)).toEqual(["a:2"]);
  });

  it("skips an entry that is not valid", () => {
    const doc = new Y.Doc();
    getRecipeLabelsYmap(doc).set(fixedId(RecipeLabelId, "bad"), { key: "", value: "x" });
    expect(getRecipeLabels(doc)).toEqual([]);
  });

  it("re-keys a label whose stored key is stale", () => {
    const doc = new Y.Doc();
    const id = fixedId(RecipeLabelId, "old");
    getRecipeLabelsYmap(doc).set(id, {
      name: "cuisine:thai",
      key: "cuisine",
      value: "thai",
      name_key: "STALE",
    });
    rekeyRecipeLabels(doc);
    expect(getRecipeLabelsYmap(doc).get(id)).toEqual({
      name: "cuisine:thai",
      key: "cuisine",
      value: "thai",
      name_key: "cuisine:thai",
    });
  });

  it("is part of the undo history", () => {
    const doc = new Y.Doc();
    const undo = createBookUndoManager(doc);
    addRecipeLabel(doc, "cuisine", "thai");
    expect(getRecipeLabels(doc)).toHaveLength(1);
    undo.undo();
    expect(getRecipeLabels(doc)).toHaveLength(0);
    undo.destroy();
  });
});
