import {
  addDeviceRequest,
  checkNewDeviceRequest,
  checkUserDocUpdate,
  fromBase64NoPad,
  liveDeviceRequests,
  readDeviceRequest,
  readUserAccount,
  toBase64,
  type ApiResult,
  type DeviceRequest,
  type Passkey,
  type PasskeyAuthenticator,
  type ServerUrl,
  type UserId,
  type UserServerApi,
} from "@recipe-book/shared";
import * as Y from "yjs";

/** The passkey every fake ceremony makes. */
export const FAKE_PASSKEY: Passkey = {
  credential_id: "Y3JlZA",
  public_key: "cHVi",
  algorithm: -7,
  rp_id: "localhost",
  name: "Passkey",
  added_at: 1_700_000_000_000,
};

/** A passkey authenticator that always answers, for the fake server. */
export const fakeAuthenticator: PasskeyAuthenticator = {
  create: async () => ({ id: FAKE_PASSKEY.credential_id }),
  get: async () => ({ id: FAKE_PASSKEY.credential_id }),
};

const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });
const no = (status: number, error: string): ApiResult<never> => ({ ok: false, status, error });

function merged(state: Uint8Array | undefined, update: Uint8Array): Uint8Array {
  const doc = new Y.Doc();
  if (state !== undefined) Y.applyUpdate(doc, state);
  Y.applyUpdate(doc, update);
  return Y.encodeStateAsUpdate(doc);
}

/**
 * A sync server in memory, for web tests: it checks every user update with `checkUserDocUpdate`
 * as the real one does, keeps one session (as the browser's cookies would), and skips the WebAuthn
 * cryptography (any passkey answer is accepted for the user who holds `FAKE_PASSKEY`). Device
 * requests follow the server's own rules (`checkNewDeviceRequest`, `liveDeviceRequests`,
 * `addDeviceRequest`): refused when the device is already on the account, one per device, at most
 * `MAX_DEVICE_REQUESTS`, and gone after `DEVICE_REQUEST_TTL_MS` by `now`.
 */
export function fakeUserServer(server: ServerUrl, options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const users = new Map<UserId, Uint8Array>();
  const usernames = new Map<string, UserId>();
  const requests = new Map<UserId, DeviceRequest[]>();
  const pending = new Map<string, { user_id: UserId; state: Uint8Array }>();
  const codes = new Map<string, UserId>();
  const state: {
    session: UserId | null;
    reachable: boolean;
    refuse: string | null;
    codeCount: number;
  } = {
    session: null,
    reachable: true,
    refuse: null,
    codeCount: 0,
  };

  const issue = (userId: UserId) => {
    const code = `code-${++state.codeCount}`;
    codes.set(code, userId);
    return code;
  };
  const save = (userId: UserId, doc: Uint8Array) => {
    users.set(userId, doc);
    const doc2 = new Y.Doc();
    Y.applyUpdate(doc2, doc);
    const username = readUserAccount(doc2, userId)?.username;
    if (username !== undefined) usernames.set(username, userId);
  };
  const account = (userId: UserId) => {
    const doc = new Y.Doc();
    const stored = users.get(userId);
    if (stored !== undefined) Y.applyUpdate(doc, stored);
    return readUserAccount(doc, userId);
  };

  async function guard<T>(run: () => ApiResult<T>): Promise<ApiResult<T>> {
    if (!state.reachable) return no(0, `${server} could not be reached.`);
    return run();
  }
  const authed = <T>(run: (userId: UserId) => ApiResult<T>) =>
    guard(() => (state.session === null ? no(401, "log in") : run(state.session)));

  const api: UserServerApi = {
    server,
    registerOptions: (body) =>
      guard(() => {
        const update = fromBase64NoPad(body.user_doc);
        const check = checkUserDocUpdate(users.get(body.user_id) ?? null, update, body.user_id);
        if (!check.ok) return no(400, check.reason);
        const username = check.account.username;
        if (username === undefined) return no(400, "Choose a username first.");
        const owner = usernames.get(username);
        if (owner !== undefined && owner !== body.user_id) {
          return no(409, `The username "${username}" is taken on this server.`);
        }
        const id = `reg-${pending.size + 1}`;
        pending.set(id, { user_id: body.user_id, state: merged(users.get(body.user_id), update) });
        return ok({ registration_id: id, options: { challenge: "challenge" } });
      }),
    registerVerify: () => guard(() => ok({ passkey: FAKE_PASSKEY })),
    registerComplete: (body) =>
      guard(() => {
        const reg = pending.get(body.registration_id);
        if (reg === undefined) return no(400, "expired");
        const update = fromBase64NoPad(body.user_doc_update);
        const check = checkUserDocUpdate(reg.state, update, reg.user_id);
        if (!check.ok) return no(400, check.reason);
        if (!check.account.passkeys.some((p) => p.credential_id === FAKE_PASSKEY.credential_id)) {
          return no(400, "The update does not add the verified passkey to the account.");
        }
        pending.delete(body.registration_id);
        save(reg.user_id, merged(reg.state, update));
        return ok({
          code: issue(reg.user_id),
          user_doc: toBase64(users.get(reg.user_id) ?? new Uint8Array()),
        });
      }),
    loginOptions: () => guard(() => ok({ login_id: "login", options: { challenge: "challenge" } })),
    loginVerify: () =>
      guard(() => {
        const holder = [...users.keys()].find((id) =>
          account(id)?.passkeys.some((p) => p.credential_id === FAKE_PASSKEY.credential_id),
        );
        return holder === undefined
          ? no(401, "The passkey was not accepted.")
          : ok({ code: issue(holder) });
      }),
    exchangeCode: (code) =>
      guard(() => {
        const userId = codes.get(code);
        if (userId === undefined) return no(400, "invalid_grant");
        codes.delete(code);
        state.session = userId;
        return ok(null);
      }),
    logout: () =>
      guard(() => {
        state.session = null;
        return ok(null);
      }),
    me: () =>
      authed((userId) =>
        ok({
          user_id: userId,
          name: account(userId)?.name ?? "",
          username: account(userId)?.username ?? null,
        }),
      ),
    syncUser: (update) =>
      authed((userId) => {
        if (state.refuse !== null) return no(400, state.refuse);
        if (update !== undefined) {
          const check = checkUserDocUpdate(
            users.get(userId) ?? null,
            fromBase64NoPad(update),
            userId,
          );
          if (!check.ok) return no(400, check.reason);
          save(userId, merged(users.get(userId), fromBase64NoPad(update)));
        }
        return ok({ update: toBase64(users.get(userId) ?? new Uint8Array()) });
      }),
    requestDevice: (request) =>
      authed((userId) => {
        const checked = checkNewDeviceRequest(userId, account(userId) ?? { devices: [] }, request);
        if (!checked.ok) return no(checked.status, checked.reason);
        const live = liveDeviceRequests(requests.get(userId) ?? [], now());
        requests.set(
          userId,
          addDeviceRequest(live, checked.readable).map((r) => r.request),
        );
        return ok(null);
      }),
    deviceRequests: () =>
      authed((userId) => {
        const onAccount = new Set(account(userId)?.devices.map((d) => d.device_id));
        const waiting = liveDeviceRequests(requests.get(userId) ?? [], now())
          .filter((r) => !onAccount.has(r.payload.device.device_id))
          .map((r) => r.request);
        requests.set(userId, waiting);
        return ok({ requests: waiting });
      }),
    deleteDeviceRequest: (deviceId) =>
      authed((userId) => {
        const all = requests.get(userId) ?? [];
        const kept = all.filter((r) => {
          const payload = readDeviceRequest(r);
          return typeof payload === "string" || payload.device.device_id !== deviceId;
        });
        if (kept.length === all.length) return no(404, "There is no request from that device.");
        requests.set(userId, kept);
        return ok(null);
      }),
  };

  return {
    api,
    state,
    /** The account as this server holds it. */
    account,
    /** Stores a user's whole document as if it had joined here earlier. */
    seed: (userId: UserId, doc: Y.Doc) => save(userId, Y.encodeStateAsUpdate(doc)),
    requests,
  };
}
