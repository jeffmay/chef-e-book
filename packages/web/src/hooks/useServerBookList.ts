import {
  fetchServerBook,
  RecipeBookId,
  ServerUrl,
  type BookRole,
  type UserId,
  type UserServerApi,
} from "@recipe-book/shared";
import { type } from "arktype";
import { useCallback, useEffect, useRef, useState } from "react";
import { userServerApi } from "../server/userServerClient.ts";
import { storeServerBook } from "../storage/bookDatabases.ts";

/** A book the user has a role on, on one of their servers. */
export type ServerBookEntry = {
  server: ServerUrl;
  book_id: RecipeBookId;
  name: string;
  role: BookRole;
};

export interface ServerBookListStore {
  /** The user's books on their servers that this device does not have, by name. */
  books: ServerBookEntry[];
  /** Servers that could not be asked (logged out, unreachable), with why. */
  problems: { server: ServerUrl; message: string }[];
  loading: boolean;
  refresh: () => void;
  /** Brings a book to this device, then lists and opens it. Returns why it could not, or `null`. */
  download: (entry: ServerBookEntry) => Promise<string | null>;
}

export type ServerBookListDeps = {
  apiFor: (server: ServerUrl, userId: UserId) => UserServerApi;
  store: (bookId: RecipeBookId, update: Uint8Array) => Promise<void>;
};

const BROWSER_DEPS: ServerBookListDeps = { apiFor: userServerApi, store: storeServerBook };

/**
 * After logging in to a server, the books the user has a role on there, minus those this device
 * already holds. `onAdded` lists and opens a book once its content is stored here.
 */
export function useServerBookList(
  userId: UserId,
  servers: readonly ServerUrl[] | undefined,
  localIds: ReadonlySet<string>,
  onAdded: (id: RecipeBookId, name: string) => void,
  deps: ServerBookListDeps = BROWSER_DEPS,
): ServerBookListStore {
  const depsRef = useRef(deps);
  const [all, setAll] = useState<ServerBookEntry[]>([]);
  const [problems, setProblems] = useState<{ server: ServerUrl; message: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [version, setVersion] = useState(0);
  const serversKey = (servers ?? []).join(" ");

  useEffect(() => {
    // Read through the key, so a new array holding the same servers does not fetch again.
    const list: ServerUrl[] = [];
    for (const part of serversKey === "" ? [] : serversKey.split(" ")) {
      const server = ServerUrl.type(part);
      if (!(server instanceof type.errors)) list.push(server);
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      const found: ServerBookEntry[] = [];
      const failed: { server: ServerUrl; message: string }[] = [];
      for (const server of list) {
        const reply = await depsRef.current.apiFor(server, userId).listBooks();
        if (!reply.ok) {
          failed.push({
            server,
            message:
              reply.status === 401
                ? "Log in to it on the Servers page to see your books there."
                : reply.error,
          });
          continue;
        }
        for (const book of reply.value.books) {
          const id = RecipeBookId.type(book.book_id);
          if (id instanceof type.errors) continue;
          found.push({ server, book_id: id, name: book.name ?? "Untitled book", role: book.role });
        }
      }
      if (cancelled) return;
      setAll(found);
      setProblems(failed);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [serversKey, userId, version]);

  const download = useCallback(
    async (entry: ServerBookEntry) => {
      const fetched = await fetchServerBook(
        depsRef.current.apiFor(entry.server, userId),
        entry.book_id,
      );
      if (!fetched.ok) return fetched.message;
      try {
        await depsRef.current.store(entry.book_id, fetched.update);
      } catch (e) {
        return `The book could not be stored here: ${e instanceof Error ? e.message : String(e)}`;
      }
      onAdded(entry.book_id, entry.name);
      return null;
    },
    [userId, onAdded],
  );

  // A book on two servers is listed once.
  const seen = new Set<string>();
  const books = all
    .filter((b) => !localIds.has(b.book_id) && !seen.has(b.book_id) && seen.add(b.book_id))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    books,
    problems,
    loading,
    refresh: () => setVersion((v) => v + 1),
    download,
  };
}
