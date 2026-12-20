import type { Recipe } from "@recipe-book/shared";
import { useLocation, useNavigate } from "react-router";
import { RecipeEditor } from "../pages/RecipeEditorPage.tsx";
import { parentFolderIdOf } from "./newRecipeState.ts";

export default function RecipesNewBlank() {
  const navigate = useNavigate();
  const location = useLocation();
  const initialFolderId = parentFolderIdOf(location.state);

  return (
    <RecipeEditor
      recipe={null}
      {...(initialFolderId !== undefined ? { initialFolderId } : {})}
      onSave={(recipe: Recipe) => navigate(`/recipes/${recipe.id}`)}
      onCancel={() => navigate("/recipes")}
    />
  );
}
