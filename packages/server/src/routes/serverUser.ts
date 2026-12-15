import {
  AttemptLimiter,
  createLinkCode,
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
import {
  LinkRequest,
  type LinkCodeResponse,
  type ServerUserResponse,
  type UserId,
} from "@recipe-book/shared";
import { type } from "arktype";
import { Router, type Request, type Response } from "express";
import type { AuthServices } from "../auth/services.ts";
import { authOf, createAuthenticate } from "../middleware/requireUser.ts";

/** Wrong link codes a book user may enter before a 15-minute wait. */
const MAX_LINK_ATTEMPTS = 5;
const LINK_LOCKOUT_MS = 15 * 60 * 1000;

/**
 * A book user's link to their server user on this server (the account that holds groups, roles
 * and licenses). `GET /server-user` says which it is. A linked book user makes a one-time code
 * (`POST /link-codes`) that another of their book users (on another device, or a family member)
 * enters (`POST /link`) to share it. `DELETE /link` unlinks.
 */
export function createServerUserRouter(services: AuthServices, db: Db): Router {
  const router = Router();
  const attempts = new AttemptLimiter({
    max: MAX_LINK_ATTEMPTS,
    windowMs: LINK_LOCKOUT_MS,
    now: services.now,
  });
  router.use(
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

  async function summary(userId: UserId): Promise<ServerUserResponse> {
    const row = await getBookUser(db, userId);
    return {
      server_user:
        row?.server_user_id === null ||
        row?.server_user_id === undefined ||
        row.server_username === null
          ? null
          : { id: row.server_user_id, username: row.server_username },
    };
  }

  router.get("/", async (req: Request, res: Response) => {
    res.json(await summary(authOf(req).user_id));
  });

  router.post("/link-codes", async (req: Request, res: Response) => {
    const { user_id } = authOf(req);
    const row = await getBookUser(db, user_id);
    if (row?.server_user_id === null || row?.server_user_id === undefined) {
      res.status(409).json({ error: "You are not linked to a server user here yet." });
      return;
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
    res.json(body);
  });

  router.post("/link", async (req: Request, res: Response) => {
    const body = LinkRequest.type(req.body ?? {});
    if (body instanceof type.errors) {
      res.status(400).json({ error: body.summary });
      return;
    }
    const { user_id } = authOf(req);
    if (attempts.blocked(user_id)) {
      res.status(429).json({ error: "Too many wrong codes. Wait 15 minutes, then try again." });
      return;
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
      res.status(409).json({ error: "You are already linked to a server user here." });
      return;
    }
    if (outcome === "wrong") {
      attempts.fail(user_id);
      res.status(400).json({ error: "That code is wrong, used or expired." });
      return;
    }
    if (outcome === "stale") {
      res.status(400).json({ error: "That code no longer works. Ask for a new one." });
      return;
    }
    attempts.reset(user_id);
    res.json(await summary(user_id));
  });

  router.delete("/link", async (req: Request, res: Response) => {
    const { user_id } = authOf(req);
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
    res.json({ server_user: null });
  });

  return router;
}
