import { createContext, useContext } from "react";
import type { UserAccountStore } from "../hooks/useUserAccount.ts";
import type { UserRegistryEntry } from "../storage/userRegistry.ts";

/** The user using the device, their account, and what they can change about it. */
export type UserContextValue = UserAccountStore & {
  user: UserRegistryEntry;
  /** Leaves this user for the user picker (closing the open book). */
  switchUser: () => void;
};

export const UserContext = createContext<UserContextValue | null>(null);

/** The active user. Throws outside a signed-in shell, where there is none. */
export function useCurrentUser(): UserContextValue {
  const value = useContext(UserContext);
  if (value === null) throw new Error("useCurrentUser must be used inside a UserContext provider.");
  return value;
}
