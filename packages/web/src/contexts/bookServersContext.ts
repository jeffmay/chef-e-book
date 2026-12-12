import { createContext, useContext } from "react";
import type { BookServerSyncStore } from "../hooks/useBookServerSync.ts";

/** The open book's servers: sync status, roles and requests. */
export const BookServersContext = createContext<BookServerSyncStore | null>(null);

/** The open book's servers. Throws outside a book. */
export function useBookServers(): BookServerSyncStore {
  const value = useContext(BookServersContext);
  if (value === null) throw new Error("useBookServers must be used inside an open book.");
  return value;
}
