import {
  buildWebRecipeExport,
  parseRecipeUrl,
  type RecipeBookExport,
  webRecipeSource,
} from "@recipe-book/shared";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { useOptionalCurrentUser } from "../../contexts/userContext.ts";
import { readWebRecipe } from "../../server/webRecipeReader.ts";
import "./WebRecipeForm.css";

/** A recipe read from a web page, ready to import. */
export type FoundWebRecipe = {
  /** The site it came from. */
  label: string;
  bundle: RecipeBookExport;
};

export type WebRecipeFormProps = ReadonlyDeep<{
  /** Kept by the owner, so it is still there after coming back to the form. */
  address: string;
  onAddressChange: (address: string) => void;
  onFound: (found: FoundWebRecipe) => void;
}>;

/**
 * Asks for a web page's address and reads the recipe on it (`readWebRecipe`), which needs no server.
 * The recipe is handed over as the page has it (`buildWebRecipeExport`); no AI is involved.
 * Unmounting ends a request under way.
 */
export function WebRecipeForm({ address, onAddressChange, onFound }: WebRecipeFormProps) {
  const uid = useId();
  const linked = useOptionalCurrentUser()?.servers;
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function readPage(event: FormEvent) {
    event.preventDefault();
    if (reading) return;
    const url = parseRecipeUrl(address);
    if (url === undefined) {
      setError("Enter the address of a recipe's web page, such as https://example.com/recipe.");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    setReading(true);
    const result = await readWebRecipe(url, linked, controller.signal);
    if (result === undefined) return;
    setReading(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const { recipe } = result;
    const { export: bundle, report } = buildWebRecipeExport(recipe, Date.now());
    if (bundle.recipes.length === 0) {
      console.warn("Could not use the recipe read from a web page:", report.warnings);
      setError("The recipe on that page could not be used.");
      return;
    }
    onFound({ label: webRecipeSource(recipe), bundle });
  }

  function stopReading() {
    request.current?.abort();
    setReading(false);
  }

  return (
    <form className="web-recipe-form" noValidate onSubmit={(event) => void readPage(event)}>
      <label className="field-row" htmlFor={`${uid}-url`}>
        <span className="field-row-label">Address</span>
        <input
          id={`${uid}-url`}
          className={`web-recipe-form-url${error === null ? "" : " field-input--error"}`}
          type="url"
          inputMode="url"
          autoComplete="off"
          value={address}
          aria-invalid={error !== null || undefined}
          aria-describedby={error === null ? undefined : `${uid}-error`}
          onChange={(e) => {
            onAddressChange(e.target.value);
            setError(null);
          }}
        />
      </label>
      {error !== null && (
        <p id={`${uid}-error`} className="field-error web-recipe-form-error" role="alert">
          {error}
        </p>
      )}
      <div className="web-recipe-form-actions">
        <button type="submit" disabled={reading}>
          Get the recipe
        </button>
        {reading && (
          <button type="button" onClick={stopReading}>
            Stop
          </button>
        )}
      </div>
      {reading && <p role="status">Reading the page… This can take half a minute.</p>}
      <small>
        justtherecipe.com reads the page, and is sent its address. You choose what happens to the
        recipe before it is added.
      </small>
    </form>
  );
}
