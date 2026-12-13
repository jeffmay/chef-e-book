import { Companion, DeviceRequest } from "@recipe-book/shared";
import { type } from "arktype";
import { Router, type Request, type Response } from "express";
import type { AuthServices } from "../auth/services.ts";
import { authOf, createAuthenticate } from "../middleware/requireUser.ts";

const UserSyncBody = Companion("UserSyncBody", type({ "update?": "string.base64" }));
const DeviceRequestBody = Companion("DeviceRequestBody", type({ request: DeviceRequest.type }));

/**
 * The logged-in user's own document. `POST /users/sync` takes the client's update (checked by
 * `checkUserDocUpdate`; refused with 400 and a reason the client records as a sync failure) and
 * returns the server's whole copy, which the client checks the same way before applying it.
 *
 * `/users/device-requests`: a device that logged in with a passkey but is not on the account yet
 * asks to join (`POST`, the request signed by the key it asks to add); the user's other devices list
 * them (`GET`) and approve one by syncing an account that signs `add_device` for it, which drops
 * it, or decline it (`DELETE /:device_id`).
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
    await services.admin_hooks.bookUserSeen({ id: user_id, username: result.username });
    res.json({ update: Buffer.from(result.state).toString("base64") });
  });

  router.post("/device-requests", async (req: Request, res: Response) => {
    const body = DeviceRequestBody.type(req.body ?? {});
    if (body instanceof type.errors) {
      res.status(400).json({ error: body.summary });
      return;
    }
    const { user_id } = authOf(req);
    const account = await services.users.loadAccount(user_id);
    if (account === undefined) {
      res.status(404).json({ error: "unknown user" });
      return;
    }
    const added = await services.device_requests.add(user_id, account, body.request);
    if (!added.ok) {
      res.status(added.status).json({ error: added.reason });
      return;
    }
    res.status(201).json({});
  });

  router.get("/device-requests", async (req: Request, res: Response) => {
    const { user_id } = authOf(req);
    const account = await services.users.loadAccount(user_id);
    if (account === undefined) {
      res.status(404).json({ error: "unknown user" });
      return;
    }
    res.json({ requests: await services.device_requests.waiting(user_id, account) });
  });

  router.delete("/device-requests/:device_id", async (req: Request, res: Response) => {
    const removed = await services.device_requests.remove(
      authOf(req).user_id,
      String(req.params["device_id"]),
    );
    if (!removed) {
      res.status(404).json({ error: "There is no request from that device." });
      return;
    }
    res.json({});
  });

  return router;
}
