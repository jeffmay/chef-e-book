import { useLocation, useNavigate } from "react-router";
import { RecipeCreatorPage } from "../pages/RecipeCreatorPage.tsx";
import { parentFolderIdOf } from "./newRecipeState.ts";

export default function RecipesNew() {
  const navigate = useNavigate();
  const location = useLocation();
  const initialFolderId = parentFolderIdOf(location.state);

  return (
    <RecipeCreatorPage
      {...(initialFolderId !== undefined ? { initialFolderId } : {})}
      onBlank={() =>
        navigate("/recipes/new/blank", {
          ...(initialFolderId !== undefined && { state: { parentFolderId: initialFolderId } }),
        })
      }
      onOpenRecipe={(id) => navigate(`/recipes/${id}`)}
      // "default" is the first page of this visit, with nothing in the app to go back to
      onBack={() => (location.key === "default" ? navigate("/recipes") : navigate(-1))}
    />
  );
}
