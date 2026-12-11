import { Companion } from "@recipe-book/shared";
import { type } from "arktype";
import { Router, type Request, type Response } from "express";
import type { AuthServices } from "../auth/services.ts";
import { authOf, createAuthenticate } from "../middleware/requireUser.ts";

const UserSyncBody = Companion("UserSyncBody", type({ "update?": "string.base64" }));

/**
 * The logged-in user's own document. `POST /users/sync` takes the client's update (checked by
 * `checkUserDocUpdate`; refused with 400 and a reason the client records as a sync failure) and
 * returns the server's whole copy, which the client checks the same way before applying it.
 */
export function createUsersRouter(services: AuthServices): Router {
  const router = Router();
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

  router.get("/me", async (req: Request, res: Response) => {
    const { user_id } = authOf(req);
    const account = await services.users.loadAccount(user_id);
    if (account === undefined) {
      res.status(404).json({ error: "unknown user" });
      return;
    }
    res.json({
      user_id,
      name: account.name,
      username: (await services.users.reservedUsername(user_id)) ?? null,
    });
  });

  router.post("/sync", async (req: Request, res: Response) => {
    const body = UserSyncBody.type(req.body ?? {});
    if (body instanceof type.errors) {
      res.status(400).json({ error: body.summary });
      return;
    }
    const { user_id } = authOf(req);
    if (body.update === undefined) {
      const state = await services.users.loadState(user_id);
      if (state === null) {
        res.status(404).json({ error: "unknown user" });
        return;
      }
      res.json({ update: Buffer.from(state).toString("base64") });
      return;
    }
    const result = await services.users.applyUpdate(user_id, Buffer.from(body.update, "base64"), {
      allowCreate: false,
    });
    if (!result.ok) {
      res.status(result.status).json({ error: result.reason });
      return;
    }
    res.json({ update: Buffer.from(result.state).toString("base64") });
  });

  return router;
}
