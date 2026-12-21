import type { ApiErrorCode, Passkey } from "@recipe-book/shared";
import {
  checkUserDocUpdate,
  Companion,
  UserId,
  Username,
  type UserAccount,
} from "@recipe-book/shared";
import { type } from "arktype";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { nanoid } from "nanoid";
import type { ReadonlyDeep } from "type-fest";
import * as Y from "yjs";
import { PkceRequest } from "../auth/oauth.ts";
import {
  authenticationOptions,
  isUserHandle,
  registrationOptions,
  verifyAuthentication,
  verifyRegistration,
} from "../auth/passkeys.ts";
import type { AuthServices } from "../auth/services.ts";
import { AuthenticationResponse, RegistrationResponse } from "../auth/webauthnJson.ts";
import { errorStatus } from "../http/errorStatus.ts";
import { MAX_BODY_BYTES, readBody } from "../http/readBody.ts";
import {
  createHonoAuthenticate,
  optionalHonoAuthOf,
  type AuthEnv,
} from "../middleware/honoAuth.ts";

const CEREMONY_TTL_MS = 5 * 60_000;
const Base64 = type("string.base64");

const RegisterOptionsBody = Companion(
  "RegisterOptionsBody",
  type({ user_id: UserId.type, user_doc: Base64 }).and(PkceRequest.type),
);

const RegisterVerifyBody = Companion(
  "RegisterVerifyBody",
  type({
    registration_id: "string > 0",
    response: RegistrationResponse.type,
    "passkey_name?": type("string.trim").to("0 < string <= 100"),
  }),
);

const RegisterCompleteBody = Companion(
  "RegisterCompleteBody",
  type({ registration_id: "string > 0", user_doc_update: Base64 }),
);

const LoginOptionsBody = Companion("LoginOptionsBody", type({ "username?": "string" }));

const LoginVerifyBody = Companion(
  "LoginVerifyBody",
  type({ login_id: "string > 0", response: AuthenticationResponse.type }).and(PkceRequest.type),
);

function invalid(c: Context, summary: string): Response {
  return c.json({ error: summary }, 400);
}

function merged(state: Uint8Array, update: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  Y.applyUpdate(doc, update);
  return Y.encodeStateAsUpdate(doc);
}

/**
 * Joining a server and logging in with a passkey. Both end in a single-use authorization code bound
 * to the client's PKCE challenge, which `/oauth/token` exchanges for tokens.
 *
 * Joining takes three requests, because the device must sign the new passkey into the account log
 * itself (the server never writes account changes):
 * 1. `POST /auth/register/options` — the user document (with this server linked and a username)
 *    and the PKCE challenge; returns WebAuthn creation options.
 * 2. `POST /auth/register/verify` — the authenticator's response; returns the verified `passkey`.
 * 3. `POST /auth/register/complete` — the user document update in which the device signed
 *    `add_passkey` for exactly that passkey; saves the user and returns `{ code }`.
 *
 * Logging in: `POST /auth/login/options` (optionally with a username), then
 * `POST /auth/login/verify` with the assertion and the PKCE challenge; returns `{ code }`.
 */
export function createAuthRoutes(services: AuthServices): Hono<AuthEnv> {
  const routes = new Hono<AuthEnv>();
  routes.use(bodyLimit({ maxSize: MAX_BODY_BYTES }));
  const authenticate = createHonoAuthenticate(
    {
      ring: services.ring,
      issuer: services.issuer,
      allowedOrigins: services.allowed_origins,
      now: services.now,
    },
    false,
  );

  const takenByAnother = async (username: Username, userId: UserId) => {
    const owner = await services.users.usernameOwner(username);
    return owner !== undefined && owner !== userId;
  };
  const takenMessage = (username: Username) =>
    `The username "${username}" is taken on this server.`;
  /** The account's passkeys made for this server: the account lists every server's. */
  const registeredHere = async (account: ReadonlyDeep<UserAccount>) => {
    const records = await Promise.all(
      account.passkeys.map((p) => services.users.passkeyRecord(p.credential_id)),
    );
    return account.passkeys.filter((_, i) => records[i]?.user_id === account.id);
  };

  routes.post("/register/options", authenticate, async (c) => {
    const read = await readBody(c);
    if (!read.ok) return invalid(c, read.error);
    const body = RegisterOptionsBody.type(read.body);
    if (body instanceof type.errors) return invalid(c, body.summary);
    if (body.client_id !== services.client_id) return invalid(c, "unknown client_id");

    const existing = await services.users.loadState(body.user_id);
    const auth = optionalHonoAuthOf(c);
    const userDoc = Buffer.from(body.user_doc, "base64");
    if (existing !== null && auth?.user_id !== body.user_id) {
      // A taken username is said first: an app that logs in to link again would otherwise sign it
      // into the account. Only the sent document is read, so nothing stored here is revealed.
      const sent = checkUserDocUpdate(null, userDoc, body.user_id);
      const username = sent.ok ? sent.account.username : undefined;
      if (username !== undefined && (await takenByAnother(username, body.user_id))) {
        return c.json({ error: takenMessage(username) }, 409);
      }
      const code: ApiErrorCode = "user_exists";
      return c.json(
        { error: "This user is already on this server. Log in to add a passkey.", code },
        409,
      );
    }
    const check = checkUserDocUpdate(existing, userDoc, body.user_id);
    if (!check.ok) return invalid(c, check.reason);
    const account = check.account;
    if (account.username === undefined) return invalid(c, "Choose a username first.");
    if (!account.servers.includes(services.issuer)) {
      return invalid(c, `The account does not link ${services.issuer}.`);
    }
    if (await takenByAnother(account.username, body.user_id)) {
      return c.json({ error: takenMessage(account.username) }, 409);
    }

    const options = await registrationOptions(
      services.rp,
      services.issuer,
      { ...account, username: account.username },
      await registeredHere(account),
    );
    const registrationId = nanoid(21);
    await services.registrations.put(
      registrationId,
      {
        user_id: body.user_id,
        state: existing === null ? userDoc : merged(existing, userDoc),
        challenge: options.challenge,
        pkce: {
          client_id: body.client_id,
          code_challenge: body.code_challenge,
          code_challenge_method: "S256",
        },
        existing_user: existing !== null,
      },
      CEREMONY_TTL_MS,
    );
    return c.json({ registration_id: registrationId, options });
  });

  routes.post("/register/verify", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return invalid(c, read.error);
    const body = RegisterVerifyBody.type(read.body);
    if (body instanceof type.errors) return invalid(c, body.summary);
    const pending = await services.registrations.peek(body.registration_id);
    if (pending === undefined || pending.verified !== undefined) {
      return invalid(c, "This registration has expired. Start again.");
    }
    const verified = await verifyRegistration(
      services.rp,
      body.response,
      pending.challenge,
      body.passkey_name ?? "Passkey",
      services.now(),
    );
    if (verified === undefined) {
      await services.registrations.take(body.registration_id);
      return c.json({ error: "The passkey could not be verified." }, 401);
    }
    if ((await services.users.passkeyRecord(verified.passkey.credential_id)) !== undefined) {
      return c.json({ error: "This passkey is already registered." }, 409);
    }
    // Put back, not changed in place: a shared store hands out a copy. This restarts the
    // registration's time limit, so the whole join may take up to twice `CEREMONY_TTL_MS`.
    await services.registrations.put(
      body.registration_id,
      { ...pending, verified },
      CEREMONY_TTL_MS,
    );
    return c.json({ passkey: verified.passkey });
  });

  routes.post("/register/complete", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return invalid(c, read.error);
    const body = RegisterCompleteBody.type(read.body);
    if (body instanceof type.errors) return invalid(c, body.summary);
    const pending = await services.registrations.peek(body.registration_id);
    const verified = pending?.verified;
    if (pending === undefined || verified === undefined) {
      return invalid(c, "This registration has expired or its passkey was not verified.");
    }

    const update = Buffer.from(body.user_doc_update, "base64");
    const check = checkUserDocUpdate(pending.state, update, pending.user_id);
    if (!check.ok) return invalid(c, check.reason);
    const signed = check.account.passkeys.find(
      (p) => p.credential_id === verified.passkey.credential_id,
    );
    if (signed === undefined || signed.public_key !== verified.passkey.public_key) {
      return invalid(c, "The update does not add the verified passkey to the account.");
    }

    await services.registrations.take(body.registration_id);
    const result = await services.users.applyUpdate(
      pending.user_id,
      merged(pending.state, update),
      {
        allowCreate: !pending.existing_user,
      },
    );
    if (!result.ok) {
      return c.json({ error: result.reason }, errorStatus(result.status));
    }
    if (result.username === undefined && !pending.existing_user) {
      return c.json({ error: "The username was taken while you were registering." }, 409);
    }
    await services.users.savePasskeyRecord(signed.credential_id, {
      user_id: pending.user_id,
      counter: verified.counter,
    });
    await services.admin_hooks.bookUserSeen({ id: pending.user_id, username: result.username });
    return c.json({
      code: await services.codes.issue(pending.user_id, pending.pkce),
      user_doc: Buffer.from(result.state).toString("base64"),
    });
  });

  routes.post("/login/options", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return invalid(c, read.error);
    const body = LoginOptionsBody.type(read.body ?? {});
    if (body instanceof type.errors) return invalid(c, body.summary);
    // An unknown username gets the same answer as none at all, so names cannot be probed.
    let account;
    const username = body.username === undefined ? undefined : Username.type(body.username);
    if (username !== undefined && !(username instanceof type.errors)) {
      const owner = await services.users.usernameOwner(username);
      if (owner !== undefined) account = await services.users.loadAccount(owner);
    }
    const options = await authenticationOptions(
      services.rp,
      account === undefined ? [] : await registeredHere(account),
    );
    const loginId = nanoid(21);
    await services.logins.put(loginId, { challenge: options.challenge }, CEREMONY_TTL_MS);
    return c.json({ login_id: loginId, options });
  });

  routes.post("/login/verify", async (c) => {
    const read = await readBody(c);
    if (!read.ok) return invalid(c, read.error);
    const body = LoginVerifyBody.type(read.body);
    if (body instanceof type.errors) return invalid(c, body.summary);
    if (body.client_id !== services.client_id) return invalid(c, "unknown client_id");
    const pending = await services.logins.take(body.login_id);
    const refuse = () => c.json({ error: "The passkey was not accepted." }, 401);
    if (pending === undefined) return refuse();

    const record = await services.users.passkeyRecord(body.response.id);
    if (record === undefined) return refuse();
    const handle = body.response.response.userHandle;
    if (
      handle !== undefined &&
      handle !== "" &&
      !isUserHandle(handle, record.user_id, services.issuer)
    ) {
      return refuse();
    }
    const account = await services.users.loadAccount(record.user_id);
    // The passkey must still be in the signed account: removing it there revokes it here.
    const passkey: Passkey | undefined = account?.passkeys.find(
      (p) => p.credential_id === body.response.id && p.rp_id === services.rp.id,
    );
    if (passkey === undefined) return refuse();

    const counter = await verifyAuthentication(
      services.rp,
      body.response,
      pending.challenge,
      passkey,
      record.counter,
    );
    if (counter === undefined) return refuse();
    await services.users.savePasskeyRecord(passkey.credential_id, {
      user_id: record.user_id,
      counter,
    });
    await services.admin_hooks.bookUserSeen({
      id: record.user_id,
      username: await services.users.reservedUsername(record.user_id),
    });
    return c.json({ code: await services.codes.issue(record.user_id, body) });
  });

  return routes;
}
