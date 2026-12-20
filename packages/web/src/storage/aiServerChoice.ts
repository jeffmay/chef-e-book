import { Companion, ServerUrl, type UserId } from "@recipe-book/shared";
import { type } from "arktype";
import type { ReadonlyDeep } from "type-fest";
import { readValidatedLocalStorage, writeLocalStorage } from "./safeLocalStorage.ts";

/**
 * Which linked server a user's AI requests go to on this device; `null` when they chose none. It is
 * device-local (every server still gets the account and the books), so it is not on the account.
 */
export const AiServerChoice = Companion(
  "AiServerChoice",
  type({ server: ServerUrl.type.or(type.null) }),
);
export type AiServerChoice = typeof AiServerChoice.type.infer;

/** One key per user, so users sharing a device do not overwrite each other. */
export const aiServerChoiceKey = (userId: UserId): string => `chefe_ai_server_${userId}`;

export function readAiServerChoice(userId: UserId): AiServerChoice | undefined {
  return readValidatedLocalStorage(aiServerChoiceKey(userId), AiServerChoice) ?? undefined;
}

export function writeAiServerChoice(userId: UserId, choice: ReadonlyDeep<AiServerChoice>): void {
  writeLocalStorage(aiServerChoiceKey(userId), JSON.stringify(choice));
}

/**
 * The server AI requests go to, of the `linked` ones: the chosen one, none when none was chosen on
 * purpose, and the first linked server before any choice or once the chosen one is unlinked.
 */
export function aiServerOf(
  choice: ReadonlyDeep<AiServerChoice> | undefined,
  linked: ReadonlyDeep<ServerUrl[]>,
): ServerUrl | undefined {
  if (choice === undefined) return linked[0];
  if (choice.server === null) return undefined;
  return linked.find((server) => server === choice.server) ?? linked[0];
}
