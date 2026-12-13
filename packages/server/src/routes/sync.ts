import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { Router, type Request, type Response } from "express";
import type { AuthServices } from "../auth/services.ts";
import type { BookService } from "../books/bookService.ts";
import { authOf, createAuthenticate } from "../middleware/requireUser.ts";

export const BookIdParam = type("string > 0").narrow(
  (id, ctx) => /^[A-Za-z0-9_-]{1,128}$/.test(id) || ctx.mustBe("an id of letters, digits, _ or -"),
);

const SyncRequestBody = Companion(
  "SyncRequestBody",
  type({
    book_id: BookIdParam,
    "update?": "string.base64",
  }),
);

/**
 * `POST /sync` — body `{ book_id, update? }`; requires a token. Applies the update the user's role
 * allows (see `BookService.sync`) and returns `{ update, role }`, the server's whole copy of the
 * book and the user's role on it. 403 when the user has no role or a viewer's update would change
 * the book.
 */
export function createSyncRouter(auth: AuthServices, books: BookService): Router {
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

  router.post("/", async (req: Request, res: Response) => {
    const body = SyncRequestBody.type(req.body);
    if (body instanceof type.errors) {
      res.status(400).json({ error: body.summary });
      return;
    }
    const { user_id } = authOf(req);
    // A token outlives a user removed from this server; it must not bring them back as an owner
    if ((await auth.users.loadState(user_id)) === null) {
      res.status(403).json({ error: "This server no longer has your account." });
      return;
    }
    const update = body.update === undefined ? undefined : Buffer.from(body.update, "base64");
    const result = await books.sync(body.book_id, user_id, update);
    if (!result.ok) {
      res.status(result.status).json({ error: result.reason });
      return;
    }
    res.json({ update: Buffer.from(result.state).toString("base64"), role: result.role });
  });

  return router;
}
