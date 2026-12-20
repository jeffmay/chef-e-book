import {
  type ApiResult,
  buildWebRecipeExport,
  type ExtractRecipeResponse,
  parseRecipeUrl,
  type RecipeFolderId,
  type RecipeId,
  type ServerUrl,
  webRecipeSource,
} from "@recipe-book/shared";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { ReadonlyDeep } from "type-fest";
import { ImportModal, type ImportStart } from "../components/import_modal/ImportModal.tsx";
import { useOptionalCurrentUser } from "../contexts/userContext.ts";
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

type Failed = Extract<ApiResult<ExtractRecipeResponse>, { ok: false }>;

/** Why `server` gave no recipe, in words that say what to do about it. */
function failureText(server: ServerUrl, failed: ReadonlyDeep<Failed>): string {
  if (failed.status === 401) {
    return `Log in to ${server} again on your profile to read recipes with it.`;
  }
  // A server from before this was added has no such address
  if (failed.status === 404) {
    return `${server} cannot read recipes from web pages yet. It needs an update.`;
  }
  return failed.error;
}

/**
 * Where a new recipe starts: from a web page, or blank. One of the user's linked servers reads the
 * page, and what it finds goes through the import dialog, where a server's AI can turn the method
 * into steps, match and organize the ingredients, and group them by container. Nothing is written
 * until the import is confirmed there.
 */
export function RecipeCreatorPage({
  initialFolderId,
  onBlank,
  onOpenRecipe,
  onBack,
}: RecipeCreatorPageProps) {
  const linked = useOptionalCurrentUser()?.servers;
  const servers = linked?.servers ?? [];
  const [address, setAddress] = useState("");
  const [picked, setPicked] = useState<ServerUrl | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found, setFound] = useState<ImportStart | null>(null);
  /** The request under way, so leaving the page or pressing Cancel ends it. */
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  // Another server than the one picked may be all that is left, or the only one with a session
  const server =
    servers.find((entry) => entry.server === picked) ??
    servers.find((entry) => entry.status.state !== "logged_out") ??
    servers[0];

  async function readPage(event: FormEvent) {
    event.preventDefault();
    if (linked === undefined || server === undefined || reading) return;
    const url = parseRecipeUrl(address);
    if (url === undefined) {
      setError("Enter the address of a recipe's web page, such as https://example.com/recipe.");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    setReading(true);
    const result = await linked.apiFor(server.server).extractRecipe({ url }, controller.signal);
    if (controller.signal.aborted) return;
    setReading(false);
    if (!result.ok) {
      setError(failureText(server.server, result));
      return;
    }
    const { recipe } = result.value;
    const { export: bundle, report } = buildWebRecipeExport(recipe, Date.now());
    if (bundle.recipes.length === 0) {
      console.warn("Could not use the recipe read from a web page:", report.warnings);
      setError("The recipe on that page could not be used.");
      return;
    }
    setFound({
      label: webRecipeSource(recipe),
      bundle,
      ...(initialFolderId !== undefined && { folderId: initialFolderId }),
    });
  }

  function cancelReading() {
    request.current?.abort();
    setReading(false);
  }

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
        {server === undefined ? (
          <p>
            One of your servers reads the page. <Link to="/profile">Link a server</Link> on your
            profile first.
          </p>
        ) : (
          <form
            className="recipe-creator-form"
            noValidate
            onSubmit={(event) => void readPage(event)}
          >
            <label className="field-row" htmlFor="recipe-creator-url">
              <span className="field-row-label">Address</span>
              <input
                id="recipe-creator-url"
                className={`recipe-creator-url${error === null ? "" : " field-input--error"}`}
                type="url"
                inputMode="url"
                autoComplete="off"
                value={address}
                aria-invalid={error !== null || undefined}
                aria-describedby={error === null ? undefined : "recipe-creator-error"}
                onChange={(e) => {
                  setAddress(e.target.value);
                  setError(null);
                }}
              />
            </label>
            {error !== null && (
              <p
                id="recipe-creator-error"
                className="field-error recipe-creator-error"
                role="alert"
              >
                {error}
              </p>
            )}
            {servers.length > 1 && (
              <label className="field-row" htmlFor="recipe-creator-server">
                <span className="field-row-label">Read it with</span>
                <select
                  id="recipe-creator-server"
                  value={server.server}
                  disabled={reading}
                  onChange={(e) => {
                    const next = servers.find((entry) => entry.server === e.target.value);
                    if (next !== undefined) setPicked(next.server);
                  }}
                >
                  {servers.map((entry) => (
                    <option key={entry.server} value={entry.server}>
                      {entry.server}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="recipe-creator-actions">
              <button type="submit" disabled={reading}>
                Get the recipe
              </button>
              {reading && (
                <button type="button" onClick={cancelReading}>
                  Cancel
                </button>
              )}
            </div>
            {reading && <p role="status">Reading the page… This can take half a minute.</p>}
            <small>
              {servers.length === 1
                ? `${server.server} reads the page`
                : "The server reads the page"}{" "}
              through justtherecipe.com, which is sent the address. You choose what happens to the
              recipe before it is added.
            </small>
          </form>
        )}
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
          start={found}
          onOpenRecipe={onOpenRecipe}
          onClose={() => setFound(null)}
        />
      )}
    </main>
  );
}
