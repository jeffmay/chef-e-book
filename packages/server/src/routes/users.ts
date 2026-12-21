import { Companion, DeviceRequest } from "@recipe-book/shared";
import { type } from "arktype";
import { Hono } from "hono";
import type { AuthServices } from "../auth/services.ts";
import { errorStatus } from "../http/errorStatus.ts";
import { readBody } from "../http/readBody.ts";
import { createHonoAuthenticate, honoAuthOf, type AuthEnv } from "../middleware/honoAuth.ts";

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
export function createUsersRoutes(services: AuthServices): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.use(
    createHonoAuthenticate(
      {
        ring: services.ring,
        issuer: services.issuer,
        allowedOrigins: services.allowed_origins,
        now: services.now,
      },
      true,
    ),
  );

  routes.get("/me", async (c) => {
    const { user_id } = honoAuthOf(c);
    const account = await services.users.loadAccount(user_id);
    if (account === undefined) return c.json({ error: "unknown user" }, 404);
    return c.json({
      user_id,
      name: account.name,
      username: (await services.users.reservedUsername(user_id)) ?? null,
    });
  });

  routes.post("/sync", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = UserSyncBody.type(read.body ?? {});
    if (body instanceof type.errors) return c.json({ error: body.summary }, 400);
    const { user_id } = honoAuthOf(c);
    if (body.update === undefined) {
      const state = await services.users.loadState(user_id);
      if (state === null) return c.json({ error: "unknown user" }, 404);
      return c.json({ update: Buffer.from(state).toString("base64") });
    }
    const result = await services.users.applyUpdate(user_id, Buffer.from(body.update, "base64"), {
      allowCreate: false,
    });
    if (!result.ok) return c.json({ error: result.reason }, errorStatus(result.status));
    await services.admin_hooks.bookUserSeen({ id: user_id, username: result.username });
    return c.json({ update: Buffer.from(result.state).toString("base64") });
  });

  routes.post("/device-requests", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return c.json({ error: read.error }, read.status);
    const body = DeviceRequestBody.type(read.body ?? {});
    if (body instanceof type.errors) return c.json({ error: body.summary }, 400);
    const { user_id } = honoAuthOf(c);
    const account = await services.users.loadAccount(user_id);
    if (account === undefined) return c.json({ error: "unknown user" }, 404);
    const added = await services.device_requests.add(user_id, account, body.request);
    if (!added.ok) return c.json({ error: added.reason }, errorStatus(added.status));
    return c.json({}, 201);
  });

  routes.get("/device-requests", async (c) => {
    const { user_id } = honoAuthOf(c);
    const account = await services.users.loadAccount(user_id);
    if (account === undefined) return c.json({ error: "unknown user" }, 404);
    return c.json({ requests: await services.device_requests.waiting(user_id, account) });
  });

  routes.delete("/device-requests/:device_id", async (c) => {
    const removed = await services.device_requests.remove(
      honoAuthOf(c).user_id,
      c.req.param("device_id"),
    );
    if (!removed) return c.json({ error: "There is no request from that device." }, 404);
    return c.json({});
  });

  return routes;
}
