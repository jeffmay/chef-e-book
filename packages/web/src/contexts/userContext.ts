import { createContext, useContext } from "react";
import type { LinkedServersStore } from "../hooks/useLinkedServers.ts";
import type { UserAccountStore } from "../hooks/useUserAccount.ts";
import type { UserRegistryEntry } from "../storage/userRegistry.ts";

/** The user using the device, their account, and what they can change about it. */
export type UserContextValue = UserAccountStore & {
  user: UserRegistryEntry;
  /** Leaves this user for the user picker (closing the open book). */
  switchUser: () => void;
  /** The servers the account links, kept in sync with it. */
  servers: LinkedServersStore;
};

export const UserContext = createContext<UserContextValue | null>(null);

/** The active user. Throws outside a signed-in shell, where there is none. */
export function useCurrentUser(): UserContextValue {
  const value = useContext(UserContext);
  if (value === null) throw new Error("useCurrentUser must be used inside a UserContext provider.");
  return value;
}

/** The active user, or `null` outside a signed-in shell (tests that render a page on its own). */
export function useOptionalCurrentUser(): UserContextValue | null {
  return useContext(UserContext);
}
