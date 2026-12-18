import type { UserId } from "@recipe-book/shared";
import { useOptionalCurrentUser } from "../contexts/userContext.ts";

/** The user whose sessions these are: the one using the device, or none outside a signed-in shell. */
export function useSessionUserId(): UserId | undefined {
  return useOptionalCurrentUser()?.user.id;
}
