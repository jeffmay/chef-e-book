import { BookRole, Companion, getBookMeta, UserId } from "@recipe-book/shared";
import { type } from "arktype";
import { Hono, type Context } from "hono";
import * as Y from "yjs";
import type { BookResult, BookService } from "../books/bookService.ts";
import { errorStatus } from "../http/errorStatus.ts";
import { readBody } from "../http/readBody.ts";
import {
  authOf,
  authOptionsOf,
  createAuthenticate,
  type AuthEnv,
} from "../middleware/requireUser.ts";
import { BookIdParam, type SyncAuth } from "./sync.ts";

const RequestBody = Companion("AccessRequestBody", type({ role: BookRole.type }));
const ApproveBody = Companion("ApproveBody", type({ "role?": BookRole.type }));
const RoleBody = Companion("RoleBody", type({ role: BookRole.type }));

function send<T>(c: Context, result: BookResult<{ value: T }>, status: 200 | 201 = 200): Response {
  if (result.ok) return c.json(result.value ?? {}, status);
  return c.json({ error: result.reason }, errorStatus(result.status));
}

/**
 * What the books routes need from the auth services: the token check and, to name people, the
 * account and username readers. Narrow so the edge can build it without the passkey, OAuth and admin
 * services; a full `AuthServices` qualifies.
 */
export type BooksAuth = Pick<
  SyncAuth,
  "ring" | "reload_ring" | "issuer" | "allowed_origins" | "now"
> & {
  users: {
    loadAccount(userId: UserId): Promise<{ name?: string } | undefined>;
    reservedUsername(userId: UserId): Promise<string | undefined>;
  };
};

/**
 * Who may use a book on this server (all require a token):
 * - `GET /books` — the books the user has a role on, with the role and the book's name.
 * - `GET /books/:book_id/owners` — the owners' names, for any logged-in user (a device member who
 *   sees a book stored on the device can see who to ask).
 * - `GET /books/:book_id/access` — members and requests, for members. With licenses, each member
 *   says whether they have Server AI here (`licensed`).
 * - `POST /books/:book_id/requests` `{ role }` — ask for a role.
 * - `POST /books/:book_id/requests/:request_id/approve` `{ role? }` — an owner approves.
 * - `DELETE /books/:book_id/requests/:request_id` — an owner declines, or the requester withdraws.
 * - `PUT /books/:book_id/members/:user_id` `{ role }` — an owner changes a role.
 * - `DELETE /books/:book_id/members/:user_id` — an owner removes a member, or a member leaves.
 */
export function createBooksRoutes(
  auth: BooksAuth,
  books: BookService,
  /** Which of these book users have Server AI here (with an admin database). */
  licensedOf?: (ids: readonly UserId[]) => Promise<ReadonlySet<UserId>>,
): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.use(createAuthenticate(authOptionsOf(auth), true));

  /** Reads and checks `:book_id`: the id, or the 400 to answer with when it is not one. */
  function bookIdOf(c: Context): { id: string } | { refusal: Response } {
    const id = BookIdParam(c.req.param("book_id"));
    if (id instanceof type.errors) return { refusal: c.json({ error: id.summary }, 400) };
    return { id };
  }

  async function describeUser(userId: UserId) {
    const account = await auth.users.loadAccount(userId);
    return {
      user_id: userId,
      name: account?.name ?? null,
      username: (await auth.users.reservedUsername(userId)) ?? null,
    };
  }

  routes.get("/", async (c) => {
    const mine = await books.booksOf(authOf(c).user_id);
    const listed = [];
    for (const { book_id, role } of mine) {
      const state = await books.loadState(book_id);
      const doc = new Y.Doc();
      if (state !== null) Y.applyUpdate(doc, state);
      listed.push({ book_id, role, name: getBookMeta(doc)?.name ?? null });
    }
    return c.json({ books: listed });
  });

  routes.get("/:book_id/owners", async (c) => {
    const book = bookIdOf(c);
    if ("refusal" in book) return book.refusal;
    const access = await books.accessOf(book.id);
    if (access === undefined) return c.json({ error: "This book is not on this server." }, 404);
    const owners = [];
    for (const [userId, member] of Object.entries(access.members)) {
      if (member.role === "owner") owners.push(await describeUser(UserId.type.assert(userId)));
    }
    return c.json({ owners });
  });

  routes.get("/:book_id/access", async (c) => {
    const book = bookIdOf(c);
    if ("refusal" in book) return book.refusal;
    const access = await books.accessOf(book.id);
    if (access === undefined || access.members[authOf(c).user_id] === undefined) {
      return c.json({ error: "You are not a member of this book here." }, 404);
    }
    const ids = Object.keys(access.members).map((userId) => UserId.type.assert(userId));
    const licensed = licensedOf === undefined ? undefined : await licensedOf(ids);
    const members = [];
    for (const userId of ids) {
      const member = access.members[userId];
      if (member === undefined) continue;
      members.push({
        ...(await describeUser(userId)),
        ...member,
        ...(licensed !== undefined && { licensed: licensed.has(userId) }),
      });
    }
    return c.json({ members, requests: Object.values(access.requests) });
  });

  routes.post("/:book_id/requests", async (c) => {
    const book = bookIdOf(c);
    if ("refusal" in book) return book.refusal;
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = RequestBody.type(read.body);
    if (body instanceof type.errors) return c.json({ error: body.summary }, 400);
    const { user_id } = authOf(c);
    const account = await auth.users.loadAccount(user_id);
    const name = account?.name ?? (await auth.users.reservedUsername(user_id)) ?? user_id;
    return send(c, await books.requestAccess(book.id, user_id, name, body.role), 201);
  });

  routes.post("/:book_id/requests/:request_id/approve", async (c) => {
    const book = bookIdOf(c);
    if ("refusal" in book) return book.refusal;
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = ApproveBody.type(read.body ?? {});
    if (body instanceof type.errors) return c.json({ error: body.summary }, 400);
    return send(
      c,
      await books.approve(book.id, authOf(c).user_id, c.req.param("request_id"), body.role),
    );
  });

  routes.delete("/:book_id/requests/:request_id", async (c) => {
    const book = bookIdOf(c);
    if ("refusal" in book) return book.refusal;
    return send(c, await books.decline(book.id, authOf(c).user_id, c.req.param("request_id")));
  });

  routes.put("/:book_id/members/:user_id", async (c) => {
    const book = bookIdOf(c);
    if ("refusal" in book) return book.refusal;
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = RoleBody.type(read.body);
    const member = UserId.type(c.req.param("user_id"));
    if (body instanceof type.errors || member instanceof type.errors) {
      return c.json({ error: "Give a role for a user id." }, 400);
    }
    return send(c, await books.setRole(book.id, authOf(c).user_id, member, body.role));
  });

  routes.delete("/:book_id/members/:user_id", async (c) => {
    const book = bookIdOf(c);
    if ("refusal" in book) return book.refusal;
    const member = UserId.type(c.req.param("user_id"));
    if (member instanceof type.errors) return c.json({ error: member.summary }, 400);
    return send(c, await books.removeMember(book.id, authOf(c).user_id, member));
  });

  return routes;
}
