import {
  createLinkCode,
  type ContactDelivery,
  type Db,
  formatLinkCode,
  getBookUser,
  getServerUser,
  LINK_CODE_TTL_MS,
  linkBookUser,
  recordAudit,
  recordBookUserSeen,
  redeemLinkCode,
  unlinkBookUser,
} from "@recipe-book/admin";
import { LinkRequest, type LinkCodeResponse, type UserId } from "@recipe-book/shared";
import { type } from "arktype";
import { Hono } from "hono";
import { serverUserSummary } from "../admin/serverUsers.ts";
import type { AuthServices } from "../auth/services.ts";
import { readBody } from "../http/readBody.ts";
import { createAuthenticate, authOf, type AuthEnv } from "../middleware/requireUser.ts";
import { addLicenseRoutes } from "./licenseRoutes.ts";

/** Wrong link codes a book user may enter before a 15-minute wait. */
const MAX_LINK_ATTEMPTS = 5;
const LINK_LOCKOUT_MS = 15 * 60 * 1000;

/**
 * A book user's link to their server user on this server (the account that holds groups, roles
 * and licenses). `GET /server-user` says which it is. A linked book user makes a one-time code
 * (`POST /link-codes`) that another of their book users (on another device, or a family member)
 * enters (`POST /link`) to share it. `DELETE /link` unlinks. Contacts and license requests are
 * in `licenseRoutes.ts`.
 */
export function createServerUserRoutes(
  services: AuthServices,
  db: Db,
  delivery: ContactDelivery,
): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  const attempts = services.coordination.limiter("link-codes", {
    max: MAX_LINK_ATTEMPTS,
    windowMs: LINK_LOCKOUT_MS,
    now: services.now,
  });
  routes.use(
    createAuthenticate(
      {
        ring: services.ring,
        issuer: services.issuer,
        allowedOrigins: services.allowed_origins,
        now: services.now,
      },
      true,
    ),
  );

  const summary = (userId: UserId) => serverUserSummary(db, userId, services.now());

  routes.get("/", async (c) => c.json(await summary(authOf(c).user_id)));

  routes.post("/link-codes", async (c) => {
    const { user_id } = authOf(c);
    const row = await getBookUser(db, user_id);
    if (row?.server_user_id === null || row?.server_user_id === undefined) {
      return c.json({ error: "You are not linked to a server user here yet." }, 409);
    }
    const serverUserId = row.server_user_id;
    const now = services.now();
    const code = await db.transaction(async (tx) => {
      await recordAudit(
        tx,
        {
          action: "link_code_created",
          target_kind: "server_user",
          target_id: serverUserId,
          detail: { book_user_id: user_id },
        },
        now,
      );
      return createLinkCode(tx, serverUserId, user_id, now);
    });
    const body: LinkCodeResponse = {
      code: formatLinkCode(code),
      expires_at: now + LINK_CODE_TTL_MS,
    };
    return c.json(body);
  });

  routes.post("/link", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = LinkRequest.type(read.body ?? {});
    if (body instanceof type.errors) return c.json({ error: body.summary }, 400);
    const { user_id } = authOf(c);
    if (await attempts.blocked(user_id)) {
      return c.json({ error: "Too many wrong codes. Wait 15 minutes, then try again." }, 429);
    }
    const now = services.now();
    const outcome = await db.transaction(async (tx) => {
      await recordBookUserSeen(
        tx,
        { id: user_id, username: await services.users.reservedUsername(user_id) },
        now,
      );
      const current = await getBookUser(tx, user_id);
      if (current?.server_user_id !== null && current?.server_user_id !== undefined) {
        return "linked" as const;
      }
      const redeemed = await redeemLinkCode(tx, body.code, now);
      if (redeemed.status === "unknown") return "wrong" as const;
      // A real code that no longer works is not a guess, so it does not count towards the wait
      if (
        redeemed.status === "expired" ||
        (await getServerUser(tx, redeemed.server_user_id)) === undefined
      ) {
        return "stale" as const;
      }
      await linkBookUser(tx, user_id, redeemed.server_user_id, "code", now);
      await recordAudit(
        tx,
        {
          action: "book_user_linked",
          target_kind: "book_user",
          target_id: user_id,
          detail: { server_user_id: redeemed.server_user_id, code_made_by: redeemed.created_by },
        },
        now,
      );
      return "done" as const;
    });
    if (outcome === "linked") {
      return c.json({ error: "You are already linked to a server user here." }, 409);
    }
    if (outcome === "wrong") {
      await attempts.fail(user_id);
      return c.json({ error: "That code is wrong, used or expired." }, 400);
    }
    if (outcome === "stale") {
      return c.json({ error: "That code no longer works. Ask for a new one." }, 400);
    }
    await attempts.reset(user_id);
    return c.json(await summary(user_id));
  });

  routes.delete("/link", async (c) => {
    const { user_id } = authOf(c);
    const now = services.now();
    await db.transaction(async (tx) => {
      const current = await getBookUser(tx, user_id);
      if (!(await unlinkBookUser(tx, user_id))) return;
      await recordAudit(
        tx,
        {
          action: "book_user_unlinked",
          target_kind: "book_user",
          target_id: user_id,
          detail: { server_user_id: current?.server_user_id ?? null },
        },
        now,
      );
    });
    return c.json({ server_user: null });
  });

  addLicenseRoutes(routes, services, db, delivery);
  return routes;
}
