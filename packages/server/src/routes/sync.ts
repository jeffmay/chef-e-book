import { Buffer } from "node:buffer";
import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { Hono } from "hono";
import type { AuthServices } from "../auth/services.ts";
import type { VerifyKeyRing } from "../auth/verifyKeys.ts";
import type { BookService } from "../books/bookService.ts";
import { errorStatus } from "../http/errorStatus.ts";
import { readBody } from "../http/readBody.ts";
import { createAuthenticate, authOf, type AuthEnv } from "../middleware/requireUser.ts";

/**
 * What `/sync` needs from the auth services: the keys, issuer and clock that check a token, and
 * whether the user is still known here. A narrow type so an edge function can build it without the
 * passkey, OAuth and admin services.
 */
export type SyncAuth = Pick<AuthServices, "issuer" | "allowed_origins" | "now"> & {
  /** Only the public keys: a Node server's own ring qualifies, and so does the edge's cached one. */
  ring: () => VerifyKeyRing | Promise<VerifyKeyRing>;
  /** Reads the keys again for a token naming a key the cache lacks. */
  reload_ring?: () => Promise<VerifyKeyRing>;
  users: Pick<AuthServices["users"], "loadState">;
};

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
export function createSyncRoutes(auth: SyncAuth, books: BookService): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.use(
    createAuthenticate(
      {
        ring: auth.ring,
        ...(auth.reload_ring !== undefined ? { reloadRing: auth.reload_ring } : {}),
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
    const { user_id } = authOf(c);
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
