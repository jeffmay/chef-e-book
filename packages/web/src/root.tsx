import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Links, Meta, Outlet, Scripts, ScrollRestoration, useNavigate } from "react-router";
import type { ReadonlyDeep } from "type-fest";
import "primereact/resources/themes/lara-light-indigo/theme.css";
import "primereact/resources/primereact.css";
import "primeicons/primeicons.css";
import "./styles/global.css";
import { type BookRegistryEntry } from "./storage/bookRegistry.ts";
import { useBookRegistry } from "./hooks/useBookRegistry.ts";
import { useSyncBookName } from "./hooks/useSyncBookName.ts";
import { writeBookName } from "./storage/bookDatabases.ts";
import { useBookDoc } from "./hooks/useYjsDoc.ts";
import { useEnsureBookMeta } from "./hooks/useEnsureBookMeta.ts";
import { useSeedDefaultKitchenware } from "./hooks/useSeedDefaultKitchenware.ts";
import { useRekeyBookNames } from "./hooks/useRekeyBookNames.ts";
import { BookDocContext } from "./contexts/docContext.ts";
import { BookUndoContext } from "./contexts/undoContext.ts";
import { useBookUndoManager } from "./hooks/useBookUndoManager.ts";
import { useUndoShortcuts } from "./hooks/useUndoShortcuts.ts";
import { NavMenu } from "./components/NavMenu.tsx";
import { SelectBookPage } from "./pages/SelectBookPage.tsx";
import { SelectUserPage } from "./pages/SelectUserPage.tsx";
import { UserMenu } from "./components/UserMenu.tsx";
import { UserContext, useCurrentUser, type UserContextValue } from "./contexts/userContext.ts";
import { useDeviceUsers, type DeviceUsersStore } from "./hooks/useDeviceUsers.ts";
import { SERVER_URL } from "./config.ts";
import type { ServersState } from "./routes/serversState.ts";
import { BookServersContext } from "./contexts/bookServersContext.ts";
import { useBookServerSync } from "./hooks/useBookServerSync.ts";
import { useServerBookList } from "./hooks/useServerBookList.ts";
import { useLinkedServers } from "./hooks/useLinkedServers.ts";
import { useUserAccount } from "./hooks/useUserAccount.ts";
import type { UserRegistryEntry } from "./storage/userRegistry.ts";
import { setBookName, type RecipeBookId, type UserAccount } from "@recipe-book/shared";

export type RootContext = ReadonlyDeep<{
  bookId: RecipeBookId;
  /** The open book's display name. */
  bookName: string;
  onRename: (name: string) => void;
  /** Deletes the open book from this device and returns to the book picker. */
  onDelete: () => void;
}>;

export function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Recipe Book</title>
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

type AuthenticatedShellProps = ReadonlyDeep<{
  book: BookRegistryEntry;
  /** Every book on this device, for the menu's "Switch Books" list. */
  books: BookRegistryEntry[];
  /** Leaves this book for the book picker. */
  onSwitchBook: () => void;
  /** Opens another book on this device directly. */
  onOpenBook: (id: RecipeBookId) => void;
  /** The book's own document renamed it (here, on another device, or by an undo). */
  onBookNameChange: (id: RecipeBookId, name: string) => void;
  /** Deletes the open book from this device, returning to the book picker. */
  onDeleteBook: (id: RecipeBookId) => void;
}>;

/**
 * The open book: its document, undo history, book sync and the page around the routes. Not
 * exported, and drawn only by `BookFlow` inside `UserSession`, because it needs the active user
 * (`useCurrentUser`, which throws outside a `UserContext`): book sync acts for that user, and the
 * header's user menu switches away from them.
 */
function AuthenticatedShell({
  book,
  books,
  onSwitchBook,
  onOpenBook,
  onBookNameChange,
  onDeleteBook,
}: AuthenticatedShellProps) {
  const bookDoc = useBookDoc(book.id);
  // Seeding and re-keying record a flag in book_meta, so they wait for it to exist.
  const metaReady = useEnsureBookMeta(bookDoc, book);
  useSeedDefaultKitchenware(bookDoc, metaReady);
  useRekeyBookNames(bookDoc, metaReady);
  useSyncBookName(bookDoc, book, onBookNameChange);
  // One history for the whole book; it lives here so it survives page navigation.
  const bookUndo = useBookUndoManager(bookDoc.doc);
  useUndoShortcuts(bookUndo);
  const navigate = useNavigate();
  const { user, account, switchUser, servers } = useCurrentUser();
  const bookServers = useBookServerSync(
    bookDoc.doc,
    bookDoc.whenSynced,
    book.id,
    user.id,
    account?.servers,
  );

  // Renaming writes the book's own document, which keeps the book's id; the registry's cached name
  // follows through `useSyncBookName`.
  const { doc } = bookDoc;
  const onRename = useCallback((name: string) => setBookName(doc, name), [doc]);
  const bookId = book.id;
  const onDelete = useCallback(() => onDeleteBook(bookId), [onDeleteBook, bookId]);
  const outletContext = useMemo(
    () => ({ bookId, bookName: book.name, onRename, onDelete }) satisfies RootContext,
    [bookId, book.name, onRename, onDelete],
  );

  return (
    <BookDocContext.Provider value={bookDoc}>
      <BookServersContext.Provider value={bookServers}>
        <BookUndoContext.Provider value={bookUndo}>
          <div className="app">
            <header className="top-nav">
              <div className="history-buttons">
                <button
                  className="undo-btn"
                  aria-label="Undo"
                  onClick={bookUndo.undo}
                  disabled={!bookUndo.canUndo}
                >
                  {bookUndo.canUndo ? "↩ Undo" : "✕ Undo"}
                </button>
                <button
                  className="undo-btn redo-btn"
                  aria-label="Redo"
                  onClick={bookUndo.redo}
                  disabled={!bookUndo.canRedo}
                >
                  {bookUndo.canRedo ? "↪ Redo" : "✕ Redo"}
                </button>
              </div>
              <h1 className="book-name">{book.name}</h1>
              <div className="nav-right">
                <NavMenu
                  books={books}
                  activeBookId={book.id}
                  onSwitchBook={onSwitchBook}
                  onOpenBook={onOpenBook}
                  pendingRequests={bookServers.pendingRequests}
                />
                <UserMenu
                  userName={user.name}
                  licensed={servers.licensed ?? user.licensed === true}
                  onProfile={() => void navigate("/profile")}
                  onSwitchUser={switchUser}
                  servers={{
                    servers: servers.servers,
                    aiServer: servers.aiServer,
                    onOpen: () => void navigate("/servers"),
                    onConnectNew: () =>
                      void navigate("/servers", {
                        state: { linkServer: true } satisfies ServersState,
                      }),
                    onUseForAi: servers.setAiServer,
                    onConnect: servers.connect,
                  }}
                  serversRequests={servers.menuRequests}
                  onClose={servers.clearErrors}
                />
              </div>
            </header>
            <Outlet context={outletContext} />
          </div>
        </BookUndoContext.Provider>
      </BookServersContext.Provider>
    </BookDocContext.Provider>
  );
}

/**
 * Who is using the device comes first: until someone has chosen (or added) a user, the user picker
 * shows. Books are shared by everyone on the device, so the book flow below is the same for all.
 */
export default function Root() {
  const deviceUsers = useDeviceUsers();
  const { activeUser, users, unlockUser, createUser, joinUser } = deviceUsers;

  if (activeUser === null) {
    return (
      <SelectUserPage
        users={users}
        onUnlock={(id, password, signal) => unlockUser(id, password, signal)}
        onCreate={async ({ name, shortPassword }, signal) => {
          await createUser({
            name,
            ...(shortPassword !== undefined && { shortPassword }),
            passwordOptions: { signal },
          });
        }}
        onJoin={joinUser}
        defaultServerAddress={SERVER_URL ?? ""}
      />
    );
  }
  return <UserSession key={activeUser.id} user={activeUser} deviceUsers={deviceUsers} />;
}

type UserSessionProps = ReadonlyDeep<{
  user: UserRegistryEntry;
  deviceUsers: DeviceUsersStore;
}>;

/** One user's session on the device: their account, and the books. */
function UserSession({ user, deviceUsers }: UserSessionProps) {
  const { signOut, updateUserCache } = deviceUsers;
  const userId = user.id;
  const onAccountChange = useCallback(
    (account: UserAccount) =>
      updateUserCache(userId, {
        name: account.name,
        has_short_password: account.short_password_hash !== undefined,
      }),
    [updateUserCache, userId],
  );
  const userAccount = useUserAccount(user, onAccountChange);
  const servers = useLinkedServers(
    userAccount.doc,
    userId,
    userAccount.account,
    userAccount.deviceOnAccount,
  );
  // The user picker shows who has Server AI, so remember it once the servers have said
  const { licensed } = servers;
  useEffect(() => {
    if (licensed !== undefined) updateUserCache(userId, { licensed });
  }, [licensed, updateUserCache, userId]);
  const { books, activeBook, createBook, addBook, openBook, closeBook, renameBook, deleteBook } =
    useBookRegistry();
  const navigate = useNavigate();

  // The next user starts at the book picker, not inside the book this one had open.
  const switchUser = useCallback(() => {
    // Commit the close before signing out: signing out unmounts this session, and a state update
    // still queued on an unmounting component is dropped (with the registry write it carries).
    flushSync(closeBook);
    signOut();
    void navigate("/");
  }, [closeBook, signOut, navigate]);
  const userContext = useMemo(
    (): UserContextValue => ({ ...userAccount, user: { ...user }, switchUser, servers }),
    [userAccount, user, switchUser, servers],
  );

  return (
    <UserContext.Provider value={userContext}>
      <BookFlow
        user={user}
        switchUser={switchUser}
        books={books}
        activeBook={activeBook}
        createBook={createBook}
        addBook={addBook}
        openBook={openBook}
        closeBook={closeBook}
        renameBook={renameBook}
        deleteBook={deleteBook}
      />
    </UserContext.Provider>
  );
}

type BookFlowProps = ReadonlyDeep<{
  user: UserRegistryEntry;
  switchUser: () => void;
}> &
  Pick<
    ReturnType<typeof useBookRegistry>,
    | "books"
    | "activeBook"
    | "createBook"
    | "addBook"
    | "openBook"
    | "closeBook"
    | "renameBook"
    | "deleteBook"
  >;

/** The book picker, or the open book. */
function BookFlow({
  user,
  switchUser,
  books,
  activeBook,
  createBook,
  addBook,
  openBook,
  closeBook,
  renameBook,
  deleteBook,
}: BookFlowProps) {
  const navigate = useNavigate();
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const { account } = useCurrentUser();
  const localIds = useMemo(() => new Set<string>(books.map((b) => b.id)), [books]);
  const serverBooks = useServerBookList(user.id, account?.servers, localIds, addBook);
  // The open book's database is held open by this tab, so its data cannot be deleted until the
  // book has closed. The id waits here until the picker is showing, then the effect deletes it.
  const pendingDeleteId = useRef<RecipeBookId | null>(null);

  useEffect(() => {
    const id = pendingDeleteId.current;
    if (id === null || activeBook !== null) return;
    pendingDeleteId.current = null;
    deleteBook(id).catch((e: unknown) => {
      // The book stays listed, so the delete can be tried again from the picker.
      setDeleteError(`Could not delete the book: ${e instanceof Error ? e.message : String(e)}`);
    });
  }, [activeBook, deleteBook]);

  const deleteOpenBook = useCallback(
    (id: RecipeBookId) => {
      setDeleteError(null);
      pendingDeleteId.current = id;
      closeBook();
      // Leave the deleted book's settings URL, so the next book opened does not land on it.
      void navigate("/");
    },
    [closeBook, navigate],
  );

  if (activeBook === null) {
    return (
      <SelectBookPage
        books={books}
        error={deleteError}
        onOpen={(id) => {
          setDeleteError(null);
          openBook(id);
        }}
        onCreate={(name) => {
          setDeleteError(null);
          createBook(name);
        }}
        onRename={async (id, name) => {
          // The book's own document leads; the registry caches its name.
          await writeBookName(id, name);
          renameBook(id, name);
        }}
        onDelete={deleteBook}
        user={{ name: user.name, onSwitch: switchUser }}
        serverBooks={{
          books: serverBooks.books,
          problems: serverBooks.problems,
          loading: serverBooks.loading,
          onGet: serverBooks.download,
        }}
      />
    );
  }

  return (
    <AuthenticatedShell
      key={activeBook.id}
      book={activeBook}
      books={books}
      onSwitchBook={closeBook}
      onOpenBook={openBook}
      onBookNameChange={renameBook}
      onDeleteBook={deleteOpenBook}
    />
  );
}
