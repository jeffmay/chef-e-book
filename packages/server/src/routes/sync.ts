import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { Hono } from "hono";
import type { AuthServices } from "../auth/services.ts";
import type { BookService } from "../books/bookService.ts";
import { errorStatus } from "../http/errorStatus.ts";
import { readBody } from "../http/readBody.ts";
import { createHonoAuthenticate, honoAuthOf, type AuthEnv } from "../middleware/honoAuth.ts";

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
export function createSyncRoutes(auth: AuthServices, books: BookService): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.use(
    createHonoAuthenticate(
      {
        ring: auth.ring,
        issuer: auth.issuer,
        allowedOrigins: auth.allowed_origins,
        now: auth.now,
      },
      true,
    ),
  );

  routes.post("/", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = SyncRequestBody.type(read.body);
    if (body instanceof type.errors) return c.json({ error: body.summary }, 400);
    const { user_id } = honoAuthOf(c);
    // A token outlives a user removed from this server; it must not bring them back as an owner
    if ((await auth.users.loadState(user_id)) === null) {
      return c.json({ error: "This server no longer has your account." }, 403);
    }
    const update = body.update === undefined ? undefined : Buffer.from(body.update, "base64");
    const result = await books.sync(body.book_id, user_id, update);
    if (!result.ok) return c.json({ error: result.reason }, errorStatus(result.status));
    return c.json({ update: Buffer.from(result.state).toString("base64"), role: result.role });
  });

  return routes;
}
