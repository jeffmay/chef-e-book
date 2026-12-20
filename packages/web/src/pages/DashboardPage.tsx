import type { Recipe, RecipeVersion, Session, SessionId } from "@recipe-book/shared";
import {
  RecipeVersionId,
  computeTopIngredients,
  isActiveSession,
  isCompletedSession,
  isSessionOf,
  randomId,
} from "@recipe-book/shared";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Modal } from "../components/modal/Modal.tsx";
import { ActiveSessionCard } from "../components/session_history/ActiveSessionCard.tsx";
import { SaveSessionDialog } from "../components/session_history/SaveSessionDialog.tsx";
import { SessionCard } from "../components/session_history/SessionCard.tsx";
import { useBookSettings } from "../hooks/useBookSettingsStore.ts";
import { useRecipeStore } from "../hooks/useRecipeStore.ts";
import { useSessionStore } from "../hooks/useSessionStore.ts";
import { useSessionUserId } from "../hooks/useSessionUserId.ts";
import { defaultSessionReview, reviewedContent } from "../utils/sessionReview.ts";
import "./DashboardPage.css";

/** How many entries each list shows before "Show more", and how many more that adds. */
export const HISTORY_PAGE_SIZE = 10;

type CompletedSession = Session & { status: "completed"; completed_at: number };

/** The one dialog open over the history. */
type OpenDialog = Readonly<{ kind: "version" | "recipe" | "delete"; sessionId: SessionId }>;

/**
 * The user's sessions in progress, their completed sessions (newest first), and the recipes
 * updated lately.
 */
export function DashboardPage() {
  const navigate = useNavigate();
  const { sessions: allSessions, rate, setArchived, remove } = useSessionStore();
  const userId = useSessionUserId();
  const { recipes, save, create } = useRecipeStore();
  const { secondsPerIngredient } = useBookSettings();
  const [showArchived, setShowArchived] = useState(false);
  const [activeLimit, setActiveLimit] = useState(HISTORY_PAGE_SIZE);
  const [sessionLimit, setSessionLimit] = useState(HISTORY_PAGE_SIZE);
  const [recipeLimit, setRecipeLimit] = useState(HISTORY_PAGE_SIZE);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);

  // Only the user's own sessions; the book may be shared, and so may the device.
  const sessions = allSessions.filter((session) => isSessionOf(session, userId));

  // The store lists sessions most recently started first. One whose recipe or version has been
  // deleted cannot be resumed, so it is left out.
  const active = sessions.filter(isActiveSession).flatMap((session) => {
    const { recipe, version } = find(session);
    return recipe !== undefined && version !== undefined ? [{ session, recipe, version }] : [];
  });
  const completed = sessions
    .filter(isCompletedSession)
    .sort((a, b) => b.completed_at - a.completed_at);
  const archivedCount = completed.filter((s) => s.archived_at !== undefined).length;
  const listed = showArchived ? completed : completed.filter((s) => s.archived_at === undefined);

  function find(session: Session): { recipe?: Recipe; version?: RecipeVersion } {
    const recipe = recipes.find((r) => r.id === session.recipe_id);
    const version = recipe?.versions.find((v) => v.id === session.recipe_version_id);
    return {
      ...(recipe !== undefined && { recipe }),
      ...(version !== undefined && { version }),
    };
  }

  /** What saving a session writes, from the completion page's review or else the version. */
  function content(session: CompletedSession, version: RecipeVersion | undefined) {
    const review =
      session.review ??
      (version !== undefined
        ? defaultSessionReview(session, version, secondsPerIngredient)
        : undefined);
    return review !== undefined ? reviewedContent(review) : undefined;
  }

  function saveVersion(session: CompletedSession, description: string) {
    const { recipe, version } = find(session);
    const saved = content(session, version);
    if (recipe === undefined || saved === undefined) return;
    save(recipe.id, {
      title: recipe.title,
      ...(recipe.subtitle !== undefined && { subtitle: recipe.subtitle }),
      ...(recipe.source_url !== undefined && { source_url: recipe.source_url }),
      ...(recipe.parent_folder_id !== undefined && { parent_folder_id: recipe.parent_folder_id }),
      version: {
        ...saved,
        id: randomId(RecipeVersionId),
        recipe_id: recipe.id,
        description,
        ingredients: computeTopIngredients(saved.sections),
        created_at: Date.now(),
      },
      create_new_version: true,
    });
    void navigate(`/recipes/${recipe.id}`);
  }

  function saveRecipe(session: CompletedSession, title: string) {
    const { recipe, version } = find(session);
    const saved = content(session, version);
    if (recipe === undefined || saved === undefined) return;
    const created = create({
      title,
      ...(recipe.parent_folder_id !== undefined && { parent_folder_id: recipe.parent_folder_id }),
      ...saved,
    });
    void navigate(`/recipes/${created.id}`);
  }

  const dialogSession = sessions.find((s) => s.id === dialog?.sessionId);
  const dialogRecipe = dialogSession !== undefined ? find(dialogSession).recipe : undefined;
  // Only a completed session can be saved from.
  const savingSession = completed.find((s) => s.id === dialog?.sessionId);

  return (
    <main className="page-content dashboard-page" aria-label="Dashboard">
      <section className="dashboard-section" aria-label="Sessions in progress">
        <div className="dashboard-section-header">
          <h2 className="dashboard-section-title">In progress</h2>
        </div>
        {active.length === 0 ? (
          <p>No sessions in progress.</p>
        ) : (
          <ul className="dashboard-list">
            {active.slice(0, activeLimit).map((entry) => (
              <li key={entry.session.id}>
                <ActiveSessionCard
                  {...entry}
                  secondsPerIngredient={secondsPerIngredient}
                  onDelete={() => setDialog({ kind: "delete", sessionId: entry.session.id })}
                />
              </li>
            ))}
          </ul>
        )}
        {active.length > activeLimit && (
          <button
            type="button"
            className="dashboard-more"
            onClick={() => setActiveLimit((limit) => limit + HISTORY_PAGE_SIZE)}
          >
            Show more in progress
          </button>
        )}
      </section>

      <section className="dashboard-section" aria-label="Completed sessions">
        <div className="dashboard-section-header">
          <h2 className="dashboard-section-title">Completed sessions</h2>
          {archivedCount > 0 && (
            <button type="button" onClick={() => setShowArchived((shown) => !shown)}>
              {showArchived ? "Hide archived" : `Show archived (${archivedCount})`}
            </button>
          )}
        </div>
        {listed.length === 0 ? (
          <p>No completed sessions to show.</p>
        ) : (
          <ul className="dashboard-list">
            {listed.slice(0, sessionLimit).map((session) => (
              <li key={session.id}>
                <SessionCard
                  session={session}
                  {...find(session)}
                  onRate={(stars) => rate(session.id, stars)}
                  onArchivedChange={(archived) => setArchived(session.id, archived)}
                  onSaveVersion={() => setDialog({ kind: "version", sessionId: session.id })}
                  onSaveRecipe={() => setDialog({ kind: "recipe", sessionId: session.id })}
                  onDelete={() => setDialog({ kind: "delete", sessionId: session.id })}
                />
              </li>
            ))}
          </ul>
        )}
        {listed.length > sessionLimit && (
          <button
            type="button"
            className="dashboard-more"
            onClick={() => setSessionLimit((limit) => limit + HISTORY_PAGE_SIZE)}
          >
            Show more sessions
          </button>
        )}
      </section>

      <section className="dashboard-section" aria-label="Updated recipes">
        <div className="dashboard-section-header">
          <h2 className="dashboard-section-title">Recently updated recipes</h2>
          <button type="button" onClick={() => navigate("/recipes/new")} aria-label="New Recipe">
            ➕ Recipe
          </button>
        </div>
        {recipes.length === 0 ? (
          <p>No recipes yet.</p>
        ) : (
          <ul className="dashboard-list">
            {/* The store lists recipes most recently updated first. */}
            {recipes.slice(0, recipeLimit).map((recipe) => (
              <li key={recipe.id}>
                <Link className="dashboard-recipe" to={`/recipes/${recipe.id}`}>
                  <span className="dashboard-recipe-title">{recipe.title}</span>
                  <span>{new Date(recipe.updated_at).toLocaleDateString()}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {recipes.length > recipeLimit && (
          <button
            type="button"
            className="dashboard-more"
            onClick={() => setRecipeLimit((limit) => limit + HISTORY_PAGE_SIZE)}
          >
            Show more recipes
          </button>
        )}
      </section>

      {dialog?.kind === "version" && savingSession !== undefined && (
        <SaveSessionDialog
          title="Save as a new version"
          fieldLabel="Version summary"
          initialValue=""
          validate={(value) =>
            value.trim() === "" ? "A version summary is required to create a new version" : null
          }
          onSave={(value) => saveVersion(savingSession, value)}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "recipe" && savingSession !== undefined && dialogRecipe !== undefined && (
        <SaveSessionDialog
          title="Save as a new recipe"
          fieldLabel="New recipe name"
          initialValue={dialogRecipe.title}
          validate={(value) => {
            if (value.trim() === "") return "A recipe name is required";
            return value.trim() === dialogRecipe.title.trim()
              ? "Choose a name different from the current recipe"
              : null;
          }}
          onSave={(value) => saveRecipe(savingSession, value)}
          onCancel={() => setDialog(null)}
        />
      )}
      {dialog?.kind === "delete" && dialogSession !== undefined && (
        <Modal
          title="Delete this session?"
          buttons={{
            cancel: { text: "↩ Cancel", dangerous: false, onClick: () => setDialog(null) },
            delete: {
              text: "✔︎ Delete",
              dangerous: true,
              onClick: () => {
                remove(dialogSession.id);
                setDialog(null);
              },
            },
          }}
          onEnterClickId="cancel"
          onClose={() => {
            setDialog(null);
            return true;
          }}
        >
          <p>
            The session of {dialogRecipe?.title ?? "a deleted recipe"}, with its{" "}
            {isActiveSession(dialogSession) ? "checked items" : "rating and checked items"}, will be
            deleted. Undo cannot bring it back. The recipe is not changed.
          </p>
        </Modal>
      )}
    </main>
  );
}
