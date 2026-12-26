import {
  AccessRequestId,
  addDeviceRequest,
  checkBookUpdate,
  checkNewDeviceRequest,
  checkUserDocUpdate,
  randomId,
  writeBookAccessMirror,
  type BookAccess,
  fromBase64NoPad,
  liveDeviceRequests,
  readDeviceRequest,
  readUserAccount,
  toBase64,
  type ApiResult,
  type DeviceRequest,
  parseRecipeUrl,
  type Passkey,
  type PasskeyAuthenticator,
  type RecipeCandidate,
  type ServerUrl,
  UserId as UserIdType,
  type UserId,
  type UserServerApi,
} from "@recipe-book/shared";
import * as Y from "yjs";
import { fakeServerAi } from "./fakeServerAi.ts";
import { fakeServerUsers } from "./fakeServerUsers.ts";

/** The passkey every fake ceremony makes. */
export const FAKE_PASSKEY = {
  credential_id: "Y3JlZA",
  public_key: "cHVi",
  algorithm: -7,
  rp_id: "localhost",
  name: "Passkey",
  added_at: 1_700_000_000_000,
} as const satisfies Passkey;

/** A passkey authenticator that always answers, for the fake server. */
export const fakeAuthenticator: PasskeyAuthenticator = {
  create: async () => ({ id: FAKE_PASSKEY.credential_id }),
  get: async () => ({ id: FAKE_PASSKEY.credential_id }),
};

const UserIdOf = (id: string): UserId => UserIdType.type.assert(id);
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
 * cryptography (any passkey answer is accepted for the user who holds `FAKE_PASSKEY`). Joining as a
 * user it already stores takes their session, as on the real server. Device
 * requests follow the server's own rules (`checkNewDeviceRequest`, `liveDeviceRequests`,
 * `addDeviceRequest`): refused when the device is already on the account, one per device, at most
 * `MAX_DEVICE_REQUESTS`, and gone after `DEVICE_REQUEST_TTL_MS` by `now`. Server users, contacts
 * and license requests are in `fakeServerUsers.ts`, and AI jobs in `fakeServerAi.ts`.
 */
export function fakeUserServer(server: ServerUrl, options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const users = new Map<UserId, Uint8Array>();
  const usernames = new Map<string, UserId>();
  const requests = new Map<UserId, DeviceRequest[]>();
  const books = new Map<string, Uint8Array>();
  const access = new Map<string, BookAccess>();
  /** Writes a book's access list, and mirrors it into the stored book, as the server does. */
  const setAccess = (bookId: string, next: BookAccess) => {
    access.set(bookId, next);
    const doc = new Y.Doc();
    const stored = books.get(bookId);
    if (stored !== undefined) Y.applyUpdate(doc, stored);
    writeBookAccessMirror(doc, server, next);
    books.set(bookId, Y.encodeStateAsUpdate(doc));
  };
  const summary = (userId: UserId) => ({
    user_id: userId,
    name: account(userId)?.name ?? null,
    username: account(userId)?.username ?? null,
  });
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

  const serverUsers = fakeServerUsers({
    authed,
    usernameOf: (userId) => account(userId)?.username,
    now,
  });

  /** The recipe on each web page, by its address; every other page has none. */
  const pages = new Map<string, RecipeCandidate>();

  const ai = fakeServerAi({ guard, authed, licensesOf: serverUsers.licensesOf });

  const takenByAnother = (username: string | undefined, userId: UserId) =>
    username !== undefined && (usernames.get(username) ?? userId) !== userId;
  const taken = (username: string | undefined) =>
    no(409, `The username "${username}" is taken on this server.`);

  const api: UserServerApi = {
    server,
    ...serverUsers.methods,
    ...ai.methods,
    extractRecipe: ({ url }) =>
      authed(() => {
        const address = parseRecipeUrl(url);
        if (address === undefined) return no(400, "must be a web page address");
        const recipe = pages.get(address);
        return recipe === undefined
          ? no(422, "No recipe was found on that page.")
          : ok({ recipe: structuredClone(recipe) });
      }),
    registerOptions: (body) =>
      guard(() => {
        const update = fromBase64NoPad(body.user_doc);
        if (users.has(body.user_id) && state.session !== body.user_id) {
          const sent = checkUserDocUpdate(null, update, body.user_id);
          const username = sent.ok ? sent.account.username : undefined;
          if (takenByAnother(username, body.user_id)) return taken(username);
          return {
            ok: false,
            status: 409,
            error: "This user is already on this server. Log in to add a passkey.",
            code: "user_exists",
          };
        }
        const check = checkUserDocUpdate(users.get(body.user_id) ?? null, update, body.user_id);
        if (!check.ok) return no(400, check.reason);
        const username = check.account.username;
        if (username === undefined) return no(400, "Choose a username first.");
        if (takenByAnother(username, body.user_id)) return taken(username);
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
    syncBook: (bookId, update) =>
      authed((userId) => {
        let list = access.get(bookId);
        if (list === undefined) {
          list = {
            members: { [userId]: { role: "owner", added_at: 1 } },
            requests: {},
            updated_at: 1,
          };
          setAccess(bookId, list);
        }
        const role = list.members[userId]?.role;
        if (role === undefined) return no(403, "You have no role on this book here.");
        const stored = books.get(bookId) ?? null;
        if (update !== undefined) {
          const check = checkBookUpdate(stored, fromBase64NoPad(update), role, server);
          if (!check.ok) return no(check.status, check.reason);
          books.set(bookId, merged(stored ?? undefined, fromBase64NoPad(update)));
        }
        return ok({ update: toBase64(books.get(bookId) ?? new Uint8Array()), role });
      }),
    listBooks: () =>
      authed((userId) => {
        const listed = [];
        for (const [bookId, list] of access) {
          const role = list.members[userId]?.role;
          if (role === undefined) continue;
          const doc = new Y.Doc();
          Y.applyUpdate(doc, books.get(bookId) ?? new Uint8Array());
          const name = doc.getMap("book_meta").get("name");
          listed.push({ book_id: bookId, role, name: typeof name === "string" ? name : null });
        }
        return ok({ books: listed });
      }),
    bookOwners: (bookId) =>
      authed(() => {
        const list = access.get(bookId);
        if (list === undefined) return no(404, "This book is not on this server.");
        return ok({
          owners: Object.entries(list.members)
            .filter(([, m]) => m.role === "owner")
            .map(([id]) => summary(UserIdOf(id))),
        });
      }),
    bookAccess: (bookId) =>
      authed((userId) => {
        const list = access.get(bookId);
        if (list?.members[userId] === undefined) return no(404, "You are not a member.");
        return ok({
          members: Object.entries(list.members).map(([id, m]) => ({
            ...summary(UserIdOf(id)),
            ...m,
          })),
          requests: Object.values(list.requests),
        });
      }),
    requestRole: (bookId, role) =>
      authed((userId) => {
        const list = access.get(bookId);
        if (list === undefined) return no(404, "This book is not on this server.");
        const kept = Object.fromEntries(
          Object.entries(list.requests).filter(([, r]) => r.user_id !== userId),
        );
        const id = randomId(AccessRequestId);
        const request = {
          id,
          user_id: userId,
          user_name: account(userId)?.name ?? userId,
          role,
          requested_at: 2,
        };
        kept[id] = request;
        setAccess(bookId, { ...list, requests: kept });
        return ok(request);
      }),
    approveRequest: (bookId, requestId, role) =>
      authed((userId) => {
        const list = access.get(bookId);
        const request = list?.requests[requestId];
        if (list === undefined || request === undefined) return no(404, "No such request.");
        if (list.members[userId]?.role !== "owner") return no(403, "Only an owner can approve.");
        const { [requestId]: _approved, ...rest } = list.requests;
        setAccess(bookId, {
          members: {
            ...list.members,
            [request.user_id]: { role: role ?? request.role, added_at: 3, added_by: userId },
          },
          requests: rest,
          updated_at: 3,
        });
        return ok(null);
      }),
    declineRequest: (bookId, requestId) =>
      authed((userId) => {
        const list = access.get(bookId);
        const request = list?.requests[requestId];
        if (list === undefined || request === undefined) return no(404, "No such request.");
        if (list.members[userId]?.role !== "owner" && request.user_id !== userId) {
          return no(403, "Only an owner, or the one who asked, can decline.");
        }
        const { [requestId]: _declined, ...rest } = list.requests;
        setAccess(bookId, { ...list, requests: rest });
        return ok(null);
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
    books,
    access,
    pages,
    /** The account as this server holds it. */
    account,
    /** Stores a user's whole document as if it had joined here earlier. */
    seed: (userId: UserId, doc: Y.Doc) => save(userId, Y.encodeStateAsUpdate(doc)),
    requests,
    /** As an admin: approves the book user's pending license request. */
    approveLicense: serverUsers.approve,
    /** As an admin: licenses a book user directly (see `fakeServerUsers`). */
    grantLicense: serverUsers.grantLicense,
    /** Its AI: settings, the model's answers, the jobs, and an admin's pause, resume and stop. */
    ai,
  };
}
