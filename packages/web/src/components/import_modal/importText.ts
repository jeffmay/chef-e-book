import type { ImportRow, RecipeMatchAction } from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";

export const MATCH_ACTIONS: readonly RecipeMatchAction[] = ["merge_version", "keep_both", "skip"];

export const ACTION_TEXT: Record<RecipeMatchAction, string> = {
  merge_version: "Add as a new version",
  keep_both: "Keep both",
  skip: "Skip",
};

export function actionText(row: ReadonlyDeep<ImportRow>): string {
  switch (row.action) {
    case "create":
      return "New";
    case "reuse":
      return "Already in the book";
    case "update":
      return "Overwritten";
    case "new_version":
      return "New version";
    case "unchanged":
      return "Already up to date";
    case "skip":
      return "Skipped";
  }
}

export function matchActionOf(value: string): RecipeMatchAction {
  if (value === "keep_both" || value === "skip") return value;
  return "merge_version";
}
