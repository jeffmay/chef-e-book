import { type } from "arktype";
import { Companion } from "./companion.ts";

/**
 * What every kind of label has in common: a name. `KitchenwareLabel` (what ingredients and
 * containers are tagged with) and `RecipeLabel` (a `key:value` pair on a recipe) both extend it,
 * each adding its own id brand and a `label_type` discriminator, so code that holds either narrows
 * on `label_type` rather than guessing from its fields.
 *
 * The two are different types on purpose, stored in different maps and offered by different
 * pickers: a book with hundreds of recipe labels must not bury the handful of ingredient labels.
 */
export const LabelBase = Companion("LabelBase", type({ name: "string" }));
export type LabelBase = typeof LabelBase.type.infer;

/** The discriminator values of the label types. */
export type LabelType = "kitchenware" | "recipe";
