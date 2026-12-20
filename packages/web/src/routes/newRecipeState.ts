import { Companion, RecipeFolderId } from "@recipe-book/shared";
import { type } from "arktype";

/** What the pages that make a recipe are told through the router's `location.state`. */
export const NewRecipeState = Companion(
  "NewRecipeState",
  type({ "parentFolderId?": RecipeFolderId.type }),
);
export type NewRecipeState = typeof NewRecipeState.type.infer;

/** The folder a new recipe was started from, if it was. */
export function parentFolderIdOf(state: unknown): RecipeFolderId | undefined {
  const checked = NewRecipeState.type(state);
  return checked instanceof type.errors ? undefined : checked.parentFolderId;
}
