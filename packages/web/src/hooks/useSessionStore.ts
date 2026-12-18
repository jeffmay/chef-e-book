import {
  type ItemState,
  type RecipeId,
  type RecipeVersionId,
  type Session,
  type SessionId,
  type SessionReview,
  completeSession,
  createSession,
  deleteSession,
  getItemStatesYmap,
  getSessionYmap,
  getSessions,
  rateSession,
  saveSessionReview,
  setSessionArchived,
  updateSessionItemState,
} from "@recipe-book/shared";
import { useEffect, useState } from "react";
import type { ReadonlyDeep } from "type-fest";
import { useBookDoc } from "../contexts/docContext.ts";
import { useSessionUserId } from "./useSessionUserId.ts";

export interface SessionStore {
  /** Every session in the book, whoever started it. */
  sessions: Session[];
  /** Starts a session for the user using the device. */
  start: (recipeId: RecipeId, versionId: RecipeVersionId) => Session;
  updateItemState: (
    sessionId: SessionId,
    itemId: string,
    patch: ReadonlyDeep<Partial<ItemState>>,
  ) => Session;
  complete: (sessionId: SessionId, allItemIds: readonly string[]) => Session;
  /** 1 to 5 stars; `undefined` clears the rating. */
  rate: (sessionId: SessionId, stars: number | undefined) => Session;
  setArchived: (sessionId: SessionId, archived: boolean) => Session;
  saveReview: (sessionId: SessionId, review: ReadonlyDeep<SessionReview>) => Session;
  remove: (sessionId: SessionId) => void;
}

export function useSessionStore(): SessionStore {
  const { doc, whenSynced } = useBookDoc();
  const userId = useSessionUserId();
  const [sessions, setSessions] = useState<Session[]>(() => getSessions(doc));

  useEffect(() => {
    const sessionsMap = getSessionYmap(doc);
    const itemStatesMap = getItemStatesYmap(doc);
    function update() {
      setSessions(getSessions(doc));
    }
    sessionsMap.observe(update);
    itemStatesMap.observe(update);
    whenSynced.then(() => setSessions(getSessions(doc)));
    return () => {
      sessionsMap.unobserve(update);
      itemStatesMap.unobserve(update);
    };
  }, [doc, whenSynced]);

  return {
    sessions,
    start: (recipeId, versionId) => createSession(doc, recipeId, versionId, userId),
    updateItemState: (sessionId, itemId, patch) =>
      updateSessionItemState(doc, sessionId, itemId, patch),
    complete: (sessionId, allItemIds) => completeSession(doc, sessionId, allItemIds),
    rate: (sessionId, stars) => rateSession(doc, sessionId, stars),
    setArchived: (sessionId, archived) => setSessionArchived(doc, sessionId, archived),
    saveReview: (sessionId, review) => saveSessionReview(doc, sessionId, review),
    remove: (sessionId) => deleteSession(doc, sessionId),
  };
}
