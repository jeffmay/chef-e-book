import {
  type ApiResult,
  buildWebRecipeExport,
  type ExtractRecipeResponse,
  parseRecipeUrl,
  type RecipeBookExport,
  type ServerUrl,
  webRecipeSource,
} from "@recipe-book/shared";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import type { ReadonlyDeep } from "type-fest";
import { useOptionalCurrentUser } from "../../contexts/userContext.ts";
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
 * Asks for a web page's address and has one of the user's linked servers read the recipe on it. The
 * recipe is handed over as the page has it (`buildWebRecipeExport`); no AI is involved. Unmounting
 * ends a request under way.
 */
export function WebRecipeForm({ address, onAddressChange, onFound }: WebRecipeFormProps) {
  const uid = useId();
  const linked = useOptionalCurrentUser()?.servers;
  const servers = linked?.servers ?? [];
  const [picked, setPicked] = useState<ServerUrl | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  // The one picked may have been unlinked since
  const server =
    servers.find((entry) => entry.server === picked) ??
    servers.find((entry) => entry.status.state !== "logged_out") ??
    servers[0];

  if (linked === undefined || server === undefined) {
    return (
      <p>
        One of your servers reads the page. <Link to="/profile">Link a server</Link> on your profile
        first.
      </p>
    );
  }
  const reader = server.server;
  const api = linked.apiFor;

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
    const result = await api(reader).extractRecipe({ url }, controller.signal);
    if (controller.signal.aborted) return;
    setReading(false);
    if (!result.ok) {
      setError(failureText(reader, result));
      return;
    }
    const { recipe } = result.value;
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
      {servers.length > 1 && (
        <label className="field-row" htmlFor={`${uid}-server`}>
          <span className="field-row-label">Read it with</span>
          <select
            id={`${uid}-server`}
            value={reader}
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
        {servers.length === 1 ? `${reader} reads the page` : "The server reads the page"} through
        justtherecipe.com, which is sent the address. You choose what happens to the recipe before
        it is added.
      </small>
    </form>
  );
}
