import { BookRole, Companion, getBookMeta, UserId } from "@recipe-book/shared";
import { type } from "arktype";
import { Router, type Request, type Response } from "express";
import * as Y from "yjs";
import type { AuthServices } from "../auth/services.ts";
import type { BookResult, BookService } from "../books/bookService.ts";
import { authOf, createAuthenticate } from "../middleware/requireUser.ts";
import { BookIdParam } from "./sync.ts";

const RequestBody = Companion("AccessRequestBody", type({ role: BookRole.type }));
const ApproveBody = Companion("ApproveBody", type({ "role?": BookRole.type }));
const RoleBody = Companion("RoleBody", type({ role: BookRole.type }));

function send<T>(res: Response, result: BookResult<{ value: T }>, status = 200): void {
  if (result.ok) res.status(status).json(result.value ?? {});
  else res.status(result.status).json({ error: result.reason });
}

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
export function createBooksRouter(
  auth: AuthServices,
  books: BookService,
  /** Which of these book users have Server AI here (with an admin database). */
  licensedOf?: (ids: readonly UserId[]) => Promise<ReadonlySet<UserId>>,
): Router {
  const router = Router();
  router.use(
    createAuthenticate(
      {
        ring: auth.ring,
        issuer: auth.issuer,
        allowedOrigins: auth.allowed_origins,
        now: auth.now,
      },
      true,
    ),
  );

  /** Reads and checks `:book_id`; answers 400 and returns `undefined` when it is not an id. */
  function bookIdOf(req: Request, res: Response): string | undefined {
    const id = BookIdParam(req.params["book_id"]);
    if (id instanceof type.errors) {
      res.status(400).json({ error: id.summary });
      return undefined;
    }
    return id;
  }

  async function describeUser(userId: UserId) {
    const account = await auth.users.loadAccount(userId);
    return {
      user_id: userId,
      name: account?.name ?? null,
      username: (await auth.users.reservedUsername(userId)) ?? null,
    };
  }

  router.get("/", async (req: Request, res: Response) => {
    const mine = await books.booksOf(authOf(req).user_id);
    const listed = [];
    for (const { book_id, role } of mine) {
      const state = await books.loadState(book_id);
      const doc = new Y.Doc();
      if (state !== null) Y.applyUpdate(doc, state);
      listed.push({ book_id, role, name: getBookMeta(doc)?.name ?? null });
    }
    res.json({ books: listed });
  });

  router.get("/:book_id/owners", async (req: Request, res: Response) => {
    const bookId = bookIdOf(req, res);
    if (bookId === undefined) return;
    const access = await books.accessOf(bookId);
    if (access === undefined) {
      res.status(404).json({ error: "This book is not on this server." });
      return;
    }
    const owners = [];
    for (const [userId, member] of Object.entries(access.members)) {
      if (member.role === "owner") owners.push(await describeUser(UserId.type.assert(userId)));
    }
    res.json({ owners });
  });

  router.get("/:book_id/access", async (req: Request, res: Response) => {
    const bookId = bookIdOf(req, res);
    if (bookId === undefined) return;
    const access = await books.accessOf(bookId);
    if (access === undefined || access.members[authOf(req).user_id] === undefined) {
      res.status(404).json({ error: "You are not a member of this book here." });
      return;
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
    res.json({ members, requests: Object.values(access.requests) });
  });

  router.post("/:book_id/requests", async (req: Request, res: Response) => {
    const bookId = bookIdOf(req, res);
    if (bookId === undefined) return;
    const body = RequestBody.type(req.body);
    if (body instanceof type.errors) {
      res.status(400).json({ error: body.summary });
      return;
    }
    const { user_id } = authOf(req);
    const account = await auth.users.loadAccount(user_id);
    const name = account?.name ?? (await auth.users.reservedUsername(user_id)) ?? user_id;
    send(res, await books.requestAccess(bookId, user_id, name, body.role), 201);
  });

  router.post("/:book_id/requests/:request_id/approve", async (req: Request, res: Response) => {
    const bookId = bookIdOf(req, res);
    if (bookId === undefined) return;
    const body = ApproveBody.type(req.body ?? {});
    if (body instanceof type.errors) {
      res.status(400).json({ error: body.summary });
      return;
    }
    send(
      res,
      await books.approve(bookId, authOf(req).user_id, String(req.params["request_id"]), body.role),
    );
  });

  router.delete("/:book_id/requests/:request_id", async (req: Request, res: Response) => {
    const bookId = bookIdOf(req, res);
    if (bookId === undefined) return;
    send(res, await books.decline(bookId, authOf(req).user_id, String(req.params["request_id"])));
  });

  router.put("/:book_id/members/:user_id", async (req: Request, res: Response) => {
    const bookId = bookIdOf(req, res);
    if (bookId === undefined) return;
    const body = RoleBody.type(req.body);
    const member = UserId.type(req.params["user_id"]);
    if (body instanceof type.errors || member instanceof type.errors) {
      res.status(400).json({ error: "Give a role for a user id." });
      return;
    }
    send(res, await books.setRole(bookId, authOf(req).user_id, member, body.role));
  });

  router.delete("/:book_id/members/:user_id", async (req: Request, res: Response) => {
    const bookId = bookIdOf(req, res);
    if (bookId === undefined) return;
    const member = UserId.type(req.params["user_id"]);
    if (member instanceof type.errors) {
      res.status(400).json({ error: member.summary });
      return;
    }
    send(res, await books.removeMember(bookId, authOf(req).user_id, member));
  });

  return router;
}
