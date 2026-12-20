import type { RecipeFolderId, RecipeId } from "@recipe-book/shared";
import { useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { ImportModal } from "../components/import_modal/ImportModal.tsx";
import {
  type FoundWebRecipe,
  WebRecipeForm,
} from "../components/web_recipe_form/WebRecipeForm.tsx";
import "./RecipeCreatorPage.css";

export type RecipeCreatorPageProps = ReadonlyDeep<{
  /** The folder the new recipe goes in, unless another is chosen. */
  initialFolderId?: RecipeFolderId;
  /** Starts a blank recipe in the editor. */
  onBlank: () => void;
  /** Opens a recipe that was made here, in the editor. */
  onOpenRecipe: (recipeId: RecipeId) => void;
  onBack: () => void;
}>;

/**
 * Where a new recipe starts: from a web page, or blank. What a page has goes through the import
 * dialog, which can have a server's AI work on it when asked to. Nothing is written until the import
 * is confirmed there.
 */
export function RecipeCreatorPage({
  initialFolderId,
  onBlank,
  onOpenRecipe,
  onBack,
}: RecipeCreatorPageProps) {
  const [address, setAddress] = useState("");
  const [found, setFound] = useState<FoundWebRecipe | null>(null);

  return (
    <main className="page-content recipe-creator-page" aria-label="New recipe">
      <div className="recipe-creator-header">
        <button type="button" onClick={onBack} aria-label="Back">
          ⬅︎
        </button>
        <h1 className="recipe-creator-title">New Recipe</h1>
      </div>

      <section className="recipe-creator-section" aria-labelledby="recipe-creator-web-heading">
        <h2 id="recipe-creator-web-heading" className="recipe-creator-heading">
          From a web page
        </h2>
        <WebRecipeForm address={address} onAddressChange={setAddress} onFound={setFound} />
      </section>

      <section className="recipe-creator-section" aria-labelledby="recipe-creator-blank-heading">
        <h2 id="recipe-creator-blank-heading" className="recipe-creator-heading">
          From scratch
        </h2>
        <button type="button" onClick={onBlank}>
          Blank recipe
        </button>
      </section>

      {found !== null && (
        <ImportModal
          scope="recipes"
          start={{
            ...found,
            ...(initialFolderId !== undefined && { folderId: initialFolderId }),
          }}
          onOpenRecipe={onOpenRecipe}
          onClose={() => setFound(null)}
        />
      )}
    </main>
  );
}
